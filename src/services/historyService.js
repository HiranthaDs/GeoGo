import {
    addActivityRecord,
    addAnalyticsRecord,
    clearHistoryRecords,
    setActivityRecords,
    setAnalyticsRecords,
    setHistoryClearedAt,
    state
} from '../core/stateStore.js';
import { getCurrentDeviceContext } from '../core/deviceIdentity.js';
import { normalizeEmail } from '../core/memberUtils.js';
import { purchaseRecordsFromCompletedItems } from '../core/purchaseHistory.js';
import {
    clearCloudLifetimeHistory,
    fetchActivityData,
    fetchAnalyticsData,
    logActivityEntry,
    logAnalyticsItem
} from './dbService.js';
import { showToast } from '../ui/notificationsUI.js';

const HISTORY_STORAGE_PREFIX = 'familyRadar_lifetimeHistory_';
const clearedAtByScope = new Map();
const pendingWritesByScope = new Map();
const flushesByScope = new Map();
const retryTimersByScope = new Map();
const retryAttemptsByScope = new Map();
let historyLoadEpoch = 0;

function clearHistoryRetry(scope) {
    const timer = retryTimersByScope.get(scope);
    if (timer) clearTimeout(timer);
    retryTimersByScope.delete(scope);
    retryAttemptsByScope.delete(scope);
}

function scheduleHistoryRetry(scope, roomId) {
    if (typeof window === 'undefined' || retryTimersByScope.has(scope)) return;
    if (getHistoryScope() !== scope || state.currentCloudRoomId !== roomId) return;
    const attempt = Number(retryAttemptsByScope.get(scope) || 0);
    const baseDelay = Math.min(30_000, 2_000 * (2 ** Math.min(attempt, 4)));
    const delay = baseDelay + Math.floor(Math.random() * Math.min(1_000, baseDelay / 4));
    retryAttemptsByScope.set(scope, attempt + 1);
    retryTimersByScope.set(scope, setTimeout(() => {
        retryTimersByScope.delete(scope);
        if (getHistoryScope() === scope && state.currentCloudRoomId === roomId) {
            void flushLifetimeHistoryOutbox();
        }
    }, delay));
}

function getHistoryScope() {
    // Persist each account-room pair separately so signing out or switching
    // rooms cannot expose another scope's history or pending writes.
    if (state.syncMode === 'CLOUD' && state.currentCloudRoomId) {
        const account = normalizeEmail(state.globalUserContext.email) || String(state.globalUserContext.uid || 'anonymous');
        return `cloud-${state.currentCloudRoomId}-${account}`;
    }
    if (state.localSharingActive && state.localPin) return `local-${state.localPin}`;
    return 'device';
}

function getHistoryStorageKey() {
    return `${HISTORY_STORAGE_PREFIX}${getHistoryScope()}`;
}

function readStoredHistory() {
    try {
        const saved = JSON.parse(localStorage.getItem(getHistoryStorageKey()));
        const scope = getHistoryScope();
        const clearedAt = Number(saved?.clearedAt) || 0;
        if (clearedAt) clearedAtByScope.set(scope, clearedAt);
        const pending = pendingWritesByScope.get(scope) || { analytics: [], activity: [] };
        const mergePending = (kind, records) => {
            const merged = new Map();
            [...pending[kind], ...(Array.isArray(records) ? records : [])].forEach(record => {
                merged.set(recordKey(kind, record), record);
            });
            pending[kind] = [...merged.values()];
        };
        mergePending('analytics', saved?.outbox?.analytics);
        mergePending('activity', saved?.outbox?.activity);
        pendingWritesByScope.set(scope, pending);
        return {
            analytics: Array.isArray(saved?.analytics) ? saved.analytics : [],
            activity: Array.isArray(saved?.activity) ? saved.activity : [],
            pending,
            clearedAt,
            exists: Boolean(saved)
        };
    } catch {
        return { analytics: [], activity: [], pending: { analytics: [], activity: [] }, clearedAt: 0, exists: false };
    }
}

