import test from 'node:test';
import assert from 'node:assert/strict';
import {
    acknowledgeNearbyMutation,
    applyNearbyMutationOverlay,
    deriveNearbyMutationEventId,
    enqueueNearbyMutation,
    normalizeNearbyMutationOutbox,
    normalizeProcessedMutationIds,
    rememberProcessedMutation
} from '../src/core/nearbyMutationProtocol.js';

test('nearby cart mutations receive deterministic event ids', () => {
    assert.equal(deriveNearbyMutationEventId({
        type: 'NEW_ITEM',
        data: { id: 42, createdAt: 1_700_000_000_000 }
    }), 'added-42-1700000000000');
    assert.equal(deriveNearbyMutationEventId({
        type: 'LIST_ACTION',
        action: 'COMPLETE',
        id: 42,
        details: { eventId: 'completed-custom' }
    }), 'completed-custom');
    assert.equal(deriveNearbyMutationEventId({
        type: 'ITEM_STATUS',
        id: 42,
        notFound: true,
        details: { at: 1_700_000_000_100 }
    }), 'not-found-42-1700000000100');
});

test('nearby outbox deduplicates retries and only removes the acknowledged event', () => {
    const first = enqueueNearbyMutation([], {
        type: 'LIST_ACTION',
        action: 'COMPLETE',
        id: 5,
        boughtBy: 'Alex',
        details: { eventId: 'complete-5', at: 100 }
    });
    const second = enqueueNearbyMutation(first.records, {
        type: 'LIST_ACTION',
        action: 'COMPLETE',
        id: 5,
        boughtBy: 'Sam',
        details: { eventId: 'complete-5', at: 100 }
    });
    const third = enqueueNearbyMutation(second.records, {
        type: 'ITEM_STATUS',
        id: 8,
        notFound: true,
        details: { eventId: 'missing-8', at: 101 }
    });

    assert.equal(third.records.length, 2);
    assert.equal(third.records[0].boughtBy, 'Sam');
    assert.deepEqual(
        acknowledgeNearbyMutation(third.records, 'complete-5').map(record => record.eventId),
        ['missing-8']
    );
});

test('nearby outbox rejects overflow instead of silently dropping an older mutation', () => {
    const first = enqueueNearbyMutation([], {
        type: 'NEW_ITEM',
        data: { id: 1, createdAt: 100 }
    }, { limit: 1 });
    const overflow = enqueueNearbyMutation(first.records, {
        type: 'NEW_ITEM',
        data: { id: 2, createdAt: 101 }
    }, { limit: 1 });

    assert.equal(overflow.accepted, false);
    assert.equal(overflow.overflow, true);
    assert.equal(overflow.records[0].data.id, 1);
});

test('nearby outbox ignores malformed messages and processed ledger stays bounded', () => {
    assert.deepEqual(normalizeNearbyMutationOutbox([
        null,
        { type: 'LIST_ACTION', action: 'UNKNOWN', id: 1 },
        { type: 'ITEM_STATUS', id: 2, details: { eventId: 'valid' } }
    ]).map(record => record.eventId), ['valid']);

    const ledger = rememberProcessedMutation(['one', 'two', 'one'], 'three', { limit: 2 });
    assert.deepEqual(ledger, ['one', 'three']);
    assert.deepEqual(normalizeProcessedMutationIds([...ledger, 'three'], { limit: 2 }), ['one', 'three']);
});

test('pending nearby mutations overlay a reconnect snapshot in event order', () => {
    const hostItems = [
        { id: 1, name: 'Milk', availability: 'needed', updatedAt: 10 },
        { id: 2, name: 'Bread', availability: 'needed', updatedAt: 10 }
    ];
    const pending = [
        {
            type: 'NEW_ITEM',
            eventId: 'add-3',
            data: { id: 3, name: 'Eggs', availability: 'needed', createdAt: 20, updatedAt: 20 }
        },
        {
            type: 'ITEM_STATUS',
            eventId: 'missing-1',
            id: 1,
            notFound: true,
            item: hostItems[0],
            details: { eventId: 'missing-1', at: 21, by: 'Alex', storeName: 'Fresh Mart' }
        },
        {
            type: 'ITEM_STATUS',
            eventId: 'restore-1',
            id: 1,
            notFound: false,
            item: hostItems[0],
            details: { eventId: 'restore-1', at: 22, by: 'Alex' }
        },
        {
            type: 'LIST_ACTION',
            eventId: 'complete-3',
            action: 'COMPLETE',
            id: 3,
            boughtBy: 'Alex',
            item: { id: 3, name: 'Eggs', availability: 'needed', createdAt: 20 },
            details: {
                eventId: 'complete-3',
                at: 23,
                actorName: 'Alex',
                actorEmail: 'alex@example.com',
                actorPhoto: 'alex.jpg',
                deviceId: 'phone-a',
                deviceLabel: 'Phone'
            }
        },
        {
            type: 'LIST_ACTION',
            eventId: 'delete-2',
            action: 'DELETE',
            id: 2,
            item: hostItems[1],
            details: { eventId: 'delete-2', at: 24 }
        }
    ];

    const overlaid = applyNearbyMutationOverlay(hostItems, pending);
    assert.deepEqual(overlaid.map(item => item.id), [1, 3]);
    assert.equal(overlaid[0].availability, 'needed');
    assert.equal('notFoundBy' in overlaid[0], false);
    assert.deepEqual(overlaid[1], {
        id: 3,
        name: 'Eggs',
        availability: 'bought',
        createdAt: 20,
        updatedAt: 23,
        completed: true,
        boughtBy: 'Alex',
        boughtByEmail: 'alex@example.com',
        boughtByPhoto: 'alex.jpg',
        boughtFromDeviceId: 'phone-a',
        boughtFromDeviceLabel: 'Phone',
        updatedBy: 'Alex',
        boughtAt: 23
    });
    assert.equal(hostItems.length, 2);
    assert.equal(hostItems[0].availability, 'needed');
});

test('a newer completed host item is not overwritten by a pending availability command', () => {
    const overlaid = applyNearbyMutationOverlay([
        { id: 7, name: 'Rice', completed: true, availability: 'bought', boughtBy: 'Sam', updatedAt: 50 }
    ], [{
        type: 'ITEM_STATUS',
        eventId: 'missing-7',
        id: 7,
        notFound: true,
        item: { id: 7, name: 'Rice' },
        details: { eventId: 'missing-7', at: 40, by: 'Alex' }
    }]);

    assert.equal(overlaid[0].availability, 'bought');
    assert.equal(overlaid[0].boughtBy, 'Sam');
    assert.equal('notFoundBy' in overlaid[0], false);
});
