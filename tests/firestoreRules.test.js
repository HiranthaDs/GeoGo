import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
const dbService = readFileSync(new URL('../src/services/dbService.js', import.meta.url), 'utf8');
const historyService = readFileSync(new URL('../src/services/historyService.js', import.meta.url), 'utf8');
const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');

function extractBracedBlock(source, marker) {
    const markerIndex = source.indexOf(marker);
    assert.notEqual(markerIndex, -1, `Missing source marker: ${marker}`);
    const openingBrace = source.indexOf('{', markerIndex + marker.length);
    assert.notEqual(openingBrace, -1, `Missing opening brace after: ${marker}`);

    let depth = 0;
    for (let index = openingBrace; index < source.length; index += 1) {
        if (source[index] === '{') depth += 1;
        if (source[index] === '}') depth -= 1;
        if (depth === 0) return source.slice(openingBrace + 1, index);
    }
    throw new Error(`Unclosed block after: ${marker}`);
}

test('lifetime history creation is attributed to the authenticated email', () => {
    const recorderRule = extractBracedBlock(rules, 'function recordsAuthenticatedUser()');

    assert.match(recorderRule, /request\.resource\.data\.recordedByEmail is string/);
    assert.match(recorderRule, /request\.resource\.data\.recordedByEmail == request\.auth\.token\.email/);
});

for (const collectionName of ['analytics', 'activity']) {
    test(`${collectionName} history entries are readable, append-only, and host-deletable`, () => {
        const block = extractBracedBlock(rules, `match /${collectionName}/{entryId}`);

        assert.match(block, /allow read: if ownsRoom/);
        assert.match(block, /allow create: if recordsAuthenticatedUser\(\)/);
        assert.match(block, /allow update: if false;/);
        assert.match(block, /allow delete: if ownsRoom/);
        assert.doesNotMatch(block, /allow[^;]*update[^;]*belongsToRoom/);
    });
}

test('every lifetime-history upload path records the signed-in writer', () => {
    const migration = extractBracedBlock(dbService, 'async function migrateLifetimeHistoryToCloud');
    const analyticsWrite = extractBracedBlock(dbService, 'export async function logAnalyticsItem');
    const activityWrite = extractBracedBlock(dbService, 'export async function logActivityEntry');

    assert.equal((migration.match(/recordedByEmail:\s*getCurrentEmail\(\)/g) || []).length, 2);
    assert.match(analyticsWrite, /recordedByEmail:\s*getCurrentEmail\(\)/);
    assert.match(activityWrite, /recordedByEmail:\s*getCurrentEmail\(\)/);
});

test('history writes recheck the room clear marker in their transaction', () => {
    const historyWrite = extractBracedBlock(dbService, 'async function createHistoryDocumentIfMissing(reference, data, options = {})');

    assert.match(historyWrite, /transaction\.get\(getRoomRef\(options\.roomId\)\)/);
    assert.match(historyWrite, /recordTime <= \(Number\(room\.historyClearedAt\) \|\| 0\)/);
});

test('cloud cart mutations are queued before their transaction is flushed', () => {
    const saveItems = extractBracedBlock(dbService, 'export async function saveItemsToCloud(items, { deleteIds = [] } = {})');

    assert.ok(saveItems.indexOf('queuePendingCloudCart') < saveItems.indexOf('flushPendingCloudCart'));
});

test('history cleanup preserves records created after the clear cutoff', () => {
    const cleanup = extractBracedBlock(dbService, 'async function deleteCollectionEntries(collectionRef, { timeField, through } = {})');
    const clearHistory = extractBracedBlock(dbService, 'export async function clearCloudLifetimeHistory');

    assert.match(cleanup, /storedHistoryTime\(entry\.data\(\)\?\.\[timeField\]\) <= Number\(through\)/);
    assert.match(clearHistory, /timeField: 'boughtAt'/);
    assert.match(clearHistory, /timeField: 'at'/);
});

