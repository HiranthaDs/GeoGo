import { db } from '../config/firebase.js';
import {
    collection,
    deleteDoc,
    doc,
    getDocs,
    onSnapshot,
    query,
    runTransaction,
    serverTimestamp,
    writeBatch,
    where
} from 'firebase/firestore';
import {
    state,
    setActivityRecords,
    setAnalyticsRecords,
    setCloudMembers,
    setGroceryItems,
    setHistoryClearedAt,
    setShoppingPresence,
    setSyncMode
} from '../core/stateStore.js';
import { getCurrentDeviceContext, getLocalPresenceEndedAt } from '../core/deviceIdentity.js';
import { applyShoppingDevicePresence } from '../core/presenceUtils.js';
import { purchaseRecordsFromCompletedItems } from '../core/purchaseHistory.js';
import { mergeCloudItems } from '../core/cloudCart.js';
import {
    activeCloudRoomStorageKey,
    cloudRoomCacheStorageKey,
    pendingCloudCartStorageKey,
    promptedCloudRoomsStorageKey
} from '../core/cloudStorageKeys.js';
import { getMemberKey, mergeMembers, normalizeEmail, normalizeMember } from '../core/memberUtils.js';
import { closeInviteModal, showConfirmModal, showToast } from '../ui/notificationsUI.js';
import { hideLobby, renderCloudInvites } from '../ui/lobbyUI.js';
import {
    announceLocalCloudUpgrade,
    getConnectedLocalMembers,
    saveToLocalStorage
} from './peerService.js';

export async function ensurePersonalCloudRoom() {
    if (!state.globalUserContext.uid || !getCurrentEmail()) return false;
    const uid = state.globalUserContext.uid;
    // Attempt to join the user's personal room first
    const joined = await joinCloudRoom(uid, state.globalUserContext.name, { restoring: true });
    if (joined) return true;
    
    // If it doesn't exist, upgrade their local state to a personal cloud room
    return await upgradeToCloud({ silent: true });
}

const SHOPPING_PRESENCE_TTL_MS = 5 * 60 * 1000;
const MAX_PRESENCE_DEVICES_PER_MEMBER = 12;

let unsubscribeCloudRoom = null;
let unsubscribeInvites = null;
let unsubscribeCloudAnalytics = null;
let unsubscribeCloudActivity = null;
let unsubscribeCloudMemberStates = null;
let cloudSubcollectionRetryTimer = null;
let cloudSubcollectionRetryAttempt = 0;
let cloudSyncWarningAt = 0;
const cloudSubcollectionHealth = {
    analytics: false,
    activity: false,
    memberStates: false
};
let joiningRoomId = null;
let joiningRoomAccount = null;
let joiningRoomToken = null;
const roomMemberSnapshots = new Map();
const suppressedMembershipNotices = new Set();
const reconciledPurchaseVersions = new Map();
const pendingCartFlushes = new Map();
let pendingCartSequence = 0;
let cloudRosterContext = null;
let cloudMemberStateRecords = [];

function getRoomRef(roomId) {
    return doc(db, 'artifacts', state.appId, 'public', 'data', 'radar_rooms', roomId);
}

function getAnalyticsCollection(roomId) {
    return collection(db, 'artifacts', state.appId, 'public', 'data', 'radar_rooms', roomId, 'analytics');
}

function getActivityCollection(roomId) {
    return collection(db, 'artifacts', state.appId, 'public', 'data', 'radar_rooms', roomId, 'activity');
}

function getMemberStatesCollection(roomId) {
    return collection(db, 'artifacts', state.appId, 'public', 'data', 'radar_rooms', roomId, 'memberStates');
}

function getMemberStateRef(roomId, userId = state.globalUserContext.uid) {
    return doc(getMemberStatesCollection(roomId), String(userId || 'missing-user'));
}

function safeHistoryDocumentId(prefix, value) {
    const normalized = String(value || Date.now()).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 120);
    return `${prefix}-${normalized}`;
}

async function createHistoryDocumentIfMissing(reference, data, options = {}) {
    let created = false;
    await runTransaction(db, async transaction => {
        if (options.roomId) {
            const roomSnapshot = await transaction.get(getRoomRef(options.roomId));
            if (!roomSnapshot.exists()) throw new Error('room-not-found');
            const room = roomSnapshot.data();
            if (!isRoomAdmin(room) && !roomContainsEmail(room, getCurrentEmail())) {
                throw new Error('room-access-denied');
            }
            const recordTime = Number(options.recordTime) || 0;
            if (recordTime && recordTime <= (Number(room.historyClearedAt) || 0)) return;
        }
        const snapshot = await transaction.get(reference);
        if (!snapshot.exists()) {
            transaction.set(reference, data);
            created = true;
        }
    });
    return created;
}

async function reconcileCompletedItemPurchases(roomId, room, records) {
    if (!roomId || !getCurrentEmail() || !Array.isArray(records)) return;
    const newestPurchase = records.reduce((latest, record) => Math.max(latest, Number(record.boughtAt) || 0), 0);
    const version = `${Number(room.revision) || 0}:${Number(room.historyClearedAt) || 0}:${records.length}:${newestPurchase}`;
    if (reconciledPurchaseVersions.get(roomId) === version) return;
    reconciledPurchaseVersions.set(roomId, version);
    try {
        for (let index = 0; index < records.length; index += 20) {
            if (state.currentCloudRoomId !== roomId) {
                if (reconciledPurchaseVersions.get(roomId) === version) reconciledPurchaseVersions.delete(roomId);
                return;
            }
            await Promise.all(records.slice(index, index + 20).map(record => (
                createHistoryDocumentIfMissing(
                    doc(getAnalyticsCollection(roomId), safeHistoryDocumentId('purchase', record.purchaseId || record.id)),
                    { ...record, recordedByEmail: getCurrentEmail() },
                    { roomId, recordTime: Number(record.boughtAt) || 0 }
                )
            )));
        }
    } catch (error) {
        if (reconciledPurchaseVersions.get(roomId) === version) reconciledPurchaseVersions.delete(roomId);
        console.warn('Purchase-history reconciliation will retry:', error);
    }
}

async function migrateLifetimeHistoryToCloud(roomId, analyticsRecords = [], activityRecords = []) {
    const writes = [
        ...analyticsRecords.map(record => ({
            ref: doc(getAnalyticsCollection(roomId), safeHistoryDocumentId('purchase', record.purchaseId || record.id)),
            data: {
                ...record,
                purchaseId: String(record.purchaseId || record.id),
                recordedByEmail: getCurrentEmail()
            }
        })),
        ...activityRecords.map(record => ({
            ref: doc(getActivityCollection(roomId), safeHistoryDocumentId('event', record.eventId || record.id)),
            data: {
                ...record,
                eventId: String(record.eventId || record.id),
                recordedByEmail: getCurrentEmail()
            }
        }))
    ];
    for (let index = 0; index < writes.length; index += 20) {
        await Promise.all(writes.slice(index, index + 20).map(write => (
            createHistoryDocumentIfMissing(write.ref, write.data, {
                roomId,
                recordTime: Number(write.data.boughtAt || write.data.at) || 0
            })
        )));
    }
}

function getCurrentEmail() {
    return normalizeEmail(state.globalUserContext.email);
}

function persistCloudRoom(roomId) {
    localStorage.setItem(activeCloudRoomStorageKey(getCurrentEmail()), roomId);
}

