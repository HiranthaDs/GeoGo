import test from 'node:test';
import assert from 'node:assert/strict';
import {
    calculateDistance,
    dedupeAndSortStores,
    getStoreKey,
    getStoresWithinRadius
} from '../src/core/radarUtils.js';

test('distance calculation handles known short distances', () => {
    assert.equal(calculateDistance(6.9271, 79.8612, 6.9271, 79.8612), 0);
    const distance = calculateDistance(6.9271, 79.8612, 6.9316, 79.8612);
    assert.ok(distance > 495 && distance < 505);
});

test('500 metre radar includes 499m and excludes 501m', () => {
    const stores = [
        { name: 'Inside', lat: 1, lon: 1, distance: 499 },
        { name: 'Boundary', lat: 2, lon: 2, distance: 500 },
        { name: 'Outside', lat: 3, lon: 3, distance: 501 }
    ];
    assert.deepEqual(getStoresWithinRadius(stores, 500).map(store => store.name), ['Inside', 'Boundary']);
});

test('stores are deduplicated and sorted nearest first', () => {
    const duplicate = { name: 'Market', lat: 6.9, lon: 79.8, distance: 300 };
    const stores = dedupeAndSortStores([
        duplicate,
        { ...duplicate, distance: 250 },
        { name: 'Bakery', lat: 6.91, lon: 79.81, distance: 100 }
    ]);
    assert.equal(stores.length, 2);
    assert.deepEqual(stores.map(store => store.distance), [100, 250]);
    assert.equal(getStoreKey(stores[1]), 'market:6.90000,79.80000');
});
