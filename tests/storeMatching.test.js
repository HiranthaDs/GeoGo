import test from 'node:test';
import assert from 'node:assert/strict';

import {
    canBuyItemAtStore,
    isItemBuyableAtStore,
    sortItemsForPreferredStore
} from '../src/core/storeMatching.js';

test('preferred supermarket items move first without changing their relative order', () => {
    const items = [
        { id: 1, name: 'Medicine', categoryId: 'pharmacy' },
        { id: 2, name: 'Bread', categoryId: 'bakery' },
        { id: 3, name: 'Fuel', categoryId: 'fuel' },
        { id: 4, name: 'Milk', categoryId: 'dairy' }
    ];
    const ordered = sortItemsForPreferredStore(items, { storeCategory: 'supermarket' });

    assert.deepEqual(ordered.map(item => item.id), [2, 4, 1, 3]);
    assert.deepEqual(items.map(item => item.id), [1, 2, 3, 4]);
});

test('store-provided buyable item identities are respected', () => {
    const item = { id: 8, name: 'Special order', categoryId: 'pharmacy' };
    const store = { storeCategory: 'bakery', buyableItems: [{ ...item }] };

    assert.equal(isItemBuyableAtStore(item, store), true);
    assert.equal(canBuyItemAtStore('pharmacy', 'bakery'), false);
});
