import assert from 'node:assert/strict';
import test from 'node:test';

import { mergeCloudItems } from '../src/core/cloudCart.js';

test('an offline completed item stays completed when an older room snapshot arrives', () => {
    const merged = mergeCloudItems(
        [{ id: 1, name: 'Milk', completed: false, updatedAt: 100 }],
        [{ id: 1, name: 'Milk', completed: true, boughtAt: 200, updatedAt: 200 }]
    );

    assert.equal(merged[0].completed, true);
    assert.equal(merged[0].boughtAt, 200);
});

test('a newer remote item wins and durable delete markers are applied last', () => {
    const merged = mergeCloudItems(
        [
            { id: 1, name: 'Milk renamed', updatedAt: 300 },
            { id: 2, name: 'Bread', updatedAt: 300 }
        ],
        [
            { id: 1, name: 'Milk', updatedAt: 200 },
            { id: 3, name: 'Rice', updatedAt: 250 }
        ],
        ['2']
    );

    assert.deepEqual(merged.map(item => item.name), ['Milk renamed', 'Rice']);
});