function readPersistedCloudRoom() {
    const scopedRoomId = localStorage.getItem(activeCloudRoomStorageKey(getCurrentEmail()));
    if (scopedRoomId) return scopedRoomId;

    // One-time safe migration for hosts from the older unscoped key. A member
    // cache cannot be attributed to a particular signed-in account safely.
    const legacyRoomId = localStorage.getItem('familyRadar_activeRoom');
    if (legacyRoomId && String(state.globalUserContext.uid || '') === legacyRoomId) {
        persistCloudRoom(legacyRoomId);
        return legacyRoomId;
    }
    return null;
}

function clearPersistedCloudRoom() {
    localStorage.removeItem(activeCloudRoomStorageKey(getCurrentEmail()));
}

function getCloudCacheKey(roomId, accountEmail = getCurrentEmail()) {
    return cloudRoomCacheStorageKey(roomId, accountEmail);
}

function readCloudCache(roomId) {
    try {
        const cache = JSON.parse(localStorage.getItem(getCloudCacheKey(roomId))) || null;
        if (!cache || normalizeEmail(cache.authorizedEmail) !== getCurrentEmail()) return null;
        return cache;
    } catch {
        return null;
    }
}

function writeCloudCache(roomId, room, members, admin) {
    try {
        localStorage.setItem(getCloudCacheKey(roomId), JSON.stringify({
            authorizedEmail: getCurrentEmail(),
            roomName: room.adminName || 'Family',
            admin,
            items: Array.isArray(room.items) ? room.items : [],
            members,
            revision: Number(room.revision) || 0,
            historyClearedAt: Number(room.historyClearedAt) || 0,
            cachedAt: Date.now()
        }));
    } catch (error) {
        console.warn('Unable to cache cloud room:', error);
    }
}

function updateCloudCacheItems(roomId, items, deleteIds, accountEmail) {
    try {
        const key = getCloudCacheKey(roomId, accountEmail);
        const cache = JSON.parse(localStorage.getItem(key));
        if (!cache || normalizeEmail(cache.authorizedEmail) !== normalizeEmail(accountEmail)) return;
        cache.items = mergeCloudItems(cache.items || [], items || [], deleteIds || []);
        cache.cachedAt = Date.now();
        localStorage.setItem(key, JSON.stringify(cache));
    } catch (error) {
        console.warn('Unable to refresh the offline cloud cart cache:', error);
    }
}

function getPendingCartKey(roomId, accountEmail = getCurrentEmail()) {
    return pendingCloudCartStorageKey(roomId, accountEmail);
}

function readPendingCloudCart(roomId, accountEmail = getCurrentEmail()) {
    try {
        const normalizedAccount = normalizeEmail(accountEmail);
        const pending = JSON.parse(localStorage.getItem(getPendingCartKey(roomId, normalizedAccount)));
        if (!pending || normalizeEmail(pending.accountEmail) !== normalizedAccount) return null;
        return {
            ...pending,
            items: Array.isArray(pending.items) ? pending.items : [],
            deleteIds: Array.isArray(pending.deleteIds) ? pending.deleteIds.map(String) : []
        };
    } catch {
        return null;
    }
}

function queuePendingCloudCart(roomId, items, deleteIds = []) {
    const previous = readPendingCloudCart(roomId);
    const token = `${Date.now()}-${++pendingCartSequence}`;
    // Fold repeated offline saves into one newest-wins snapshot while retaining
    // deletion tombstones until Firestore acknowledges them.
    const pending = {
        token,
        accountEmail: getCurrentEmail(),
        roomId,
        items: mergeCloudItems(previous?.items || [], Array.isArray(items) ? items : [], [
            ...(previous?.deleteIds || []),
            ...deleteIds.map(String)
        ]),
        deleteIds: [...new Set([...(previous?.deleteIds || []), ...deleteIds.map(String)])].slice(-500),
        queuedAt: Date.now()
    };
    try {
        localStorage.setItem(getPendingCartKey(roomId), JSON.stringify(pending));
    } catch (error) {
        console.warn('Unable to persist the pending cloud cart:', error);
    }
    return pending;
}

function clearPendingCloudCart(roomId, token, accountEmail = getCurrentEmail()) {
    try {
        const pending = readPendingCloudCart(roomId, accountEmail);
        // Remove only the generation that was flushed; a newer save may have
        // replaced the outbox while the transaction was in flight.
        if (!pending || pending.token === token) localStorage.removeItem(getPendingCartKey(roomId, accountEmail));
    } catch {}
}

async function flushPendingCloudCart(roomId) {
    if (!roomId || state.syncMode !== 'CLOUD' || state.currentCloudRoomId !== roomId) return false;
    const accountEmail = getCurrentEmail();
    const adminPhoto = state.isAdmin ? (state.globalUserContext.photo || null) : null;
    const flushKey = `${roomId}:${accountEmail}`;
    // Serialize writes per account-room pair so revisions and tombstones are
    // merged in transaction order.
    if (pendingCartFlushes.has(flushKey)) return pendingCartFlushes.get(flushKey);

    let continueAfterFlush = false;
    const flush = (async () => {
        const pending = readPendingCloudCart(roomId, accountEmail);
        if (!pending) return true;
        const roomRef = getRoomRef(roomId);
        await runTransaction(db, async transaction => {
            const roomSnapshot = await transaction.get(roomRef);
            if (!roomSnapshot.exists()) throw new Error('room-not-found');
            const room = roomSnapshot.data();
            if (!isRoomAdmin(room, accountEmail) && !roomContainsEmail(room, accountEmail)) {
                throw new Error('room-access-denied');
            }
            const deletedItemIds = [...new Set([
                ...(Array.isArray(room.deletedItemIds) ? room.deletedItemIds : []),
                ...pending.deleteIds
            ])].slice(-500);
            const update = {
                items: mergeCloudItems(room.items || [], pending.items, deletedItemIds),
                deletedItemIds,
                updatedAt: Date.now(),
                revision: (Number(room.revision) || 0) + 1
            };
            if (adminPhoto && isRoomAdmin(room, accountEmail)) update.adminPhoto = adminPhoto;
            transaction.update(roomRef, update);
        });
        updateCloudCacheItems(roomId, pending.items, pending.deleteIds, accountEmail);
        clearPendingCloudCart(roomId, pending.token, accountEmail);
        continueAfterFlush = Boolean(readPendingCloudCart(roomId, accountEmail));
        return true;
    })().catch(error => {
        console.warn('Pending cloud cart will retry:', error);
        return false;
    }).finally(() => {
        pendingCartFlushes.delete(flushKey);
        if (continueAfterFlush && state.currentCloudRoomId === roomId) {
            queueMicrotask(() => void flushPendingCloudCart(roomId));
        }
    });
    pendingCartFlushes.set(flushKey, flush);
    return flush;
}

if (typeof window !== 'undefined') {
    window.addEventListener('online', () => {
        if (state.syncMode === 'CLOUD' && state.currentCloudRoomId) {
            void flushPendingCloudCart(state.currentCloudRoomId);
            if (Object.values(cloudSubcollectionHealth).some(healthy => !healthy)) {
                scheduleCloudSubcollectionRetry(state.currentCloudRoomId, { immediate: true });
            }
        }
    });
    document.addEventListener('visibilitychange', () => {
        if (
            document.visibilityState === 'visible'
            && state.syncMode === 'CLOUD'
            && state.currentCloudRoomId
            && Object.values(cloudSubcollectionHealth).some(healthy => !healthy)
        ) {
            scheduleCloudSubcollectionRetry(state.currentCloudRoomId, { immediate: true });
        }
    });
}

