import assert from 'node:assert/strict';
import test from 'node:test';

import {
    applyShoppingDevicePresence,
    getMemberShoppingPresence,
    normalizeShoppingDevices,
    summarizeShoppingDevices
} from '../src/core/presenceUtils.js';

test('multi-device presence stays active until every fresh device ends', () => {
    let member = { email: 'alex@example.com', shoppingDevices: [] };
    member = applyShoppingDevicePresence(member, {
        deviceId: 'phone', deviceLabel: 'Android phone', active: true, startedAt: 100, updatedAt: 100
    }, { ttlMs: 1_000 }).member;
    member = applyShoppingDevicePresence(member, {
        deviceId: 'tablet', deviceLabel: 'iPad', active: true, startedAt: 150, updatedAt: 150
    }, { ttlMs: 1_000 }).member;
    member = applyShoppingDevicePresence(member, {
        deviceId: 'phone', active: false, updatedAt: 200
    }, { ttlMs: 1_000 }).member;

    assert.equal(member.shoppingActive, true);
    assert.equal(member.shoppingStartedAt, 150);
    assert.equal(member.shoppingDevices.find(device => device.id === 'phone').active, false);

    member = applyShoppingDevicePresence(member, {
        deviceId: 'tablet', active: false, updatedAt: 250
    }, { ttlMs: 1_000 }).member;
    assert.equal(member.shoppingActive, false);
    assert.equal(member.shoppingStartedAt, null);
});

test('an observer sees a stable trip through heartbeat and multi-device transitions', () => {
    const ttlMs = 10_000;
    let sharedMember = { email: 'alex@example.com', shoppingDevices: [] };

    sharedMember = applyShoppingDevicePresence(sharedMember, {
        deviceId: 'laptop',
        deviceLabel: 'Windows computer',
        active: true,
        startedAt: 1_000,
        updatedAt: 1_000
    }, { now: 1_000, ttlMs }).member;

    sharedMember = applyShoppingDevicePresence(sharedMember, {
        deviceId: 'laptop',
        active: true,
        updatedAt: 2_000
    }, { now: 2_000, ttlMs }).member;

    let observer = getMemberShoppingPresence(sharedMember, 2_000, ttlMs);
    assert.equal(observer.shoppingActive, true);
    assert.equal(observer.shoppingStartedAt, 1_000);
    assert.equal(observer.activeShoppingDevices[0].label, 'Windows computer');
    assert.equal(observer.activeShoppingDevices[0].updatedAt, 2_000);

    sharedMember = applyShoppingDevicePresence(sharedMember, {
        deviceId: 'phone',
        deviceLabel: 'Android phone',
        active: true,
        startedAt: 2_500,
        updatedAt: 2_500
    }, { now: 2_500, ttlMs }).member;

    observer = getMemberShoppingPresence(sharedMember, 2_500, ttlMs);
    assert.equal(observer.activeShoppingDevices.length, 2);
    assert.deepEqual(
        observer.activeShoppingDevices.map(device => device.label).sort(),
        ['Android phone', 'Windows computer']
    );

    sharedMember = applyShoppingDevicePresence(sharedMember, {
        deviceId: 'laptop',
        active: false,
        updatedAt: 3_000
    }, { now: 3_000, ttlMs }).member;

    observer = getMemberShoppingPresence(sharedMember, 3_000, ttlMs);
    assert.equal(observer.shoppingActive, true);
    assert.deepEqual(observer.activeShoppingDevices.map(device => device.id), ['phone']);
    assert.equal(observer.activeShoppingDevices[0].label, 'Android phone');

    sharedMember = applyShoppingDevicePresence(sharedMember, {
        deviceId: 'phone',
        active: false,
        updatedAt: 4_000
    }, { now: 4_000, ttlMs }).member;

    observer = getMemberShoppingPresence(sharedMember, 4_000, ttlMs);
    assert.equal(observer.shoppingActive, false);
    assert.equal(observer.shoppingStartedAt, null);
    assert.deepEqual(observer.activeShoppingDevices, []);
});

test('an older start cannot overwrite a newer stop from the same device', () => {
    const stopped = applyShoppingDevicePresence({}, {
        deviceId: 'phone', active: false, updatedAt: 300
    }).member;
    const staleStart = applyShoppingDevicePresence(stopped, {
        deviceId: 'phone', active: true, startedAt: 200, updatedAt: 200
    });

    assert.equal(staleStart.changed, false);
    assert.equal(staleStart.member.shoppingActive, false);
    assert.equal(staleStart.member.shoppingDevices[0].updatedAt, 300);
});

