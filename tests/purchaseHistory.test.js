import assert from 'node:assert/strict';
import test from 'node:test';

import { purchaseRecordsFromCompletedItems } from '../src/core/purchaseHistory.js';

test('completed shared cart items reconstruct a complete purchase history', () => {
    const records = purchaseRecordsFromCompletedItems([
        { id: 1, name: 'Milk', completed: true, boughtBy: 'Alex', boughtAt: '2026-07-15T10:00:00Z', boughtFromDeviceLabel: 'Android phone' },
        { id: 2, name: 'Bread', completed: false, boughtAt: '2026-07-15T11:00:00Z' },
        { id: 3, name: 'Rice', completed: true, boughtBy: 'Sam', boughtAt: Date.parse('2026-07-15T12:00:00Z') }
    ]);

    assert.deepEqual(records.map(record => record.name), ['Rice', 'Milk']);
    assert.equal(records[1].deviceLabel, 'Android phone');
    assert.equal(records[1].purchaseId, '1');
});

test('room clear marker prevents completed cart items from resurrecting old history', () => {
    const records = purchaseRecordsFromCompletedItems([
        { id: 1, name: 'Old milk', completed: true, boughtAt: 100 },
        { id: 2, name: 'New bread', completed: true, boughtAt: 201 }
    ], { after: 200 });

    assert.deepEqual(records.map(record => record.name), ['New bread']);
});