function emitCloudSyncHealth(roomId) {
    if (typeof window === 'undefined' || state.currentCloudRoomId !== roomId) return;
    window.dispatchEvent(new CustomEvent('room-sync-health-changed', {
        detail: {
            roomId,
            ...cloudSubcollectionHealth,
            healthy: Object.values(cloudSubcollectionHealth).every(Boolean)
        }
    }));
}

export function getCloudRoomSyncHealth() {
    return {
        roomId: state.currentCloudRoomId,
        ...cloudSubcollectionHealth,
        healthy: state.syncMode === 'CLOUD'
            && Boolean(state.currentCloudRoomId)
            && Object.values(cloudSubcollectionHealth).every(Boolean)
    };
}

function setCloudSubcollectionHealth(channel, healthy, roomId, error = null) {
    if (state.currentCloudRoomId !== roomId || !(channel in cloudSubcollectionHealth)) return;
    cloudSubcollectionHealth[channel] = Boolean(healthy);
    emitCloudSyncHealth(roomId);
    if (healthy && Object.values(cloudSubcollectionHealth).every(Boolean)) {
        if (cloudSubcollectionRetryTimer) clearTimeout(cloudSubcollectionRetryTimer);
        cloudSubcollectionRetryTimer = null;
        cloudSubcollectionRetryAttempt = 0;
        cloudSyncWarningAt = 0;
        return;
    }
    if (!healthy) {
        const now = Date.now();
        if (now - cloudSyncWarningAt > 60_000) {
            cloudSyncWarningAt = now;
            showToast('Live room sync is reconnecting', {
                detail: channel === 'memberStates'
                    ? 'Shopping status could not reach the room. Geo Go will keep retrying.'
                    : 'Shared purchases and Analytics will retry automatically.'
            });
        }
        console.warn(`Cloud ${channel} listener paused:`, error);
        scheduleCloudSubcollectionRetry(roomId);
    }
}

function scheduleCloudSubcollectionRetry(roomId, { immediate = false } = {}) {
    if (!roomId || state.currentCloudRoomId !== roomId) return;
    if (cloudSubcollectionRetryTimer) {
        if (!immediate) return;
        clearTimeout(cloudSubcollectionRetryTimer);
        cloudSubcollectionRetryTimer = null;
    }
    // Recreate the secondary listeners with bounded backoff; the primary room
    // listener keeps the cart usable meanwhile.
    const delay = immediate
        ? 0
        : Math.min(30_000, 2_000 * (2 ** Math.min(cloudSubcollectionRetryAttempt, 4)));
    if (!immediate) cloudSubcollectionRetryAttempt += 1;
    cloudSubcollectionRetryTimer = setTimeout(() => {
        cloudSubcollectionRetryTimer = null;
        if (state.currentCloudRoomId !== roomId || state.syncMode !== 'CLOUD') return;
        listenToCloudHistory(roomId);
        listenToCloudMemberStates(roomId);
    }, delay);
}

function stopCloudListener() {
    unsubscribeCloudRoom?.();
    unsubscribeCloudRoom = null;
    unsubscribeCloudAnalytics?.();
    unsubscribeCloudActivity?.();
    unsubscribeCloudMemberStates?.();
    unsubscribeCloudAnalytics = null;
    unsubscribeCloudActivity = null;
    unsubscribeCloudMemberStates = null;
    if (cloudSubcollectionRetryTimer) clearTimeout(cloudSubcollectionRetryTimer);
    cloudSubcollectionRetryTimer = null;
    cloudSubcollectionRetryAttempt = 0;
    cloudSyncWarningAt = 0;
    Object.keys(cloudSubcollectionHealth).forEach(channel => {
        cloudSubcollectionHealth[channel] = false;
    });
    cloudRosterContext = null;
    cloudMemberStateRecords = [];
}

function listenToCloudHistory(roomId) {
    unsubscribeCloudAnalytics?.();
    unsubscribeCloudActivity?.();
    const listenerEmail = getCurrentEmail();
    unsubscribeCloudAnalytics = onSnapshot(getAnalyticsCollection(roomId), snapshot => {
        if (state.currentCloudRoomId !== roomId || getCurrentEmail() !== listenerEmail) return;
        setAnalyticsRecords(snapshot.docs.map(entry => ({ id: entry.id, ...entry.data() })));
        setCloudSubcollectionHealth('analytics', true, roomId);
    }, error => setCloudSubcollectionHealth('analytics', false, roomId, error));
    unsubscribeCloudActivity = onSnapshot(getActivityCollection(roomId), snapshot => {
        if (state.currentCloudRoomId !== roomId || getCurrentEmail() !== listenerEmail) return;
        setActivityRecords(snapshot.docs.map(entry => ({ id: entry.id, ...entry.data() })));
        setCloudSubcollectionHealth('activity', true, roomId);
    }, error => setCloudSubcollectionHealth('activity', false, roomId, error));
}

function roomContainsEmail(room, email) {
    return Array.isArray(room.allowedEmails)
        && room.allowedEmails.some(candidate => normalizeEmail(candidate) === email);
}

function isRoomAdmin(room, email = getCurrentEmail()) {
    return Boolean(email && normalizeEmail(room?.adminEmail) === email);
}

function hostMemberFromRoom(room) {
    return normalizeMember({
        id: normalizeEmail(room.adminEmail) || room.adminEmail,
        email: room.adminEmail,
        name: room.adminName || 'Room host',
        photo: room.adminPhoto || null,
        role: 'Host',
        status: 'active',
        source: 'cloud'
    });
}

function currentUserMember(role = 'Member') {
    return normalizeMember({
        id: state.globalUserContext.uid || getCurrentEmail(),
        email: getCurrentEmail(),
        name: state.globalUserContext.name,
        photo: state.globalUserContext.photo || null,
        role,
        status: 'active',
        source: 'cloud'
    });
}

function memberStatePayload(role = 'Member', profile = {}) {
    const now = Date.now();
    return {
        id: profile.uid || state.globalUserContext.uid || getCurrentEmail(),
        email: normalizeEmail(profile.email || getCurrentEmail()),
        name: profile.name || state.globalUserContext.name || 'Family Member',
        photo: profile.photo ?? state.globalUserContext.photo ?? null,
        role,
        status: 'active',
        source: 'cloud',
        joinedAt: Number(profile.joinedAt) || now,
        lastSeen: now
    };
}

async function saveCloudMemberProfile(roomId, role = 'Member', profile = {}) {
    const email = normalizeEmail(profile.email || getCurrentEmail());
    const userId = profile.uid || state.globalUserContext.uid;
    if (!roomId || !email || !userId) throw new Error('member-profile-unavailable');
    const payload = memberStatePayload(role, { ...profile, email, uid: userId });
    let savedPayload = payload;
    await runTransaction(db, async transaction => {
        const roomSnapshot = await transaction.get(getRoomRef(roomId));
        if (!roomSnapshot.exists()) throw new Error('room-not-found');
        const room = roomSnapshot.data();
        if (!isRoomAdmin(room, email) && !roomContainsEmail(room, email)) throw new Error('room-access-denied');
        const memberStateRef = getMemberStateRef(roomId, userId);
        const memberSnapshot = await transaction.get(memberStateRef);
        savedPayload = {
            ...payload,
            joinedAt: Number(memberSnapshot.data()?.joinedAt) || payload.joinedAt
        };
        transaction.set(memberStateRef, savedPayload, { merge: true });
    });
    return normalizeMember(savedPayload);
}

