import test from 'node:test';
import assert from 'node:assert/strict';

import {
    CART_VIEW_INTENT_KEY,
    consumeCartViewIntent,
    getCartFiltersForView,
    matchesCartFilters,
    normalizeCartPriority,
    saveCartViewIntent
} from '../src/core/cartFilters.js';

function createMemoryStorage() {
    const values = new Map();
    return {
        getItem(key) {
            return values.has(key) ? values.get(key) : null;
        },
        setItem(key, value) {
            values.set(key, String(value));
        },
        removeItem(key) {
            values.delete(key);
        }
    };
}

test('hero cart views map to status and priority filters', () => {
    assert.deepEqual(getCartFiltersForView('high'), { status: 'all', priority: 'High' });
    assert.deepEqual(getCartFiltersForView('medium'), { status: 'all', priority: 'Medium' });
    assert.deepEqual(getCartFiltersForView('not_found'), { status: 'not_found', priority: 'all' });
    assert.deepEqual(getCartFiltersForView('all'), { status: 'all', priority: 'all' });
    assert.equal(getCartFiltersForView('unknown'), null);
});

test('cart view intent is stored for one consumption only', () => {
    const storage = createMemoryStorage();

    assert.equal(saveCartViewIntent('HIGH', storage), true);
    assert.equal(storage.getItem(CART_VIEW_INTENT_KEY), 'high');
    assert.deepEqual(consumeCartViewIntent(storage), {
        view: 'high',
        status: 'all',
        priority: 'High'
    });
    assert.equal(storage.getItem(CART_VIEW_INTENT_KEY), null);
    assert.equal(consumeCartViewIntent(storage), null);
});

test('the all intent explicitly clears both cart filters', () => {
    const storage = createMemoryStorage();

    assert.equal(saveCartViewIntent('all', storage), true);
    assert.deepEqual(consumeCartViewIntent(storage), {
        view: 'all',
        status: 'all',
        priority: 'all'
    });
});

test('invalid cart intents are rejected and stale invalid values are discarded', () => {
    const storage = createMemoryStorage();

    assert.equal(saveCartViewIntent('urgent', storage), false);
    storage.setItem(CART_VIEW_INTENT_KEY, 'urgent');
    assert.equal(consumeCartViewIntent(storage), null);
    assert.equal(storage.getItem(CART_VIEW_INTENT_KEY), null);
});

test('priority filtering treats missing priority as Medium', () => {
    const legacyItem = { id: 1, availability: 'needed' };
    const highItem = { id: 2, priority: 'High', availability: 'needed' };

    assert.equal(normalizeCartPriority(), 'Medium');
    assert.equal(matchesCartFilters(legacyItem, { status: 'all', priority: 'Medium' }), true);
    assert.equal(matchesCartFilters(legacyItem, { status: 'all', priority: 'High' }), false);
    assert.equal(matchesCartFilters(highItem, { status: 'all', priority: 'High' }), true);
});

test('status and priority filters combine without hiding the all view', () => {
    const missingHigh = { priority: 'High', availability: 'not_found' };
    const neededLow = { priority: 'Low', availability: 'needed' };

    assert.equal(matchesCartFilters(missingHigh, { status: 'not_found', priority: 'High' }), true);
    assert.equal(matchesCartFilters(missingHigh, { status: 'needed', priority: 'High' }), false);
    assert.equal(matchesCartFilters(neededLow, { status: 'all', priority: 'all' }), true);
});
