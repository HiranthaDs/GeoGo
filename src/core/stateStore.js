import { mergeMembers } from './memberUtils.js';

/**
 * Central State Store for Geo Go Application
 * Contains all global data, context, and UI callback references.
 * Designed to act as the single source of truth to power reactive UI patterns.
 */
export const state = {
    appId: typeof __app_id !== 'undefined' ? __app_id : 'family-radar-default',
    globalUserContext: { name: 'Family Member', email: '', photo: null, uid: null },
    groceryItems: [],
    familyMembers: [],
    cloudMembers: [],
    localMembers: [],
    isAdmin: false,
    currentRoleName: 'Admin',
    syncMode: 'NONE', // 'LOCAL' | 'CLOUD' | 'NONE'
    currentCloudRoomId: null,
    currentCloudRoomName: null,
    localPin: null,
    localSharingActive: false,
    localRole: null, // 'host' | 'member'
    localConnectionStatus: 'idle', // 'idle' | 'connecting' | 'connected' | 'reconnecting'
    shoppingActive: false,
    shoppingStartedAt: null,
    shoppingUpdatedAt: null,
    analyticsRecords: [],
    activityRecords: [],
    historyClearedAt: 0,
    
    // Callbacks to notify UI layers
    onUserUpdate: null,
    onListUpdate: null,
    onFamilyUpdate: null,
    onSyncModeChange: null,
    onShoppingUpdate: null,
    onHistoryUpdate: null
};

export function setUser(user) {
    if (user && !user.isAnonymous) {
        state.globalUserContext.name = user.displayName || user.email.split('@')[0] || 'Family Member';
        state.globalUserContext.email = user.email;
        state.globalUserContext.photo = user.photoURL;
        state.globalUserContext.uid = user.uid;
    } else {
        state.globalUserContext = {
            name: 'Family Member',
            email: '',
            photo: null,
            uid: user ? user.uid : null
        };
    }
    if (state.onUserUpdate) state.onUserUpdate(user);
}

export function setGroceryItems(items) {
    state.groceryItems = items;
    if (state.onListUpdate) state.onListUpdate();
}

export function setFamilyMembers(members) {
    state.familyMembers = mergeMembers(Array.isArray(members) ? members : []);
    if (state.onFamilyUpdate) state.onFamilyUpdate();
}

function refreshMergedMembers() {
    // Keep channel-specific rosters intact, then derive one hybrid roster for
    // consumers that should not render a person twice.
    state.familyMembers = mergeMembers(state.cloudMembers, state.localMembers);
    if (state.onFamilyUpdate) state.onFamilyUpdate();
}

export function setCloudMembers(members) {
    state.cloudMembers = mergeMembers(Array.isArray(members) ? members : []);
    refreshMergedMembers();
}

export function setLocalMembers(members) {
    state.localMembers = mergeMembers(Array.isArray(members) ? members : []);
    refreshMergedMembers();
}

/**
 * Appends a new item to the global grocery list.
 * @param {Object} item - The grocery item containing id, name, category, priority, and estimatedPrice
 */
export function addGroceryItem(item) {
    state.groceryItems.push(item);
    if (state.onListUpdate) state.onListUpdate();
}

export function completeGroceryItem(id, boughtBy = null, boughtAt = Date.now()) {
    const item = state.groceryItems.find(i => i.id === id);
    if (item) {
        item.completed = true;
        item.availability = 'bought';
        delete item.notFoundBy;
        delete item.notFoundAt;
        delete item.notFoundStore;
        if (boughtBy) {
            item.boughtBy = boughtBy;
            item.boughtAt = Number(boughtAt) || Date.now();
        }
        item.updatedAt = Date.now();
        item.updatedBy = boughtBy || state.globalUserContext.name;
    }
    if (state.onListUpdate) state.onListUpdate();
}

export function markGroceryItemNotFound(id, details = {}) {
    const item = state.groceryItems.find(candidate => String(candidate.id) === String(id));
    if (!item) return false;

    const now = Number(details.at) || Date.now();
    const memberName = String(details.by || state.globalUserContext.name || 'Family Member').trim();
    const storeName = String(details.storeName || '').trim();
    item.availability = 'not_found';
    item.notFoundBy = memberName;
    item.notFoundAt = now;
    item.notFoundStore = storeName || null;
    item.updatedAt = now;
    item.updatedBy = memberName;
    if (state.onListUpdate) state.onListUpdate();
    return true;
}

export function clearGroceryItemNotFound(id, details = {}) {
    const item = state.groceryItems.find(candidate => String(candidate.id) === String(id));
    if (!item) return false;

    const now = Number(details.at) || Date.now();
    const memberName = String(details.by || state.globalUserContext.name || 'Family Member').trim();
    item.availability = 'needed';
    delete item.notFoundBy;
    delete item.notFoundAt;
    delete item.notFoundStore;
    item.updatedAt = now;
    item.updatedBy = memberName;
    if (state.onListUpdate) state.onListUpdate();
    return true;
}

export function isGroceryItemNotFound(item) {
    return item?.availability === 'not_found';
}

export function deleteGroceryItem(id) {
    state.groceryItems = state.groceryItems.filter(i => i.id !== id);
    if (state.onListUpdate) state.onListUpdate();
}