function withoutLegacyShoppingState(member = {}) {
    const {
        shoppingDevices,
        shoppingActive,
        shoppingStartedAt,
        shoppingUpdatedAt,
        activeShoppingDevices,
        ...profile
    } = member;
    return profile;
}

function publishCloudRoster(roomId) {
    const context = cloudRosterContext;
    if (!context || context.roomId !== roomId || state.currentCloudRoomId !== roomId) return;
    const { room, admin } = context;
    const allowedEmails = new Set((room.allowedEmails || []).map(normalizeEmail));
    const memberStates = cloudMemberStateRecords.filter(member => (
        isRoomAdmin(room, normalizeEmail(member.email || member.contact))
        || allowedEmails.has(normalizeEmail(member.email || member.contact))
    ));
    const members = mergeMembers(
        hostMemberFromRoom(room),
        (room.allowedMembers || []).map(withoutLegacyShoppingState),
        memberStates
    );
    const currentMember = members.find(member => (
        normalizeEmail(member.email || member.contact) === getCurrentEmail()
    ));
    if (currentMember) {
        const deviceId = getCurrentDeviceContext().deviceId;
        const devicePresence = Array.isArray(currentMember.shoppingDevices)
            ? currentMember.shoppingDevices.find(device => String(device?.id || '') === deviceId)
            : null;
        const remoteUpdatedAt = Number(devicePresence?.updatedAt || 0);
        const locallyEndedAt = getLocalPresenceEndedAt(getCurrentEmail());
        const remotePresenceAge = Date.now() - remoteUpdatedAt;
        const remotePresenceIsFresh = remoteUpdatedAt > 0
            && remotePresenceAge >= -60_000
            && remotePresenceAge <= SHOPPING_PRESENCE_TTL_MS;
        if (devicePresence && remoteUpdatedAt > Math.max(Number(state.shoppingUpdatedAt || 0), locallyEndedAt)) {
            const remoteActive = Boolean(devicePresence.active) && remotePresenceIsFresh;
            if (!remoteActive || state.shoppingActive) {
                setShoppingPresence(remoteActive, {
                    startedAt: devicePresence.startedAt,
                    at: remoteUpdatedAt
                });
            }
        }
    }
    notifyMembershipChanges(roomId, members);
    setCloudMembers(members);
    writeCloudCache(roomId, room, members, admin);
}

function listenToCloudMemberStates(roomId) {
    unsubscribeCloudMemberStates?.();
    const listenerEmail = getCurrentEmail();
    unsubscribeCloudMemberStates = onSnapshot(getMemberStatesCollection(roomId), snapshot => {
        if (state.currentCloudRoomId !== roomId || getCurrentEmail() !== listenerEmail) return;
        cloudMemberStateRecords = snapshot.docs.map(entry => normalizeMember({
            id: entry.id,
            ...entry.data(),
            source: 'cloud'
        }));
        publishCloudRoster(roomId);
        setCloudSubcollectionHealth('memberStates', true, roomId);
    }, error => {
        if (getCurrentEmail() === listenerEmail) {
            setCloudSubcollectionHealth('memberStates', false, roomId, error);
        }
    });
}

function notifyMembershipChanges(roomId, members) {
    const next = new Map(members.map(member => [getMemberKey(member), member]));
    const previous = roomMemberSnapshots.get(roomId);
    roomMemberSnapshots.set(roomId, next);
    if (!previous) return;

    next.forEach((member, key) => {
        const oldMember = previous.get(key);
        if (!oldMember && normalizeEmail(member.email) !== getCurrentEmail()) {
            showToast(`${member.name} was added to the room`, {
                detail: member.status === 'pending'
                    ? 'They can join with this Google account; the shared cart remains available to everyone.'
                    : 'They can now update the shared cart from their device.',
                tone: 'success'
            });
        } else if (oldMember?.status === 'pending' && member.status === 'active') {
            showToast(`${member.name} joined the room`, {
                detail: 'Their changes will now synchronize with everyone in real time.',
                tone: 'success'
            });
        }
    });

    if (state.isAdmin) {
        previous.forEach((member, key) => {
            if (!next.has(key) && suppressedMembershipNotices.has(key)) {
                suppressedMembershipNotices.delete(key);
            } else if (!next.has(key) && normalizeEmail(member.email) !== getCurrentEmail()) {
                showToast(`${member.name} left the room`, {
                    detail: 'They no longer have access to this shared list.'
                });
            }
        });
    }
}

function resetCloudState({ keepPersistedRoom = false, keepList = true } = {}) {
    stopCloudListener();
    if (!keepPersistedRoom) clearPersistedCloudRoom();
    roomMemberSnapshots.clear();
    setCloudMembers([]);
    if (!keepList) setGroceryItems([]);
    const localFallback = state.localSharingActive;
    setSyncMode(
        localFallback ? 'LOCAL' : 'NONE',
        state.globalUserContext.name,
        localFallback && state.localRole === 'host'
    );
    if (keepList) saveToLocalStorage();

    if (!keepPersistedRoom && state.globalUserContext.uid) {
        // Automatically put logged-in users back into their personal cloud room
        setTimeout(() => ensurePersonalCloudRoom(), 500);
    }
}

export function disconnectCloudRoom({ preserveSession = true, keepList = true } = {}) {
    joiningRoomId = null;
    joiningRoomAccount = null;
    joiningRoomToken = null;
    if (state.syncMode !== 'CLOUD' && !unsubscribeCloudRoom) return;
    resetCloudState({ keepPersistedRoom: preserveSession, keepList });
}

export async function restoreCloudRoomSession() {
    const roomId = readPersistedCloudRoom();
    if (!roomId || !getCurrentEmail() || joiningRoomId || state.currentCloudRoomId === roomId) return false;
    const cached = readCloudCache(roomId);
    if (cached) {
        setSyncMode('CLOUD', state.globalUserContext.name, Boolean(cached.admin), roomId, cached.roomName || 'Family');
        const pendingCart = readPendingCloudCart(roomId);
        setGroceryItems(mergeCloudItems(
            Array.isArray(cached.items) ? cached.items : [],
            pendingCart?.items || [],
            pendingCart?.deleteIds || []
        ));
        setCloudMembers(Array.isArray(cached.members) ? cached.members : []);
        setHistoryClearedAt(Number(cached.historyClearedAt) || 0);
    }
    return joinCloudRoom(roomId, null, { restoring: true });
}

