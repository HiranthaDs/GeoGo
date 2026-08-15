import assert from 'node:assert/strict';
import test from 'node:test';

import {
    clearLocalPresenceEnded,
    getCurrentDeviceContext,
    getDeviceId,
    getDeviceLabel,
    getLocalPresenceEndedAt,
    markLocalPresenceEnded
} from '../src/core/deviceIdentity.js';

test('installation identity is stable and presence end markers are account-scoped', () => {
    const savedDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const values = new Map();
    Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
            getItem: key => values.get(key) ?? null,
            setItem: (key, value) => values.set(key, String(value)),
            removeItem: key => values.delete(key)
        }
    });

    try {
        const firstId = getDeviceId();
        assert.ok(firstId.length >= 12);
        assert.equal(getDeviceId(), firstId);

        markLocalPresenceEnded('alex@example.com', 1234);
        assert.equal(getLocalPresenceEndedAt('alex@example.com'), 1234);
        assert.equal(getLocalPresenceEndedAt('sam@example.com'), 0);
        clearLocalPresenceEnded('alex@example.com');
        assert.equal(getLocalPresenceEndedAt('alex@example.com'), 0);
    } finally {
        if (savedDescriptor) Object.defineProperty(globalThis, 'localStorage', savedDescriptor);
        else delete globalThis.localStorage;
    }
});

test('device context derives a readable device type from the browser environment', () => {
    const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const savedMatchMedia = Object.getOwnPropertyDescriptor(globalThis, 'matchMedia');
    const savedStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const values = new Map();

    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
            userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Mobile',
            standalone: false
        }
    });
    Object.defineProperty(globalThis, 'matchMedia', {
        configurable: true,
        value: () => ({ matches: false })
    });
    Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
            getItem: key => values.get(key) ?? null,
            setItem: (key, value) => values.set(key, String(value))
        }
    });

    try {
        assert.equal(getDeviceLabel(), 'Android phone');
        const context = getCurrentDeviceContext();
        assert.equal(context.deviceLabel, 'Android phone');
        assert.ok(context.deviceId.length >= 12);

        Object.defineProperty(globalThis, 'matchMedia', {
            configurable: true,
            value: () => ({ matches: true })
        });
        assert.equal(getDeviceLabel(), 'Android phone · installed app');
    } finally {
        if (savedNavigator) Object.defineProperty(globalThis, 'navigator', savedNavigator);
        else delete globalThis.navigator;
        if (savedMatchMedia) Object.defineProperty(globalThis, 'matchMedia', savedMatchMedia);
        else delete globalThis.matchMedia;
        if (savedStorage) Object.defineProperty(globalThis, 'localStorage', savedStorage);
        else delete globalThis.localStorage;
    }
});