test('a newer inactive device timestamp cannot keep a stale active device shopping', () => {
    const now = 1_500;
    const devices = normalizeShoppingDevices({
        shoppingDevices: [
            { id: 'phone', active: true, startedAt: 100, updatedAt: 100 },
            { id: 'tablet', active: false, updatedAt: 900 }
        ]
    }, now);
    const presence = summarizeShoppingDevices(devices, now, 1_000, 50);

    assert.equal(presence.shoppingActive, false);
    assert.equal(presence.shoppingStartedAt, null);
    assert.equal(presence.shoppingUpdatedAt, 900);
});

test('member presence is derived from fresh active devices instead of aggregate flags', () => {
    const presence = getMemberShoppingPresence({
        shoppingActive: true,
        shoppingStartedAt: 100,
        shoppingUpdatedAt: 900,
        shoppingDevices: [
            { id: 'phone', active: true, startedAt: 100, updatedAt: 100 },
            { id: 'tablet', active: false, updatedAt: 900 }
        ]
    }, 1_500, 1_000, { futureSkewMs: 50 });

    assert.equal(presence.shoppingActive, false);
});

test('active scalar-only device presence is not masked by inactive device history', () => {
    const presence = getMemberShoppingPresence({
        deviceId: 'nearby-phone',
        deviceLabel: 'Android phone',
        shoppingActive: true,
        shoppingStartedAt: 1_000,
        shoppingUpdatedAt: 1_100,
        shoppingDevices: [
            { id: 'cloud-phone', active: false, updatedAt: 1_050 }
        ]
    }, 1_200, 1_000);

    assert.equal(presence.shoppingActive, true);
    assert.equal(presence.shoppingStartedAt, 1_000);
    assert.deepEqual(presence.activeShoppingDevices.map(device => device.id), ['nearby-phone']);
});

test('an older scalar start cannot resurrect a newer stop for the same device', () => {
    const presence = getMemberShoppingPresence({
        deviceId: 'phone',
        shoppingActive: true,
        shoppingStartedAt: 1_000,
        shoppingUpdatedAt: 1_100,
        shoppingDevices: [
            { id: 'phone', active: false, updatedAt: 1_200 }
        ]
    }, 1_300, 1_000);

    assert.equal(presence.shoppingActive, false);
    assert.deepEqual(presence.activeShoppingDevices, []);
});

test('clock-ahead device timestamps are rejected after a small skew allowance', () => {
    const presence = getMemberShoppingPresence({
        shoppingDevices: [
            { id: 'clock-ahead', active: true, startedAt: 20_000, updatedAt: 20_000 }
        ]
    }, 1_000, 5_000, { futureSkewMs: 100 });

    assert.equal(presence.shoppingActive, false);
});

test('a fresh server lease keeps a real shopper visible when the publisher clock is behind', () => {
    const observerNow = 1_000_000;
    const presence = getMemberShoppingPresence({
        shoppingActive: true,
        shoppingStartedAt: 100_000,
        shoppingUpdatedAt: 100_000,
        shoppingDevices: [{
            id: 'slow-clock-phone',
            label: 'Android phone',
            active: true,
            startedAt: 100_000,
            updatedAt: 100_000
        }],
        shoppingLeaseActive: true,
        shoppingLeaseStartedAt: 100_000,
        shoppingLeaseDeviceIds: ['slow-clock-phone'],
        shoppingLeaseUpdatedAt: {
            toMillis: () => observerNow - 1_000
        }
    }, observerNow, 5 * 60 * 1000);

    assert.equal(presence.shoppingActive, true);
    assert.equal(presence.shoppingUpdatedAt, observerNow - 1_000);
    assert.deepEqual(presence.activeShoppingDevices.map(device => device.id), ['slow-clock-phone']);
});

test('a fresh inactive server lease ends all device presence immediately', () => {
    const observerNow = 20_000;
    const presence = getMemberShoppingPresence({
        shoppingDevices: [{
            id: 'phone',
            active: true,
            startedAt: 19_000,
            updatedAt: 19_900
        }],
        shoppingLeaseActive: false,
        shoppingLeaseStartedAt: null,
        shoppingLeaseDeviceIds: [],
        shoppingLeaseUpdatedAt: {
            toDate: () => new Date(observerNow - 100)
        }
    }, observerNow, 5_000);

    assert.equal(presence.shoppingActive, false);
    assert.equal(presence.shoppingStartedAt, null);
    assert.deepEqual(presence.activeShoppingDevices, []);
});