export function watchForCloudInvites(userEmail) {
    const email = normalizeEmail(userEmail);
    unsubscribeInvites?.();
    unsubscribeInvites = null;
    if (!email) {
        window._pendingCloudInvites = [];
        renderCloudInvites([]);
        return;
    }

    const roomsCol = collection(db, 'artifacts', state.appId, 'public', 'data', 'radar_rooms');
    const invitedRoomsQuery = query(roomsCol, where('allowedEmails', 'array-contains', email));

    unsubscribeInvites = onSnapshot(invitedRoomsQuery, snapshot => {
        const activeRoomId = localStorage.getItem(activeCloudRoomStorageKey(email));
        const promptedRoomsKey = promptedCloudRoomsStorageKey(email);
        const invites = [];
        let savedRoom = null;

        snapshot.forEach(roomSnapshot => {
            const room = roomSnapshot.data();
            if (roomSnapshot.id === activeRoomId) {
                savedRoom = { id: roomSnapshot.id, adminName: room.adminName };
                return;
            }
            if (state.currentCloudRoomId === roomSnapshot.id || isRoomAdmin(room, email)) return;

            const member = (room.allowedMembers || []).find(candidate => (
                normalizeEmail(candidate.email || candidate.contact) === email
            ));
            invites.push({
                id: roomSnapshot.id,
                adminName: room.adminName || 'A family member',
                status: member?.status || 'pending'
            });
        });

        if (savedRoom && state.syncMode === 'NONE' && !joiningRoomId) {
            joinCloudRoom(savedRoom.id, savedRoom.adminName, { restoring: true });
        }

        invites.forEach(invite => {
            let prompted = [];
            try { prompted = JSON.parse(localStorage.getItem(promptedRoomsKey)) || []; } catch {}
            if (prompted.includes(invite.id)) return;
            prompted.push(invite.id);
            localStorage.setItem(promptedRoomsKey, JSON.stringify(prompted));
            showConfirmModal(
                'Room invitation',
                `${invite.adminName} added you to a Geo Go room. Join to synchronize the shopping list on this device?`,
                () => joinCloudRoom(invite.id, invite.adminName),
                () => showToast(`Invitation from ${invite.adminName} kept for later.`, {
                    detail: 'You can still join it from the Sharing page.'
                })
            );
        });

        window._pendingCloudInvites = invites;
        renderCloudInvites(invites);
    }, error => console.error('Invite fetch error:', error));
}

export async function upgradeToCloud({ silent = false } = {}) {
    if (!state.globalUserContext.uid || !getCurrentEmail()) {
        if (!silent) showToast('Sign in with Google before starting a cloud room.');
        return false;
    }

    const cloudRoomId = state.globalUserContext.uid;
    const lifetimeAnalyticsSnapshot = [...(state.analyticsRecords || [])];
    const activitySnapshot = [...(state.activityRecords || [])];
    const connectedLocalMembers = getConnectedLocalMembers();
    const promotableLocalMembers = connectedLocalMembers
        .filter(member => normalizeEmail(member.email) && normalizeEmail(member.email) !== getCurrentEmail())
        .map(member => normalizeMember(member, {
            role: 'Member',
            status: 'pending',
            source: 'local'
        }));

    try {
        const roomRef = getRoomRef(cloudRoomId);
        await runTransaction(db, async transaction => {
            const roomSnapshot = await transaction.get(roomRef);
            const existing = roomSnapshot.exists() ? roomSnapshot.data() : {};
            const host = currentUserMember('Host');
            const promotedMembers = promotableLocalMembers.map(member => ({
                ...member,
                status: existing.allowedMembers?.some(candidate => (
                    normalizeEmail(candidate.email || candidate.contact) === normalizeEmail(member.email)
                    && candidate.status === 'active'
                )) ? 'active' : 'pending',
                source: 'cloud'
            }));
            const allowedMembers = mergeMembers(existing.allowedMembers || [], host, promotedMembers)
                .map(withoutLegacyShoppingState);
            const allowedEmails = [...new Set([
                ...(existing.allowedEmails || []).map(normalizeEmail),
                getCurrentEmail(),
                ...promotedMembers.map(member => normalizeEmail(member.email))
            ].filter(Boolean))];

            transaction.set(roomRef, {
                adminName: state.globalUserContext.name,
                adminEmail: getCurrentEmail(),
                adminPhoto: state.globalUserContext.photo || null,
                allowedMembers,
                allowedEmails,
                items: mergeCloudItems(existing.items || [], state.groceryItems, existing.deletedItemIds || []),
                deletedItemIds: Array.isArray(existing.deletedItemIds) ? existing.deletedItemIds : [],
                createdAt: existing.createdAt || Date.now(),
                updatedAt: Date.now(),
                revision: (Number(existing.revision) || 0) + 1,
                schemaVersion: 3
            }, { merge: true });
        });

        await saveCloudMemberProfile(cloudRoomId, 'Host', {
            uid: state.globalUserContext.uid,
            email: getCurrentEmail(),
            name: state.globalUserContext.name,
            photo: state.globalUserContext.photo || null
        });

        if (state.localSharingActive && state.localRole === 'host') {
            announceLocalCloudUpgrade(cloudRoomId, state.globalUserContext.name);
        }

        persistCloudRoom(cloudRoomId);
        setSyncMode('CLOUD', state.globalUserContext.name, true, cloudRoomId, state.globalUserContext.name);
        await migrateLifetimeHistoryToCloud(cloudRoomId, lifetimeAnalyticsSnapshot, activitySnapshot);
        listenToCloudRoom(cloudRoomId);
        if (!silent) {
            showToast('Family cloud room is ready', {
                detail: promotableLocalMembers.length
                    ? `${promotableLocalMembers.length} signed-in nearby member${promotableLocalMembers.length === 1 ? '' : 's'} can join the cloud room. The nearby relay stays active.`
                    : 'Any active room member can invite a Google account or host a nearby relay.',
                tone: 'success'
            });
        }
        return true;
    } catch (error) {
        console.error(error);
        if (!silent) {
            showToast('Could not start the cloud room.', {
                detail: 'Check your internet connection and try again.'
            });
        }
        return false;
    }
}

