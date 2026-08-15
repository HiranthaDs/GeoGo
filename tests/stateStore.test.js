import test from 'node:test';
import assert from 'node:assert/strict';

import {
    clearGroceryItemNotFound,
    clearHistoryRecords,
    getSharingMode,
    isGroceryItemNotFound,
    markGroceryItemNotFound,
    setCloudMembers,
    setGroceryItems,
    setHistoryClearedAt,
    setLocalMembers,
    setLocalSharing,
    setShoppingPresence,
    setActivityRecords,
    setAnalyticsRecords,
    setSyncMode,
    state
} from '../src/core/stateStore.js';

test('cloud and nearby room state can remain active at the same time', () => {
    setSyncMode('NONE', 'Tester', false);
    setLocalSharing(true, 'host', '4321', 'connected');
    assert.equal(getSharingMode(), 'LOCAL');
    assert.equal(state.localPin, '4321');

    setSyncMode('CLOUD', 'Tester', false, 'room-1', 'Family');
    assert.equal(getSharingMode(), 'HYBRID');
    assert.equal(state.localRole, 'host');
    assert.equal(state.currentCloudRoomId, 'room-1');

    setLocalSharing(false);
    assert.equal(getSharingMode(), 'CLOUD');
    assert.equal(state.currentCloudRoomId, 'room-1');

    setCloudMembers([]);
    setLocalMembers([]);
    setSyncMode('NONE', 'Tester', false);
});

test('cannot-find status records and clears shared item context', () => {
    setGroceryItems([{ id: 7, name: 'Milk', completed: false, updatedAt: 1 }]);

    assert.equal(markGroceryItemNotFound(7, {
        by: 'Alex',
        storeName: 'Central Market',
        at: 100
    }), true);
    assert.equal(isGroceryItemNotFound(state.groceryItems[0]), true);
    assert.equal(state.groceryItems[0].notFoundBy, 'Alex');
    assert.equal(state.groceryItems[0].notFoundStore, 'Central Market');
    assert.equal(state.groceryItems[0].updatedAt, 100);

    assert.equal(clearGroceryItemNotFound(7, { by: 'Sam', at: 200 }), true);
    assert.equal(isGroceryItemNotFound(state.groceryItems[0]), false);
    assert.equal(state.groceryItems[0].availability, 'needed');
    assert.equal('notFoundBy' in state.groceryItems[0], false);
    assert.equal(state.groceryItems[0].updatedBy, 'Sam');
});

test('shopping presence preserves a trip start across heartbeats and clears on end', () => {
    setShoppingPresence(true, { at: 1_000 });
    setShoppingPresence(true, { at: 2_000 });
    assert.equal(state.shoppingActive, true);
    assert.equal(state.shoppingStartedAt, 1_000);
    assert.equal(state.shoppingUpdatedAt, 2_000);

    setShoppingPresence(false, { at: 3_000 });
    assert.equal(state.shoppingActive, false);
    assert.equal(state.shoppingStartedAt, null);
    assert.equal(state.shoppingUpdatedAt, 3_000);
});

test('lifetime history deduplicates stable events and only clears explicitly', () => {
    clearHistoryRecords();
    setAnalyticsRecords([
        { id: 'purchase-1', name: 'Milk', boughtAt: 100 },
        { id: 'purchase-1', name: 'Milk', boughtAt: 100, boughtBy: 'Alex' }
    ]);
    setActivityRecords([
        { id: 'event-1', type: 'added', at: 100 },
        { id: 'event-1', type: 'added', at: 100, actorName: 'Alex' }
    ]);

    assert.equal(state.analyticsRecords.length, 1);
    assert.equal(state.analyticsRecords[0].boughtBy, 'Alex');
    assert.equal(state.activityRecords.length, 1);
    assert.equal(state.activityRecords[0].actorName, 'Alex');

    clearHistoryRecords();
    assert.deepEqual(state.analyticsRecords, []);
    assert.deepEqual(state.activityRecords, []);
});

test('room clear marker prevents older history from returning on another sync', () => {
    clearHistoryRecords();
    setHistoryClearedAt(200, { replace: true });
    setAnalyticsRecords([
        { id: 'old-purchase', name: 'Old milk', boughtAt: 199 },
        { id: 'old-iso-purchase', name: 'Old rice', boughtAt: '1970-01-01T00:00:00.199Z' },
        { id: 'new-purchase', name: 'Fresh bread', boughtAt: 201 }
    ]);
    setActivityRecords([
        { id: 'old-event', type: 'added', at: 200 },
        { id: 'new-event', type: 'completed', at: 202 }
    ]);

    assert.deepEqual(state.analyticsRecords.map(record => record.id), ['new-purchase']);
    assert.deepEqual(state.activityRecords.map(record => record.id), ['new-event']);
    assert.equal(setHistoryClearedAt(150), false);

    clearHistoryRecords();
    setHistoryClearedAt(0, { replace: true });
});

test('switching history scopes clears the previous room before hydration', () => {
    setSyncMode('NONE', 'Tester', false);
    setAnalyticsRecords([{ id: 'device-purchase', name: 'Milk', boughtAt: 100 }]);
    setActivityRecords([{ id: 'device-event', type: 'completed', at: 100 }]);

    setSyncMode('CLOUD', 'Tester', false, 'room-a', 'Family A');
    assert.deepEqual(state.analyticsRecords, []);
    assert.deepEqual(state.activityRecords, []);

    setAnalyticsRecords([{ id: 'room-a-purchase', name: 'Bread', boughtAt: 200 }]);
    setActivityRecords([{ id: 'room-a-event', type: 'completed', at: 200 }]);
    setSyncMode('CLOUD', 'Tester', false, 'room-b', 'Family B');
    assert.deepEqual(state.analyticsRecords, []);
    assert.deepEqual(state.activityRecords, []);

    setSyncMode('NONE', 'Tester', false);
});