test('an expired active server lease cannot leave a ghost shopper visible', () => {
    const observerNow = 20_000;
    const presence = getMemberShoppingPresence({
        shoppingDevices: [{
            id: 'phone',
            active: true,
            startedAt: 10_000,
            updatedAt: 19_900
        }],
        shoppingLeaseActive: true,
        shoppingLeaseStartedAt: 10_000,
        shoppingLeaseDeviceIds: ['phone'],
        shoppingLeaseUpdatedAt: {
            toMillis: () => 10_000
        }
    }, observerNow, 5_000);

    assert.equal(presence.shoppingActive, false);
    assert.equal(presence.shoppingStartedAt, null);
    assert.deepEqual(presence.activeShoppingDevices, []);
});

test('a serialized Firestore lease remains readable after cache or nearby transport', () => {
    const observerNow = 1_700_000_005_000;
    const presence = getMemberShoppingPresence({
        shoppingDevices: [{
            id: 'phone',
            label: 'Android phone',
            active: true,
            startedAt: observerNow - 60_000,
            updatedAt: observerNow - 10_000
        }],
        shoppingLeaseActive: true,
        shoppingLeaseStartedAt: observerNow - 60_000,
        shoppingLeaseDeviceIds: ['phone'],
        shoppingLeaseUpdatedAt: {
            seconds: Math.floor((observerNow - 1_000) / 1000),
            nanoseconds: 0
        }
    }, observerNow, 5 * 60 * 1000);

    assert.equal(presence.shoppingActive, true);
    assert.equal(presence.shoppingUpdatedAt, observerNow - 1_000);
    assert.deepEqual(presence.activeShoppingDevices.map(device => device.id), ['phone']);
});

test('newer nearby start is not masked by an older inactive cloud lease', () => {
    const observerNow = 20_000;
    const presence = getMemberShoppingPresence({
        deviceId: 'nearby-phone',
        deviceLabel: 'Android phone',
        shoppingActive: true,
        shoppingStartedAt: 19_500,
        shoppingUpdatedAt: 19_500,
        shoppingDevices: [
            { id: 'cloud-phone', active: false, updatedAt: 18_000 },
            { id: 'nearby-phone', label: 'Android phone', active: true, startedAt: 19_500, updatedAt: 19_500 }
        ],
        shoppingLeaseActive: false,
        shoppingLeaseStartedAt: null,
        shoppingLeaseDeviceIds: [],
        shoppingLeaseUpdatedAt: { toMillis: () => 19_000 }
    }, observerNow, 5_000);

    assert.equal(presence.shoppingActive, true);
    assert.equal(presence.shoppingStartedAt, 19_500);
    assert.deepEqual(presence.activeShoppingDevices.map(device => device.id), ['nearby-phone']);
});

test('newer nearby stop only ends its own device under an active cloud lease', () => {
    const observerNow = 20_000;
    const presence = getMemberShoppingPresence({
        deviceId: 'nearby-phone',
        shoppingActive: false,
        shoppingStartedAt: null,
        shoppingUpdatedAt: 19_500,
        shoppingDevices: [
            { id: 'cloud-phone', label: 'Windows device', active: true, startedAt: 18_000, updatedAt: 18_500 },
            { id: 'nearby-phone', label: 'Android phone', active: false, updatedAt: 19_500 }
        ],
        shoppingLeaseActive: true,
        shoppingLeaseStartedAt: 18_000,
        shoppingLeaseDeviceIds: ['cloud-phone'],
        shoppingLeaseUpdatedAt: { toMillis: () => 19_000 }
    }, observerNow, 5_000);

    assert.equal(presence.shoppingActive, true);
    assert.equal(presence.shoppingStartedAt, 18_000);
    assert.deepEqual(presence.activeShoppingDevices.map(device => device.id), ['cloud-phone']);
});

test('an accepted command timestamp is capped to the observed clock plus skew', () => {
    const result = applyShoppingDevicePresence({}, {
        deviceId: 'phone',
        active: true,
        startedAt: 50_000,
        updatedAt: 50_000
    }, { now: 1_000, futureSkewMs: 100, ttlMs: 5_000 });

    assert.equal(result.member.shoppingDevices[0].updatedAt, 1_100);
    assert.equal(result.member.shoppingDevices[0].startedAt, 1_000);
    assert.equal(result.member.shoppingActive, true);
});