export async function joinCloudRoom(roomId, adminName, { restoring = false } = {}) {
    const joiningEmail = getCurrentEmail();
    if (!roomId || !joiningEmail || (joiningRoomId && joiningRoomAccount === joiningEmail)) return false;
    const joiningProfile = {
        uid: state.globalUserContext.uid,
        name: state.globalUserContext.name,
        photo: state.globalUserContext.photo || null
    };
    if (!joiningProfile.uid) return false;
    const joinToken = {};
    // The opaque token prevents an earlier join from committing UI state after
    // an account change or a newer join attempt.
    joiningRoomId = roomId;
    joiningRoomAccount = joiningEmail;
    joiningRoomToken = joinToken;

    try {
        const roomRef = getRoomRef(roomId);
        const result = await runTransaction(db, async transaction => {
            const roomSnapshot = await transaction.get(roomRef);
            if (!roomSnapshot.exists()) throw new Error('room-not-found');
            const room = roomSnapshot.data();
            const admin = isRoomAdmin(room, joiningEmail);
            if (!admin && !roomContainsEmail(room, joiningEmail)) throw new Error('room-access-denied');

            const me = normalizeMember({
                id: joiningProfile.uid || joiningEmail,
                email: joiningEmail,
                name: joiningProfile.name,
                photo: joiningProfile.photo,
                role: admin ? 'Host' : 'Member',
                status: 'active',
                source: 'cloud'
            });
            const memberStateRef = getMemberStateRef(roomId, joiningProfile.uid);
            const memberSnapshot = await transaction.get(memberStateRef);
            const activeMember = {
                ...memberStatePayload(admin ? 'Host' : 'Member', {
                    uid: joiningProfile.uid,
                    email: joiningEmail,
                    name: joiningProfile.name,
                    photo: joiningProfile.photo
                }),
                joinedAt: Number(memberSnapshot.data()?.joinedAt) || Date.now()
            };
            if (admin) {
                transaction.update(roomRef, {
                    adminName: joiningProfile.name,
                    adminPhoto: joiningProfile.photo,
                    allowedMembers: (room.allowedMembers || []).map(withoutLegacyShoppingState),
                    schemaVersion: 3
                });
            }
            transaction.set(memberStateRef, activeMember, { merge: true });
            return { room, admin, me, activeMember: normalizeMember(activeMember) };
        });
        if (joiningRoomToken !== joinToken || getCurrentEmail() !== joiningEmail) return false;
        const activeMember = result.activeMember;

        const roomName = result.room.adminName || adminName || 'Family';
        persistCloudRoom(roomId);
        setSyncMode('CLOUD', state.globalUserContext.name, result.admin, roomId, roomName);
        const joinedRoom = {
            ...result.room,
            allowedMembers: result.room.allowedMembers || [],
            adminName: result.admin ? state.globalUserContext.name : result.room.adminName,
            adminPhoto: result.admin ? (state.globalUserContext.photo || null) : result.room.adminPhoto
        };
        const pendingCart = readPendingCloudCart(roomId);
        // Overlay unsent local work before rendering the first cloud snapshot so
        // an offline edit never flashes away during reconnection.
        const roomItems = mergeCloudItems(
            Array.isArray(joinedRoom.items) ? joinedRoom.items : [],
            pendingCart?.items || [],
            pendingCart?.deleteIds || []
        );
        setHistoryClearedAt(Number(joinedRoom.historyClearedAt) || 0);
        setGroceryItems(roomItems);
        const recoveredPurchases = purchaseRecordsFromCompletedItems(roomItems, {
            after: Number(joinedRoom.historyClearedAt) || 0
        });
        if (recoveredPurchases.length) setAnalyticsRecords(recoveredPurchases);
        const members = mergeMembers(hostMemberFromRoom(joinedRoom), result.room.allowedMembers || [], activeMember);
        setCloudMembers(members);
        writeCloudCache(roomId, { ...joinedRoom, items: roomItems }, members, result.admin);
        listenToCloudRoom(roomId);
        const [analytics, activity] = await Promise.all([
            fetchAnalyticsData(roomId),
            fetchActivityData(roomId)
        ]);
        if (state.currentCloudRoomId === roomId) {
            if (Array.isArray(analytics)) setAnalyticsRecords([...recoveredPurchases, ...analytics]);
            if (Array.isArray(activity)) setActivityRecords(activity);
        }
        hideLobby();
        if (!restoring) {
            showToast(`Joined ${roomName}'s room`, {
                detail: 'This room will stay connected on this device until you choose Leave room.',
                tone: 'success'
            });
        }
        return true;
    } catch (error) {
        if (joiningRoomToken !== joinToken || getCurrentEmail() !== joiningEmail) return false;
        console.error('Unable to join room:', error);
        if (error?.message === 'room-not-found' || error?.message === 'room-access-denied') {
            clearPersistedCloudRoom();
            resetCloudState({ keepList: true });
        } else if (restoring && readCloudCache(roomId)) {
            listenToCloudRoom(roomId);
            showToast('Using the saved room offline', {
                detail: 'Your room and cart are still available. Cloud updates will resume automatically when the connection returns.'
            });
            return true;
        }
        if (!restoring) {
            showToast('Could not join that room.', {
                detail: error?.message === 'room-access-denied'
                    ? 'Ask the host to invite the Google email you signed in with.'
                    : 'The room may have closed or your connection may be offline.'
            });
        }
        return false;
    } finally {
        if (joiningRoomToken === joinToken) {
            joiningRoomId = null;
            joiningRoomAccount = null;
            joiningRoomToken = null;
        }
    }
}

function listenToCloudRoom(roomId) {
    stopCloudListener();
    const roomRef = getRoomRef(roomId);
    const listenerEmail = getCurrentEmail();
    listenToCloudHistory(roomId);
    listenToCloudMemberStates(roomId);

    unsubscribeCloudRoom = onSnapshot(roomRef, roomSnapshot => {
        if (getCurrentEmail() !== listenerEmail) return;
        if (!roomSnapshot.exists()) {
            resetCloudState({ keepList: true });
            showToast('This cloud room was closed', {
                detail: 'The latest shopping list remains saved on this device.'
            });
            return;
        }

        const room = roomSnapshot.data();
        const admin = isRoomAdmin(room);
        if (!admin && !roomContainsEmail(room, getCurrentEmail())) {
            resetCloudState({ keepList: true });
            showToast('You were removed from the room', {
                detail: 'The latest shopping list remains saved on this device.'
            });
            return;
        }

        if (state.currentCloudRoomId !== roomId || state.isAdmin !== admin) {
            setSyncMode('CLOUD', state.globalUserContext.name, admin, roomId, room.adminName || 'Family');
        }
        setHistoryClearedAt(Number(room.historyClearedAt) || 0);
        const pendingCart = readPendingCloudCart(roomId);
        const roomItems = mergeCloudItems(
            Array.isArray(room.items) ? room.items : [],
            pendingCart?.items || [],
            pendingCart?.deleteIds || []
        );
        setGroceryItems(roomItems);
        const recoveredPurchases = purchaseRecordsFromCompletedItems(roomItems, {
            after: Number(room.historyClearedAt) || 0
        });
        if (recoveredPurchases.length) setAnalyticsRecords(recoveredPurchases);
        void reconcileCompletedItemPurchases(roomId, room, recoveredPurchases);
        cloudRosterContext = {
            roomId,
            room: { ...room, items: roomItems },
            admin
        };
        publishCloudRoster(roomId);
        if (pendingCart) void flushPendingCloudCart(roomId);
    }, error => {
        if (getCurrentEmail() !== listenerEmail) return;
        console.error('Cloud room listener error:', error);
        showToast('Cloud synchronization paused', {
            detail: 'Geo Go will resume when the connection is available.'
        });
    });
}

export async function sendCloudInvite(contactInput, requestedName = '') {
    if (state.syncMode !== 'CLOUD' || !state.currentCloudRoomId) {
        const success = await upgradeToCloud();
        if (!success) return false;
    }
    const email = normalizeEmail(contactInput);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        showToast('Enter a valid Google account email.');
        return false;
    }
    if (email === getCurrentEmail()) {
        showToast('You are already in this room.');
        return false;
    }
    const displayName = String(requestedName || email.split('@')[0]).trim();

    try {
        const roomRef = getRoomRef(state.currentCloudRoomId);
        let alreadyActive = false;
        let alreadyAllowed = false;
        let newlyAdded = false;
        await runTransaction(db, async transaction => {
            const roomSnapshot = await transaction.get(roomRef);
            if (!roomSnapshot.exists()) throw new Error('room-not-found');
            const room = roomSnapshot.data();
            const existingMember = (room.allowedMembers || []).find(member => (
                normalizeEmail(member.email || member.contact) === email
            ));
            alreadyAllowed = roomContainsEmail(room, email);
            newlyAdded = !alreadyAllowed;
            alreadyActive = existingMember?.status === 'active';
            if (alreadyAllowed) return;
            const invitedMember = normalizeMember({
                ...existingMember,
                id: existingMember?.id || email,
                email,
                name: alreadyActive
                    ? (existingMember?.name || displayName)
                    : (requestedName || existingMember?.name || displayName),
                role: 'Member',
                status: alreadyActive ? 'active' : 'pending',
                source: 'cloud',
                invitedBy: getCurrentEmail(),
                invitedAt: existingMember?.invitedAt || Date.now()
            });
            transaction.update(roomRef, {
                allowedMembers: [...(room.allowedMembers || []), invitedMember],
                allowedEmails: [...new Set([...(room.allowedEmails || []).map(normalizeEmail), email])]
            });
        });

        closeInviteModal();
        showToast(`${displayName} ${alreadyAllowed ? 'already has room access' : 'was added to the room'}`, {
            detail: alreadyActive
                ? 'Their account is active and receiving cloud updates.'
                : (alreadyAllowed
                    ? `Access is already saved for ${email}; they can join by signing in.`
                    : `Invite saved for ${email}. They become Active after signing in; every room member can keep using the cart meanwhile.`),
            tone: 'success'
        });
        return { success: true, created: newlyAdded, alreadyActive };
    } catch (error) {
        console.error(error);
        showToast('Could not add that member.', {
            detail: 'Check your connection and try again.'
        });
        return false;
    }
}

