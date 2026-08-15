import assert from 'node:assert/strict';
import test from 'node:test';

import {
    activeCloudRoomStorageKey,
    cloudRoomCacheStorageKey,
    pendingCloudCartStorageKey,
    promptedCloudRoomsStorageKey
} from '../src/core/cloudStorageKeys.js';

test('cloud room, invite, cache, and cart keys are isolated by signed-in account', () => {
    assert.notEqual(activeCloudRoomStorageKey('alex@example.com'), activeCloudRoomStorageKey('sam@example.com'));
    assert.notEqual(promptedCloudRoomsStorageKey('alex@example.com'), promptedCloudRoomsStorageKey('sam@example.com'));
    assert.notEqual(cloudRoomCacheStorageKey('room-1', 'alex@example.com'), cloudRoomCacheStorageKey('room-1', 'sam@example.com'));
    assert.notEqual(pendingCloudCartStorageKey('room-1', 'alex@example.com'), pendingCloudCartStorageKey('room-1', 'sam@example.com'));
});

test('cloud storage keys normalize account casing deterministically', () => {
    assert.equal(activeCloudRoomStorageKey(' Alex@Example.COM '), activeCloudRoomStorageKey('alex@example.com'));
    assert.equal(cloudRoomCacheStorageKey('room-1', 'Alex@Example.COM'), cloudRoomCacheStorageKey('room-1', 'alex@example.com'));
    assert.notEqual(cloudRoomCacheStorageKey('ROOM-1', 'alex@example.com'), cloudRoomCacheStorageKey('room-1', 'alex@example.com'));
});