function pendingWrites(scope = getHistoryScope()) {
    if (!pendingWritesByScope.has(scope)) {
        pendingWritesByScope.set(scope, { analytics: [], activity: [] });
    }
    return pendingWritesByScope.get(scope);
}

function recordKey(kind, record) {
    return String(kind === 'analytics'
        ? (record.purchaseId || record.id)
        : (record.eventId || record.id));
}

function historyTime(value) {
    if (value && typeof value.toMillis === 'function') return Number(value.toMillis()) || 0;
    if (value && typeof value.toDate === 'function') return Number(value.toDate()?.getTime?.()) || 0;
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
    const parsed = Date.parse(String(value || ''));
    return Number.isFinite(parsed) ? parsed : 0;
}

function queueHistoryWrite(kind, record) {
    if (state.syncMode !== 'CLOUD' || !state.currentCloudRoomId) return;
    const queue = pendingWrites()[kind];
    const key = recordKey(kind, record);
    const index = queue.findIndex(candidate => recordKey(kind, candidate) === key);
    if (index >= 0) queue[index] = record;
    else queue.push(record);
}

export function saveLifetimeHistoryToStorage() {
    try {
        const scope = getHistoryScope();
        const clearedAt = Math.max(
            Number(clearedAtByScope.get(scope) || 0),
            Number(state.historyClearedAt || 0)
        );
        clearedAtByScope.set(scope, clearedAt);
        localStorage.setItem(getHistoryStorageKey(), JSON.stringify({
            analytics: state.analyticsRecords,
            activity: state.activityRecords,
            clearedAt: clearedAt || null,
            outbox: pendingWrites(),
            savedAt: Date.now()
        }));
        return true;
    } catch (error) {
        console.warn('Unable to save lifetime history on this device:', error);
        return false;
    }
}

export async function flushLifetimeHistoryOutbox() {
    if (state.syncMode !== 'CLOUD' || !state.currentCloudRoomId) return true;
    const roomId = state.currentCloudRoomId;
    const scope = getHistoryScope();
    // A scope-level single flight preserves queue order and prevents two online
    // events from uploading the same record concurrently.
    if (flushesByScope.has(scope)) return flushesByScope.get(scope);

    const flush = (async () => {
        const queue = pendingWrites(scope);
        const clearedAt = Number(clearedAtByScope.get(scope) || state.historyClearedAt || 0);
        queue.analytics = queue.analytics.filter(record => historyTime(record.boughtAt) > clearedAt);
        queue.activity = queue.activity.filter(record => historyTime(record.at) > clearedAt);

        for (const record of [...queue.analytics]) {
            if (state.currentCloudRoomId !== roomId || getHistoryScope() !== scope) return false;
            if (await logAnalyticsItem(record)) {
                queue.analytics = queue.analytics.filter(candidate => recordKey('analytics', candidate) !== recordKey('analytics', record));
            }
        }
        for (const record of [...queue.activity]) {
            if (state.currentCloudRoomId !== roomId || getHistoryScope() !== scope) return false;
            if (await logActivityEntry(record)) {
                queue.activity = queue.activity.filter(candidate => recordKey('activity', candidate) !== recordKey('activity', record));
            }
        }
        if (state.currentCloudRoomId !== roomId || getHistoryScope() !== scope) return false;
        saveLifetimeHistoryToStorage();
        const complete = queue.analytics.length === 0 && queue.activity.length === 0;
        if (complete) clearHistoryRetry(scope);
        else scheduleHistoryRetry(scope, roomId);
        return complete;
    })().finally(() => flushesByScope.delete(scope));
    flushesByScope.set(scope, flush);
    return flush;
}