export async function leaveCloudRoom() {
    if (state.syncMode !== 'CLOUD' || !state.currentCloudRoomId || state.isAdmin) return false;
    if (state.shoppingActive && typeof window.setShoppingPresence === 'function') {
        await window.setShoppingPresence(false, { silent: true });
    }
    const roomId = state.currentCloudRoomId;
    const email = getCurrentEmail();
    const userId = state.globalUserContext.uid;
    stopCloudListener();
    try {
        const roomRef = getRoomRef(roomId);
        await runTransaction(db, async transaction => {
            const roomSnapshot = await transaction.get(roomRef);
            if (!roomSnapshot.exists()) return;
            const room = roomSnapshot.data();
            transaction.update(roomRef, {
                allowedMembers: (room.allowedMembers || []).filter(member => (
                    normalizeEmail(member.email || member.contact) !== email
                )),
                allowedEmails: (room.allowedEmails || []).filter(candidate => normalizeEmail(candidate) !== email)
            });
            if (userId) transaction.delete(getMemberStateRef(roomId, userId));
        });
        resetCloudState({ keepList: true });
        showToast('You left the room', {
            detail: 'The latest list is saved on this device. You will need a new invite to rejoin.',
            tone: 'success'
        });
        return true;
    } catch (error) {
        console.error('Error leaving room:', error);
        listenToCloudRoom(roomId);
        showToast('Could not leave the room.', {
            detail: 'Your room connection is unchanged. Check the internet and try again.'
        });
        return false;
    }
}

export async function closeCloudRoom() {
    if (state.syncMode !== 'CLOUD' || !state.currentCloudRoomId || !state.isAdmin) return false;
    if (state.shoppingActive && typeof window.setShoppingPresence === 'function') {
        await window.setShoppingPresence(false, { silent: true });
    }
    const roomId = state.currentCloudRoomId;
    stopCloudListener();
    try {
        await deleteDoc(getRoomRef(roomId));
        resetCloudState({ keepList: true });
        showToast('Cloud room closed', {
            detail: 'All members were disconnected. Your latest list remains on this device.',
            tone: 'success'
        });
        return true;
    } catch (error) {
        console.error('Error closing room:', error);
        listenToCloudRoom(roomId);
        showToast('Could not close the room.', {
            detail: 'No changes were made. Check the internet and try again.'
        });
        return false;
    }
}

export async function removeCloudMember(identifier) {
    if (state.syncMode !== 'CLOUD' || !state.currentCloudRoomId || !state.isAdmin) return false;
    const normalizedIdentifier = String(identifier || '').trim().toLowerCase();
    try {
        const roomId = state.currentCloudRoomId;
        const roomRef = getRoomRef(roomId);
        const memberStateSnapshot = await getDocs(getMemberStatesCollection(roomId));
        const storedMembers = memberStateSnapshot.docs.map(entry => normalizeMember({
            id: entry.id,
            ...entry.data()
        }));
        let removedMember = null;
        await runTransaction(db, async transaction => {
            const roomSnapshot = await transaction.get(roomRef);
            if (!roomSnapshot.exists()) throw new Error('room-not-found');
            const room = roomSnapshot.data();
            removedMember = (room.allowedMembers || []).find(member => (
                normalizeEmail(member.email || member.contact) === normalizeEmail(normalizedIdentifier)
                || String(member.id || '').toLowerCase() === normalizedIdentifier
                || getMemberKey(member).toLowerCase() === normalizedIdentifier
            )) || storedMembers.find(member => (
                normalizeEmail(member.email || member.contact) === normalizeEmail(normalizedIdentifier)
                || String(member.id || '').toLowerCase() === normalizedIdentifier
                || getMemberKey(member).toLowerCase() === normalizedIdentifier
            ));
            if (!removedMember || normalizeEmail(removedMember.email) === getCurrentEmail()) {
                throw new Error('member-not-found');
            }
            const removedEmail = normalizeEmail(removedMember.email || removedMember.contact);
            suppressedMembershipNotices.add(getMemberKey(removedMember));
            transaction.update(roomRef, {
                allowedMembers: (room.allowedMembers || []).filter(member => getMemberKey(member) !== getMemberKey(removedMember)),
                allowedEmails: (room.allowedEmails || []).filter(email => normalizeEmail(email) !== removedEmail)
            });
        });
        const removedEmail = normalizeEmail(removedMember.email || removedMember.contact);
        try {
            await Promise.all(memberStateSnapshot.docs
                .filter(entry => normalizeEmail(entry.data()?.email) === removedEmail)
                .map(entry => deleteDoc(entry.ref)));
        } catch (cleanupError) {
            console.warn('Removed member state will be cleaned up later:', cleanupError);
        }
        showToast(`${removedMember.name} was removed from the room`, {
            detail: 'Their devices will stop receiving cloud list updates.',
            tone: 'success'
        });
        return true;
    } catch (error) {
        console.error('Error removing member:', error);
        if (removedMember) suppressedMembershipNotices.delete(getMemberKey(removedMember));
        showToast('Could not remove that member.');
        return false;
    }
}

/**
 * Safely persists grocery items to Firebase Firestore.
 * Implements an "Offline-First" approach using local queues to ensure perfect data saving.
 * If the network is disconnected, items are safely queued and retried automatically.
 * 
 * @param {Array} items - The full array of items to sync to the cloud.
 * @param {Object} options - Additional options like item IDs to delete from the cloud.
 * @returns {Promise<boolean>} True if immediately synced, False if queued for later.
 */
export async function saveItemsToCloud(items, { deleteIds = [] } = {}) {
    if (state.syncMode !== 'CLOUD' || !state.currentCloudRoomId) return false;
    
    const roomId = state.currentCloudRoomId;
    
    // 1. Queue to persistent LocalStorage outbox (guarantees no data loss)
    queuePendingCloudCart(roomId, items, deleteIds);
    
    // 2. Attempt immediate network flush to Firebase
    const saved = await flushPendingCloudCart(roomId);
    
    if (!saved) {
        // 3. Graceful fallback: Alert user but keep data safe in outbox for automatic retry
        showToast('Saved locally. Will sync to cloud when connection returns.');
        return false;
    }
    
    return true;
}