test('lifetime history retries its durable outbox when connectivity returns', () => {
    assert.match(historyService, /addEventListener\('online',[\s\S]*flushLifetimeHistoryOutbox\(\)/);
    assert.match(historyService, /scheduleHistoryRetry\(scope, roomId\)/);
    assert.match(historyService, /getHistoryScope\(\) !== scope/);
});

test('cloud cache hydration cannot lower or erase already-live room history', () => {
    const loader = extractBracedBlock(historyService, 'export async function loadLifetimeHistory({ forceCloud = false } = {})');
    assert.match(loader, /Number\(state\.historyClearedAt\) \|\| 0/);
    assert.match(loader, /stored\.exists && state\.analyticsRecords\.length === 0/);
    assert.match(loader, /loadEpoch !== historyLoadEpoch/);
});

test('room members can only add or remove unchanged roster entries with matching email access', () => {
    const roomBlock = extractBracedBlock(rules, 'match /artifacts/{appId}/public/data/radar_rooms/{roomId}');
    assert.match(roomBlock, /allowedMembers\.size\(\) == resource\.data\.allowedMembers\.size\(\) \+ 1/);
    assert.match(roomBlock, /allowedMembers\.size\(\) == resource\.data\.allowedMembers\.size\(\) - 1/);
    assert.match(roomBlock, /resource\.data\.allowedMembers\.hasOnly\(request\.resource\.data\.allowedMembers\)/);
    assert.match(roomBlock, /request\.resource\.data\.allowedMembers\.hasOnly\(resource\.data\.allowedMembers\)/);
    assert.doesNotMatch(roomBlock, /affectedKeys\(\)\.hasOnly\(\['allowedMembers'\]\)/);
});

test('live member state is readable by the room but writable only by its authenticated owner', () => {
    const block = extractBracedBlock(rules, 'match /memberStates/{userId}');

    assert.match(block, /allow read: if ownsRoom/);
    assert.match(block, /request\.auth\.uid == userId/);
    assert.match(block, /request\.resource\.data\.email == request\.auth\.token\.email/);

    const presenceWrite = extractBracedBlock(dbService, 'export async function saveShoppingPresenceToCloud(active, presence = {}, { silent = false } = {})');
    assert.match(presenceWrite, /getMemberStateRef\(roomId, userId\)/);
    assert.match(presenceWrite, /transaction\.set\(memberStateRef/);
    assert.match(presenceWrite, /shoppingLeaseUpdatedAt: serverTimestamp\(\)/);
    assert.match(presenceWrite, /shoppingLeaseDeviceIds/);
    assert.doesNotMatch(presenceWrite, /transaction\.update\(roomRef, \{ allowedMembers/);
});

test('live presence waits for the real cloud acknowledgement and retries terminated listeners', () => {
    const publisher = extractBracedBlock(main, 'async function publishShoppingPresence({ silent = false } = {})');
    const setter = extractBracedBlock(main, 'window.setShoppingPresence = async (active, { silent = false } = {}) =>');
    const radarSetup = extractBracedBlock(main, 'window.setupGPSButton = (startBtn, statusText, indicator) =>');

    assert.match(publisher, /if \(shoppingPresencePublishPromise\) return shoppingPresencePublishPromise/);
    assert.match(publisher, /success = await saveShoppingPresenceToCloud/);
    assert.match(
        publisher,
        /const runPromise = \(async \(\) => \{[\s\S]*\}\)\(\);\s*const trackedPromise = runPromise\.finally/,
        'the serialized presence publisher must invoke its async worker before awaiting .finally()'
    );
    assert.match(setter, /published = results\[1\]/);
    assert.match(setter, /return published/);
    assert.match(radarSetup, /void window\.setShoppingPresence\(true\);/);
    assert.match(radarSetup, /const wasTracking = getRadarSnapshot\(\)\.tracking/);
    assert.match(radarSetup, /if \(wasTracking\) void window\.setShoppingPresence\(false\)/);
    assert.match(dbService, /scheduleCloudSubcollectionRetry\(roomId\)/);
    assert.match(dbService, /setCloudSubcollectionHealth\('memberStates', false, roomId, error\)/);
});

test('backgrounding a mobile page does not publish a false shopping stop', () => {
    const lifecycleHandler = extractBracedBlock(main, 'function preserveLiveSessionOnExit()');

    assert.match(main, /addEventListener\('pagehide', preserveLiveSessionOnExit\)/);
    assert.match(main, /addEventListener\('beforeunload', preserveLiveSessionOnExit\)/);
    assert.match(lifecycleHandler, /releaseWakeLock\(\)/);
    assert.doesNotMatch(lifecycleHandler, /setShoppingPresence\(false/);
    assert.doesNotMatch(lifecycleHandler, /setLocalShoppingPresence\(false/);
});

test('a terminal GPS failure does not erase the explicitly shared shopping trip', () => {
    const radarSetup = extractBracedBlock(main, 'window.setupGPSButton = (startBtn, statusText, indicator) =>');
    const failureStart = radarSetup.indexOf('window._geoGoTrackingFailureListener = () =>');
    const failureEnd = radarSetup.indexOf("window.addEventListener('radar-tracking-failed'", failureStart);
    const failureHandler = radarSetup.slice(failureStart, failureEnd);

    assert.match(failureHandler, /updateTrackingAppearance\(false\)/);
    assert.doesNotMatch(failureHandler, /setShoppingPresence\(false/);
    assert.doesNotMatch(failureHandler, /setLocalShoppingPresence\(false/);
});

test('an already-running radar reconciles presence after the cloud room restores', () => {
    const restorePresence = extractBracedBlock(main, 'function restorePendingShoppingPresence()');
    const radarReconciliation = extractBracedBlock(main, "window.addEventListener('radar-stores-updated', event =>");

    assert.ok(restorePresence.indexOf('const radarTracking') < restorePresence.indexOf('if (!pending)'));
    assert.match(restorePresence, /if \(radarTracking\)[\s\S]*setLocalShoppingPresence\(true/);
    assert.match(restorePresence, /publishShoppingPresence\(\{ silent: true \}\)/);
    assert.match(radarReconciliation, /!state\.shoppingActive[\s\S]*setShoppingPresence\(true/);
});

test('the UI does not claim nobody is shopping before cloud presence is ready', () => {
    const mapPresence = extractBracedBlock(main, 'function renderMapShoppingPresence()');
    const dashboardPresence = extractBracedBlock(main, 'function renderDashboardRoomActivity()');

    assert.match(mapPresence, /getCloudRoomSyncHealth\(\)\.memberStates/);
    assert.match(mapPresence, /cloudPresenceReady \? 'No one shopping' : 'Syncing room/);
    assert.match(dashboardPresence, /getCloudRoomSyncHealth\(\)\.memberStates/);
    assert.match(dashboardPresence, /cloudPresenceReady \? '0 active' : 'Syncing'/);
});