if (typeof window !== 'undefined') {
    window.addEventListener('online', () => {
        if (state.syncMode === 'CLOUD' && state.currentCloudRoomId) {
            const scope = getHistoryScope();
            const timer = retryTimersByScope.get(scope);
            if (timer) clearTimeout(timer);
            retryTimersByScope.delete(scope);
            void flushLifetimeHistoryOutbox();
        }
    });
}

function completedItemsAsAnalytics() {
    return purchaseRecordsFromCompletedItems(state.groceryItems || [], {
        after: state.historyClearedAt
    });
}

export async function loadLifetimeHistory({ forceCloud = false } = {}) {
    const loadEpoch = ++historyLoadEpoch;
    const scope = getHistoryScope();
    const stored = readStoredHistory();
    const previousScopeClearedAt = clearedAtByScope.get(scope) || 0;
    const effectiveClearedAt = Math.max(
        Number(state.historyClearedAt) || 0,
        Number(stored.clearedAt) || 0,
        Number(previousScopeClearedAt) || 0
    );
    clearedAtByScope.set(scope, effectiveClearedAt);
    setHistoryClearedAt(effectiveClearedAt, { replace: true });

    if (state.syncMode === 'CLOUD' && state.currentCloudRoomId) {
        const roomId = state.currentCloudRoomId;
        const cachedAnalytics = [...stored.analytics, ...stored.pending.analytics];
        const cachedActivity = [...stored.activity, ...stored.pending.activity];
        // A missing/evicted cache must never erase a live Firestore snapshot.
        // Hydrate a blank scope from cache, otherwise merge only the durable
        // pending writes that have not reached Firestore yet.
        if (stored.exists && state.analyticsRecords.length === 0) {
            setAnalyticsRecords(cachedAnalytics, { replace: true });
        } else if (stored.pending.analytics.length) {
            setAnalyticsRecords(stored.pending.analytics);
        }
        if (stored.exists && state.activityRecords.length === 0) {
            setActivityRecords(cachedActivity, { replace: true });
        } else if (stored.pending.activity.length) {
            setActivityRecords(stored.pending.activity);
        }
        const [analytics, activity] = await Promise.all([
            fetchAnalyticsData(roomId),
            fetchActivityData(roomId)
        ]);
        // Ignore a response started for an account or room that is no longer
        // active by the time Firestore returns.
        if (loadEpoch !== historyLoadEpoch || state.currentCloudRoomId !== roomId || getHistoryScope() !== scope) {
            return { analytics: [...state.analyticsRecords], activity: [...state.activityRecords] };
        }
        if (Array.isArray(analytics)) {
            setAnalyticsRecords([
                ...analytics,
                ...stored.pending.analytics,
                ...completedItemsAsAnalytics()
            ]);
        }
        if (Array.isArray(activity)) setActivityRecords([...activity, ...stored.pending.activity]);
        void flushLifetimeHistoryOutbox();
    } else {
        const migratedAnalytics = stored.analytics.length || stored.clearedAt
            ? stored.analytics
            : completedItemsAsAnalytics();
        setAnalyticsRecords(migratedAnalytics, { replace: true });
        setActivityRecords(stored.activity, { replace: true });
    }
    saveLifetimeHistoryToStorage();
    return {
        analytics: [...state.analyticsRecords],
        activity: [...state.activityRecords]
    };
}

function currentActor(overrides = {}) {
    const device = getCurrentDeviceContext();
    return {
        actorId: overrides.actorId || state.globalUserContext.uid || state.globalUserContext.email || 'device-user',
        actorName: overrides.actorName || overrides.by || state.globalUserContext.name || 'Family Member',
        actorEmail: overrides.actorEmail || state.globalUserContext.email || '',
        actorPhoto: overrides.actorPhoto || state.globalUserContext.photo || null,
        deviceId: overrides.deviceId || device.deviceId,
        deviceLabel: overrides.deviceLabel || device.deviceLabel
    };
}