export async function saveShoppingPresenceToCloud(active, presence = {}, { silent = false } = {}) {
    if (state.syncMode !== 'CLOUD' || !state.currentCloudRoomId) return false;
    const roomId = state.currentCloudRoomId;
    const email = getCurrentEmail();
    const userId = state.globalUserContext.uid;
    if (!email || !userId) return false;
    const memberProfile = {
        uid: userId,
        email,
        name: state.globalUserContext.name,
        photo: state.globalUserContext.photo || null
    };

    try {
        const roomRef = getRoomRef(roomId);
        const memberStateRef = getMemberStateRef(roomId, userId);
        await runTransaction(db, async transaction => {
            const roomSnapshot = await transaction.get(roomRef);
            if (!roomSnapshot.exists()) throw new Error('room-not-found');
            const room = roomSnapshot.data();
            const admin = isRoomAdmin(room, email);
            if (!admin && !roomContainsEmail(room, email)) throw new Error('room-access-denied');
            const memberSnapshot = await transaction.get(memberStateRef);

            const observedAt = Date.now();
            const now = Number(presence.updatedAt) || observedAt;
            const currentDevice = getCurrentDeviceContext();
            const deviceId = String(presence.deviceId || currentDevice.deviceId);
            const deviceLabel = String(presence.deviceLabel || currentDevice.deviceLabel);
            const profile = memberStatePayload(admin ? 'Host' : 'Member', {
                ...memberProfile,
                joinedAt: memberSnapshot.data()?.joinedAt
            });
            const result = applyShoppingDevicePresence(
                memberSnapshot.exists() ? memberSnapshot.data() : profile,
                {
                    deviceId,
                    deviceLabel,
                    active,
                    startedAt: presence.startedAt,
                    updatedAt: now
                }, {
                    now: observedAt,
                    ttlMs: SHOPPING_PRESENCE_TTL_MS,
                    maxDevices: MAX_PRESENCE_DEVICES_PER_MEMBER
                }
            );
            // The server-timestamp lease supplies cross-device freshness while
            // the device array preserves which installations are still active.
            transaction.set(memberStateRef, {
                ...result.member,
                ...profile,
                shoppingLeaseActive: Boolean(result.member.shoppingActive),
                shoppingLeaseStartedAt: result.member.shoppingActive
                    ? (Number(result.member.shoppingStartedAt) || now)
                    : null,
                shoppingLeaseDeviceIds: (result.member.activeShoppingDevices || [])
                    .map(device => String(device?.id || ''))
                    .filter(Boolean),
                shoppingLeaseUpdatedAt: serverTimestamp(),
                lastSeen: Math.min(now, observedAt + 60_000)
            }, { merge: true });
        });
        return true;
    } catch (error) {
        console.error('Could not update shopping presence:', error);
        if (!silent) {
            showToast('Could not share your shopping status.', {
                detail: 'Your local session is still active. Cloud presence will retry shortly.'
            });
        }
        return false;
    }
}

export async function logAnalyticsItem(item) {
    if (state.syncMode !== 'CLOUD' || !state.currentCloudRoomId) return false;
    try {
        const roomId = state.currentCloudRoomId;
        const purchaseId = String(item.purchaseId || item.id || `${item.name}-${item.boughtAt || Date.now()}`);
        const boughtAt = Number(item.boughtAt) || Date.now();
        await createHistoryDocumentIfMissing(doc(getAnalyticsCollection(roomId), safeHistoryDocumentId('purchase', purchaseId)), {
            purchaseId,
            name: item.name,
            categoryId: item.categoryId,
            boughtBy: item.boughtBy || state.globalUserContext.name,
            boughtByEmail: item.boughtByEmail || state.globalUserContext.email || '',
            boughtByPhoto: item.boughtByPhoto || null,
            boughtAt,
            deviceId: item.deviceId || '',
            deviceLabel: item.deviceLabel || '',
            recordedByEmail: getCurrentEmail()
        }, { roomId, recordTime: boughtAt });
        return true;
    } catch (error) {
        console.error('Failed to log analytics:', error);
        return false;
    }
}

export async function fetchAnalyticsData(roomId) {
    if (!roomId) return [];
    try {
        const snapshot = await getDocs(getAnalyticsCollection(roomId));
        return snapshot.docs.map(entry => ({ id: entry.id, ...entry.data() }));
    } catch (error) {
        console.error('Failed to fetch analytics:', error);
        return null;
    }
}

export async function logActivityEntry(entry) {
    if (state.syncMode !== 'CLOUD' || !state.currentCloudRoomId) return false;
    try {
        const roomId = state.currentCloudRoomId;
        const eventId = String(entry.eventId || entry.id || `${entry.type}-${entry.at || Date.now()}`);
        const at = Number(entry.at) || Date.now();
        await createHistoryDocumentIfMissing(doc(getActivityCollection(roomId), safeHistoryDocumentId('event', eventId)), {
            ...entry,
            eventId,
            at,
            recordedByEmail: getCurrentEmail()
        }, { roomId, recordTime: at });
        return true;
    } catch (error) {
        console.error('Failed to save room activity:', error);
        return false;
    }
}

export async function fetchActivityData(roomId) {
    if (!roomId) return [];
    try {
        const snapshot = await getDocs(getActivityCollection(roomId));
        return snapshot.docs.map(entry => ({ id: entry.id, ...entry.data() }));
    } catch (error) {
        console.error('Failed to fetch room activity:', error);
        return null;
    }
}

function storedHistoryTime(value) {
    if (value && typeof value.toMillis === 'function') return Number(value.toMillis()) || 0;
    if (value && typeof value.toDate === 'function') return Number(value.toDate()?.getTime?.()) || 0;
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
    const parsed = Date.parse(String(value || ''));
    return Number.isFinite(parsed) ? parsed : 0;
}

async function deleteCollectionEntries(collectionRef, { timeField, through } = {}) {
    const snapshot = await getDocs(collectionRef);
    const documents = snapshot.docs.filter(entry => {
        if (!timeField || !Number(through)) return true;
        return storedHistoryTime(entry.data()?.[timeField]) <= Number(through);
    });
    for (let index = 0; index < documents.length; index += 450) {
        const batch = writeBatch(db);
        documents.slice(index, index + 450).forEach(entry => batch.delete(entry.ref));
        await batch.commit();
    }
}

export async function clearCloudLifetimeHistory(clearedAt = Date.now()) {
    if (state.syncMode !== 'CLOUD' || !state.currentCloudRoomId || !state.isAdmin) return false;
    try {
        const roomId = state.currentCloudRoomId;
        const roomRef = getRoomRef(roomId);
        const cutoff = Number(clearedAt) || Date.now();
        // The logical cutoff is authoritative; batched deletion below is only
        // storage cleanup and may safely retry later.
        await runTransaction(db, async transaction => {
            const roomSnapshot = await transaction.get(roomRef);
            if (!roomSnapshot.exists() || !isRoomAdmin(roomSnapshot.data())) throw new Error('room-access-denied');
            transaction.update(roomRef, { historyClearedAt: cutoff });
        });
        try {
            await deleteCollectionEntries(getAnalyticsCollection(roomId), {
                timeField: 'boughtAt',
                through: cutoff
            });
            await deleteCollectionEntries(getActivityCollection(roomId), {
                timeField: 'at',
                through: cutoff
            });
        } catch (cleanupError) {
            console.warn('History was cleared logically; old cloud entries will be cleaned up on the next clear:', cleanupError);
        }
        return true;
    } catch (error) {
        console.error('Failed to clear lifetime room history:', error);
        showToast('Could not clear room history.', {
            detail: 'No local history was removed. Check your connection and try again.'
        });
        return false;
    }
}