export function setSyncMode(mode, currentRole, adminStatus, cloudRoomId = null, cloudRoomName = null) {
    const nextCloudRoomId = mode === 'CLOUD' ? (cloudRoomId || null) : null;
    const historyScopeChanged = state.currentCloudRoomId !== nextCloudRoomId || state.syncMode !== mode;
    if (historyScopeChanged) {
        state.historyClearedAt = 0;
        // History belongs to a room/account scope. Never let records from the
        // previous room remain visible while the next room hydrates.
        state.analyticsRecords = [];
        state.activityRecords = [];
    }
    state.syncMode = mode;
    state.currentRoleName = currentRole;
    state.isAdmin = adminStatus;
    state.currentCloudRoomId = mode === 'CLOUD' ? (cloudRoomId || null) : null;
    state.currentCloudRoomName = mode === 'CLOUD' ? (cloudRoomName || null) : null;
    
    if (state.onSyncModeChange) state.onSyncModeChange();
}

export function setLocalSharing(active, role = null, pin = null, status = 'idle') {
    const nextPin = active ? (pin || state.localPin) : null;
    const historyScopeChanged = state.syncMode !== 'CLOUD'
        && (state.localSharingActive !== Boolean(active) || state.localPin !== nextPin);
    if (historyScopeChanged) {
        state.historyClearedAt = 0;
        state.analyticsRecords = [];
        state.activityRecords = [];
    }
    state.localSharingActive = Boolean(active);
    state.localRole = active ? role : null;
    state.localPin = nextPin;
    state.localConnectionStatus = active ? status : 'idle';

    if (active && state.syncMode === 'NONE') {
        state.syncMode = 'LOCAL';
        state.currentRoleName = state.globalUserContext.name;
        state.isAdmin = role === 'host';
    } else if (!active && state.syncMode === 'LOCAL') {
        state.syncMode = 'NONE';
        state.isAdmin = false;
    }

    if (state.onSyncModeChange) state.onSyncModeChange();
}

export function setShoppingPresence(active, details = {}) {
    const nextActive = Boolean(active);
    const now = Number(details.at) || Date.now();
    const previousStartedAt = state.shoppingStartedAt;
    state.shoppingActive = nextActive;
    state.shoppingStartedAt = nextActive
        ? (Number(details.startedAt) || previousStartedAt || now)
        : null;
    state.shoppingUpdatedAt = now;
    if (state.onShoppingUpdate) state.onShoppingUpdate();
    return {
        active: state.shoppingActive,
        startedAt: state.shoppingStartedAt,
        updatedAt: state.shoppingUpdatedAt
    };
}

function historyTimestamp(record) {
    const value = record?.at ?? record?.boughtAt ?? 0;
    if (value && typeof value.toMillis === 'function') return Number(value.toMillis()) || 0;
    if (value && typeof value.toDate === 'function') return Number(value.toDate()?.getTime?.()) || 0;
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
    const parsed = Date.parse(String(value || ''));
    return Number.isFinite(parsed) ? parsed : 0;
}

function mergeHistoryRecords(currentRecords = [], incomingRecords = []) {
    const records = new Map();
    // Merge by stable identity; event time wins, then later input breaks a tie.
    [...currentRecords, ...incomingRecords].filter(Boolean).forEach(record => {
        const recordTime = historyTimestamp(record);
        if (state.historyClearedAt && recordTime <= state.historyClearedAt) return;
        const key = String(record.id || record.purchaseId || record.eventId || `${record.type || 'record'}:${record.itemId || record.name || ''}:${record.at || record.boughtAt || 0}`);
        const existing = records.get(key);
        const existingTime = historyTimestamp(existing);
        const nextTime = historyTimestamp(record);
        if (!existing || nextTime >= existingTime) records.set(key, { ...existing, ...record, id: key });
    });
    return [...records.values()].sort((a, b) => (
        historyTimestamp(b) - historyTimestamp(a)
    ));
}

export function setHistoryClearedAt(at, { clearOlder = true, replace = false } = {}) {
    const timestamp = Math.max(0, Number(at) || 0);
    // Within one hydrated scope the cutoff is monotonic; replace is reserved for
    // loading a different scope's independently stored cutoff.
    if (!replace && timestamp < Number(state.historyClearedAt || 0)) return false;
    state.historyClearedAt = timestamp;
    if (clearOlder && timestamp) {
        state.analyticsRecords = state.analyticsRecords.filter(record => historyTimestamp(record) > timestamp);
        state.activityRecords = state.activityRecords.filter(record => historyTimestamp(record) > timestamp);
    }
    if (state.onHistoryUpdate) state.onHistoryUpdate();
    return true;
}

export function setAnalyticsRecords(records, { replace = false } = {}) {
    state.analyticsRecords = mergeHistoryRecords(replace ? [] : state.analyticsRecords, Array.isArray(records) ? records : []);
    if (state.onHistoryUpdate) state.onHistoryUpdate();
}

export function setActivityRecords(records, { replace = false } = {}) {
    state.activityRecords = mergeHistoryRecords(replace ? [] : state.activityRecords, Array.isArray(records) ? records : []);
    if (state.onHistoryUpdate) state.onHistoryUpdate();
}

export function addAnalyticsRecord(record) {
    setAnalyticsRecords([record]);
}

export function addActivityRecord(record) {
    setActivityRecords([record]);
}

export function clearHistoryRecords() {
    state.analyticsRecords = [];
    state.activityRecords = [];
    if (state.onHistoryUpdate) state.onHistoryUpdate();
}

export function getSharingMode() {
    if (state.syncMode === 'CLOUD' && state.localSharingActive) return 'HYBRID';
    if (state.syncMode === 'CLOUD') return 'CLOUD';
    if (state.localSharingActive || state.syncMode === 'LOCAL') return 'LOCAL';
    return 'DEVICE';
}