export async function recordRoomActivity(type, details = {}) {
    const at = Number(details.at) || Date.now();
    const actor = currentActor(details);
    const eventId = String(details.eventId || `${type}-${details.itemId || 'room'}-${at}-${actor.actorId}`);
    const record = {
        id: eventId,
        eventId,
        type: String(type || 'updated'),
        at,
        ...actor,
        itemId: details.itemId ?? null,
        itemName: details.itemName || '',
        storeName: details.storeName || '',
        detail: details.detail || '',
        sessionId: details.sessionId || null
    };
    addActivityRecord(record);
    queueHistoryWrite('activity', record);
    saveLifetimeHistoryToStorage();
    if (state.syncMode === 'CLOUD') void flushLifetimeHistoryOutbox();
    return record;
}

export async function recordPurchase(item, actorOverrides = {}) {
    if (!item) return false;
    const boughtAt = Number(item.boughtAt) || Date.now();
    const actor = currentActor({
        ...actorOverrides,
        actorName: actorOverrides.actorName || item.boughtBy,
        actorEmail: actorOverrides.actorEmail || item.boughtByEmail
    });
    const purchaseId = String(item.purchaseId || item.id);
    const record = {
        id: `purchase-${purchaseId}`,
        purchaseId,
        name: item.name,
        categoryId: item.categoryId,
        boughtBy: actor.actorName,
        boughtByEmail: actor.actorEmail,
        boughtByPhoto: actor.actorPhoto,
        boughtAt,
        deviceId: actor.deviceId,
        deviceLabel: actor.deviceLabel
    };
    addAnalyticsRecord(record);
    queueHistoryWrite('analytics', record);
    saveLifetimeHistoryToStorage();
    if (state.syncMode === 'CLOUD') void flushLifetimeHistoryOutbox();
    await recordRoomActivity('completed', {
            ...actor,
            eventId: actorOverrides.eventId || `completed-${purchaseId}-${boughtAt}`,
            at: boughtAt,
            itemId: item.id,
            itemName: item.name
        });
    return true;
}

export async function clearLifetimeHistory() {
    const sharedRoom = state.syncMode === 'CLOUD' || state.localSharingActive;
    if (sharedRoom && !state.isAdmin) {
        showToast('Only the room host can clear lifetime history.', {
            detail: 'Every member can still view and export the shared records.'
        });
        return false;
    }
    const clearedAt = Date.now();
    if (state.syncMode === 'CLOUD') {
        // Publish the cutoff before local removal. Listeners can then reject old
        // records even if physical subcollection cleanup is interrupted.
        const cleared = await clearCloudLifetimeHistory(clearedAt);
        if (!cleared) return false;
    }

    const scope = getHistoryScope();
    clearHistoryRetry(scope);
    clearedAtByScope.set(scope, clearedAt);
    pendingWritesByScope.set(scope, { analytics: [], activity: [] });
    setHistoryClearedAt(clearedAt);
    clearHistoryRecords();
    saveLifetimeHistoryToStorage();
    window.dispatchEvent(new Event('lifetime-history-cleared'));
    showToast('Lifetime analytics cleared', {
        detail: 'Purchase analytics and the room activity log were permanently removed.',
        tone: 'success'
    });
    return true;
}

export function describeActivity(record) {
    const item = record?.itemName ? ` “${record.itemName}”` : '';
    switch (record?.type) {
        case 'added': return `added${item} to the cart`;
        case 'completed': return `bought${item}`;
        case 'deleted': return `deleted${item} from the cart`;
        case 'not_found': return `could not find${item}${record.storeName ? ` at ${record.storeName}` : ''}`;
        case 'restored': return `restored${item} to the shopping list`;
        case 'shopping_started': return 'started a shopping trip';
        case 'shopping_ended': return 'ended their shopping trip';
        case 'member_invited': return `invited ${record.detail || 'a member'} to the room`;
        default: return record?.detail || 'updated the room';
    }
}
