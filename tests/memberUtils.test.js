import test from 'node:test';
import assert from 'node:assert/strict';

import { getMemberKey, mergeMembers, normalizeEmail, normalizeMember } from '../src/core/memberUtils.js';
import { getMemberShoppingPresence } from '../src/core/presenceUtils.js';

test('normalizes member email and creates a stable identity key', () => {
    const member = normalizeMember({
        email: '  FAMILY.Member@Example.COM ',
        name: 'Family Member'
    });

    assert.equal(normalizeEmail(member.email), 'family.member@example.com');
    assert.equal(member.contact, 'family.member@example.com');
    assert.equal(getMemberKey(member), 'email:family.member@example.com');
});

test('merges a pending invite with the joined Google profile', () => {
    const members = mergeMembers(
        { email: 'alex@example.com', name: 'alex', status: 'pending', photo: null },
        { email: 'ALEX@example.com', name: 'Alex Silva', status: 'active', photo: 'https://example.com/alex.jpg' }
    );

    assert.equal(members.length, 1);
    assert.equal(members[0].name, 'Alex Silva');
    assert.equal(members[0].status, 'active');
    assert.equal(members[0].photo, 'https://example.com/alex.jpg');
});

test('keeps local members without emails distinct by their connection ids', () => {
    const members = mergeMembers(
        { id: 'peer-a', name: 'Sam', source: 'local' },
        { id: 'peer-b', name: 'Sam', source: 'local' }
    );

    assert.equal(members.length, 2);
    assert.deepEqual(members.map(member => member.id), ['peer-a', 'peer-b']);
});

test('merges the same signed-in person across cloud and nearby channels', () => {
    const [member] = mergeMembers(
        { email: 'alex@example.com', name: 'Alex', source: 'cloud', photo: 'https://example.com/alex.jpg' },
        { email: 'alex@example.com', name: 'Alex', source: 'local', id: 'peer-alex' }
    );

    assert.equal(member.source, 'hybrid');
    assert.deepEqual(member.channels.sort(), ['cloud', 'local']);
    assert.equal(member.photo, 'https://example.com/alex.jpg');
});

test('merges device presence by id without letting an older roster overwrite a newer device state', () => {
    const [member] = mergeMembers(
        {
            email: 'alex@example.com',
            source: 'cloud',
            shoppingDevices: [
                { id: 'phone', label: 'Android phone', active: true, startedAt: 100, updatedAt: 300 }
            ]
        },
        {
            email: 'alex@example.com',
            source: 'local',
            shoppingDevices: [
                { id: 'phone', label: 'Android phone', active: false, updatedAt: 200 },
                { id: 'tablet', label: 'iPad', active: true, startedAt: 250, updatedAt: 250 }
            ]
        }
    );

    assert.equal(member.shoppingDevices.length, 2);
    assert.equal(member.shoppingDevices.find(device => device.id === 'phone').active, true);
    assert.equal(member.shoppingDevices.find(device => device.id === 'phone').updatedAt, 300);
    assert.equal(member.shoppingDevices.find(device => device.id === 'tablet').active, true);
});

test('promotes active scalar-only nearby presence into the merged device roster', () => {
    const [member] = mergeMembers(
        {
            email: 'alex@example.com',
            source: 'cloud',
            shoppingDevices: [
                { id: 'cloud-phone', active: false, updatedAt: 300 }
            ]
        },
        {
            email: 'alex@example.com',
            source: 'local',
            deviceId: 'nearby-phone',
            deviceLabel: 'Android phone',
            shoppingActive: true,
            shoppingStartedAt: 400,
            shoppingUpdatedAt: 450
        }
    );

    const nearbyDevice = member.shoppingDevices.find(device => device.id === 'nearby-phone');
    assert.equal(member.shoppingDevices.length, 2);
    assert.equal(nearbyDevice.active, true);
    assert.equal(nearbyDevice.startedAt, 400);
    assert.equal(nearbyDevice.label, 'Android phone');
});

test('hybrid roster resolves a newer nearby start over an older inactive cloud lease', () => {
    const now = 20_000;
    const [member] = mergeMembers(
        {
            email: 'alex@example.com',
            source: 'cloud',
            shoppingDevices: [{ id: 'cloud-phone', active: false, updatedAt: 18_000 }],
            shoppingLeaseActive: false,
            shoppingLeaseStartedAt: null,
            shoppingLeaseDeviceIds: [],
            shoppingLeaseUpdatedAt: { seconds: 19, nanoseconds: 0 }
        },
        {
            email: 'alex@example.com',
            source: 'local',
            deviceId: 'nearby-phone',
            deviceLabel: 'Android phone',
            shoppingActive: true,
            shoppingStartedAt: 19_500,
            shoppingUpdatedAt: 19_500
        }
    );
    const presence = getMemberShoppingPresence(member, now, 5_000);

    assert.equal(member.source, 'hybrid');
    assert.equal(presence.shoppingActive, true);
    assert.equal(presence.shoppingStartedAt, 19_500);
    assert.deepEqual(presence.activeShoppingDevices.map(device => device.id), ['nearby-phone']);
});

test('a stale nearby lease cannot overwrite a newer direct cloud shopping lease', () => {
    const now = 21_000;
    const [member] = mergeMembers(
        {
            email: 'alex@example.com',
            source: 'cloud',
            shoppingDevices: [{
                id: 'phone',
                label: 'Android phone',
                active: true,
                startedAt: 18_000,
                updatedAt: 20_000
            }],
            shoppingLeaseActive: true,
            shoppingLeaseStartedAt: 18_000,
            shoppingLeaseDeviceIds: ['phone'],
            shoppingLeaseUpdatedAt: { seconds: 20, nanoseconds: 500_000_000 }
        },
        {
            email: 'alex@example.com',
            source: 'local',
            shoppingDevices: [{ id: 'phone', active: false, updatedAt: 19_000 }],
            shoppingLeaseActive: false,
            shoppingLeaseStartedAt: null,
            shoppingLeaseDeviceIds: [],
            shoppingLeaseUpdatedAt: { _seconds: 19, _nanoseconds: 500_000_000 }
        }
    );
    const presence = getMemberShoppingPresence(member, now, 5_000);

    assert.equal(member.shoppingLeaseActive, true);
    assert.deepEqual(member.shoppingLeaseDeviceIds, ['phone']);
    assert.equal(presence.shoppingActive, true);
    assert.equal(presence.shoppingStartedAt, 18_000);
    assert.deepEqual(presence.activeShoppingDevices.map(device => device.id), ['phone']);
});
