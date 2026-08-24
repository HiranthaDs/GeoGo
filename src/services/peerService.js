import Peer from 'peerjs';
import { APP_PREFIX } from '../config/constants.js';
import {
    state,
    setGroceryItems,
    setHistoryClearedAt,
    addGroceryItem,
    completeGroceryItem,
    clearGroceryItemNotFound,
    deleteGroceryItem,
    markGroceryItemNotFound,
    setActivityRecords,
    setAnalyticsRecords,
    setLocalMembers,
    setLocalSharing
} from '../core/stateStore.js';
import { getMemberKey, mergeMembers, normalizeMember } from '../core/memberUtils.js';
import { getCurrentDeviceContext } from '../core/deviceIdentity.js';
import {
    acknowledgeNearbyMutation,
    applyNearbyMutationOverlay,
    enqueueNearbyMutation,
    normalizeNearbyMutationMessage,
    normalizeNearbyMutationOutbox,
    normalizeProcessedMutationIds,
    rememberProcessedMutation
} from '../core/nearbyMutationProtocol.js';
import { updateLocalLobbyStatus } from '../ui/lobbyUI.js';
import { showToast } from '../ui/notificationsUI.js';

const CONNECTION_TIMEOUT_MS = 12000;
const LOCAL_SESSION_KEY = 'familyRadar_activeLocalRoom';
const LOCAL_ACTIVITY_OUTBOX_PREFIX = 'familyRadar_localActivityOutbox_';
const LOCAL_MUTATION_OUTBOX_PREFIX = 'familyRadar_localMutationOutbox_v1_';
const LOCAL_MUTATION_LEDGER_PREFIX = 'familyRadar_localMutationLedger_v1_';
const MAX_RECONNECT_ATTEMPTS = 3;
const MAX_LOCAL_MUTATION_OUTBOX = 200;
const MAX_LOCAL_MUTATION_LEDGER = 500;
const LOCAL_MUTATION_RETRY_MS = 5000;

let peer = null;
let hostConnection = null;
let memberConnections = new Map();
let reconnectTimer = null;
let reconnectAttempts = 0;
let intentionalDisconnect = false;
let localMutationHandler = null;
let localMutationRetryTimer = null;
let lastOfflineMutationToastAt = 0;
let hostMutationQueue = Promise.resolve();
let pendingHostMutations = new Map();
let queuedHostMutationIds = new Set();
let lastHostGroceryItems = null;

function isLocalHost() {
    return state.localSharingActive && state.localRole === 'host';
}

async function persistLocalMutation(mutation) {
    if (typeof localMutationHandler !== 'function') return true;
    try {
        return await localMutationHandler(mutation);
    } catch (error) {
        console.error('Unable to persist a nearby-room change:', error);
        return false;
    }
}

export function bindLocalMutationHandler(handler) {
    localMutationHandler = typeof handler === 'function' ? handler : null;
}

function getLocalIdentity(role = 'Member') {
    const device = getCurrentDeviceContext();
    return normalizeMember({
        id: state.globalUserContext.uid || state.globalUserContext.email || peer?.id || null,
        name: state.globalUserContext.name || 'Family Member',
        email: state.globalUserContext.email || '',
        photo: state.globalUserContext.photo || null,
        role,
        status: 'active',
        source: 'local',
        shoppingActive: state.shoppingActive,
        shoppingStartedAt: state.shoppingStartedAt,
        shoppingUpdatedAt: state.shoppingUpdatedAt,
        deviceId: device.deviceId,
        deviceLabel: device.deviceLabel
    });
}

function readLocalSession() {
    try {
        const session = JSON.parse(localStorage.getItem(LOCAL_SESSION_KEY));
        return session?.pin && /^\d{4}$/.test(String(session.pin)) ? session : null;
    } catch {
        return null;
    }
}

function persistLocalSession(pin, role) {
    localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify({
        pin: String(pin),
        role,
        joinedAt: Date.now()
    }));
}

function clearLocalSession() {
    localStorage.removeItem(LOCAL_SESSION_KEY);
}

function localMutationPin(pin = null) {
    const candidate = String(pin || state.localPin || readLocalSession()?.pin || '').trim();
    return /^\d{4}$/.test(candidate) ? candidate : 'none';
}

function localMutationOutboxKey(pin = null) {
    return `${LOCAL_MUTATION_OUTBOX_PREFIX}${localMutationPin(pin)}`;
}

function localMutationLedgerKey(pin = null) {
    return `${LOCAL_MUTATION_LEDGER_PREFIX}${localMutationPin(pin)}`;
}

function readLocalMutationOutbox(pin = null) {
    try {
        return normalizeNearbyMutationOutbox(
            JSON.parse(localStorage.getItem(localMutationOutboxKey(pin))),
            { limit: MAX_LOCAL_MUTATION_OUTBOX }
        );
    } catch {
        return [];
    }
}

function writeLocalMutationOutbox(records, pin = null) {
    try {
        const normalized = normalizeNearbyMutationOutbox(records, { limit: MAX_LOCAL_MUTATION_OUTBOX });
        if (normalized.length) {
            localStorage.setItem(localMutationOutboxKey(pin), JSON.stringify(normalized));
        } else {
            localStorage.removeItem(localMutationOutboxKey(pin));
        }
        return true;
    } catch (error) {
        console.warn('Unable to save pending nearby-room changes:', error);
        return false;
    }
}

function readProcessedLocalMutations(pin = null) {
    try {
        return normalizeProcessedMutationIds(
            JSON.parse(localStorage.getItem(localMutationLedgerKey(pin))),
            { limit: MAX_LOCAL_MUTATION_LEDGER }
        );
    } catch {
        return [];
    }
}

function rememberProcessedLocalMutation(eventId, pin = null) {
    try {
        const processed = rememberProcessedMutation(
            readProcessedLocalMutations(pin),
            eventId,
            { limit: MAX_LOCAL_MUTATION_LEDGER }
        );
        localStorage.setItem(localMutationLedgerKey(pin), JSON.stringify(processed));
        return true;
    } catch (error) {
        // The mutation is already persisted at this point. It is safe to ACK;
        // a future replay remains idempotent even if this optimization fails.
        console.warn('Unable to save the nearby-room mutation ledger:', error);
        return false;
    }
}

function wasLocalMutationProcessed(eventId, pin = null) {
    return readProcessedLocalMutations(pin).includes(String(eventId || ''));
}

function clearLocalMutationRetryTimer() {
    if (localMutationRetryTimer) clearTimeout(localMutationRetryTimer);
    localMutationRetryTimer = null;
}

function scheduleLocalMutationRetry() {
    if (localMutationRetryTimer || !hostConnection?.open || readLocalMutationOutbox().length === 0) return;
    localMutationRetryTimer = setTimeout(() => {
        localMutationRetryTimer = null;
        flushLocalMutationOutbox();
    }, LOCAL_MUTATION_RETRY_MS);
}

function flushLocalMutationOutbox() {
    if (!hostConnection?.open) return false;
    const records = readLocalMutationOutbox();
    // Resend until explicit host acknowledgements remove records. Event IDs make
    // every delivery safe to repeat after a dropped connection.
    records.forEach(mutation => {
        try {
            hostConnection.send(mutation);
        } catch (error) {
            console.warn('Unable to send a pending nearby-room change:', error);
        }
    });
    if (records.length) scheduleLocalMutationRetry();
    else clearLocalMutationRetryTimer();
    return true;
}

function acknowledgeLocalMutation(eventId) {
    const remaining = acknowledgeNearbyMutation(
        readLocalMutationOutbox(),
        eventId,
        { limit: MAX_LOCAL_MUTATION_OUTBOX }
    );
    writeLocalMutationOutbox(remaining);
    if (remaining.length) scheduleLocalMutationRetry();
    else clearLocalMutationRetryTimer();
    return remaining;
}

function applyMemberHostSnapshot(items, pendingMutations = readLocalMutationOutbox()) {
    // Preserve the unmodified host snapshot so later acknowledgements can
    // remove one optimistic overlay without compounding previous overlays.
    lastHostGroceryItems = (Array.isArray(items) ? items : [])
        .filter(item => item && typeof item === 'object')
        .map(item => ({ ...item }));
    setGroceryItems(applyNearbyMutationOverlay(lastHostGroceryItems, pendingMutations));
}

function queueLocalMutation(message) {
    const session = readLocalSession();
    const canQueue = localMutationPin() !== 'none' && (
        (state.localSharingActive && state.localRole === 'member')
        || session?.role === 'member'
    );
    if (!canQueue) return { accepted: false, reason: 'disconnected', mutation: null };

    const result = enqueueNearbyMutation(readLocalMutationOutbox(), message, {
        limit: MAX_LOCAL_MUTATION_OUTBOX
    });
    if (!result.accepted) {
        return { accepted: false, reason: result.overflow ? 'full' : 'invalid', mutation: result.mutation };
    }
    if (!writeLocalMutationOutbox(result.records)) {
        return { accepted: false, reason: 'storage', mutation: result.mutation };
    }
    return { accepted: true, reason: null, mutation: result.mutation };
}

function notifyQueuedOfflineMutation() {
    const now = Date.now();
    if (now - lastOfflineMutationToastAt < 5000) return;
    lastOfflineMutationToastAt = now;
    showToast('Change saved for nearby sync', {
        detail: 'It will reach the room host automatically when the connection returns.'
    });
}

function sendOrQueueLocalMutation(message) {
    const queued = queueLocalMutation(message);
    if (!queued.accepted) {
        showToast(queued.reason === 'full'
            ? 'Nearby sync queue is full'
            : 'Could not safely queue this nearby change', {
            detail: queued.reason === 'full'
                ? 'Reconnect to the room before making more changes.'
                : 'Check that this device is still joined to the nearby room.'
        });
        return false;
    }

    if (hostConnection?.open) {
        try {
            hostConnection.send(queued.mutation);
            scheduleLocalMutationRetry();
            return true;
        } catch (error) {
            console.warn('Nearby-room send was interrupted; the change remains queued:', error);
        }
    }
    notifyQueuedOfflineMutation();
    return true;
}

if (typeof window !== 'undefined') {
    window.addEventListener('online', () => {
        flushLocalMutationOutbox();
        flushLocalActivityOutbox();
    });
}

function readLocalActivityOutbox() {
    try {
        const records = JSON.parse(localStorage.getItem(`${LOCAL_ACTIVITY_OUTBOX_PREFIX}${state.localPin || 'none'}`));
        return Array.isArray(records) ? records.filter(record => record?.eventId) : [];
    } catch {
        return [];
    }
}

function writeLocalActivityOutbox(records) {
    try {
        localStorage.setItem(`${LOCAL_ACTIVITY_OUTBOX_PREFIX}${state.localPin || 'none'}`, JSON.stringify(records.slice(-100)));
    } catch {}
}

function flushLocalActivityOutbox() {
    if (!hostConnection?.open) return false;
    readLocalActivityOutbox().forEach(record => {
        hostConnection.send({ type: 'ROOM_ACTIVITY', data: record });
    });
    return true;
}

function acknowledgeLocalActivity(eventId) {
    writeLocalActivityOutbox(readLocalActivityOutbox().filter(record => String(record.eventId) !== String(eventId)));
}

function clearReconnectTimer() {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
}

function resetPeerConnection({ intentional = true } = {}) {
    intentionalDisconnect = intentional;
    clearReconnectTimer();
    clearLocalMutationRetryTimer();
    if (hostConnection) hostConnection._geoGoIntentional = intentional;
    try { hostConnection?.close?.(); } catch {}
    memberConnections.forEach(({ conn }) => {
        conn._geoGoIntentional = intentional;
        try { conn.close?.(); } catch {}
    });
    try { peer?.destroy?.(); } catch {}
    hostConnection = null;
    memberConnections = new Map();
    peer = null;
    hostMutationQueue = Promise.resolve();
    pendingHostMutations = new Map();
    queuedHostMutationIds = new Set();
    lastHostGroceryItems = null;
    queueMicrotask(() => { intentionalDisconnect = false; });
}

function hostMembers() {
    return [...memberConnections.values()].map(entry => entry.member);
}

function mergedHostMembers() {
    const members = new Map();
    hostMembers().forEach(member => {
        const key = getMemberKey(member);
        const current = members.get(key);
        if (!current) {
            members.set(key, member);
            return;
        }
        const activeMembers = [current, member].filter(candidate => candidate.shoppingActive);
        members.set(key, normalizeMember({
            ...current,
            ...member,
            shoppingActive: activeMembers.length > 0,
            shoppingStartedAt: activeMembers.length
                ? Math.min(...activeMembers.map(candidate => Number(candidate.shoppingStartedAt) || Date.now()))
                : null,
            shoppingUpdatedAt: Math.max(
                Number(current.shoppingUpdatedAt || 0),
                Number(member.shoppingUpdatedAt || 0)
            )
        }));
    });
    return [...members.values()];
}

function publishHostMembers() {
    const members = mergedHostMembers();
    setLocalMembers(members);
    broadcastLocalRoster();
}

export function broadcastLocalRoster() {
    if (!isLocalHost()) return false;
    const payload = {
        type: 'MEMBERS_SYNC',
        data: mergeMembers(state.cloudMembers || [], getLocalIdentity('Host'), mergedHostMembers())
    };
    memberConnections.forEach(({ conn }) => {
        if (conn.open) conn.send(payload);
    });
    return true;
}

function registerLocalMember(conn, candidate) {
    let member = normalizeMember(candidate, {
        id: conn.peer,
        name: `Nearby member ${memberConnections.size + 1}`,
        role: 'Member',
        status: 'active',
        source: 'local'
    });
    member.id ||= conn.peer;

    // A PeerJS connection represents one device. Two phones signed in with the
    // same account therefore need separate entries here even though the UI
    // later merges them into one person-level roster row.
    const previousEntry = memberConnections.get(conn.peer);
    const isNewDevice = !previousEntry;
    if (previousEntry?.conn === conn) {
        member = normalizeMember({
            ...previousEntry.member,
            ...member,
            photo: member.photo || previousEntry.member.photo || null
        });
    }

    // Reusing the exact same PeerJS id means the same transport reconnected;
    // only that stale transport should be replaced. Never replace a different
    // peer merely because its member email is the same.
    if (previousEntry && previousEntry.conn !== conn) {
        previousEntry.conn._geoGoSuperseded = true;
        try { previousEntry.conn.close(); } catch {}
        memberConnections.delete(previousEntry.conn.peer);
    }

    const memberAlreadyConnected = [...memberConnections.values()].some(entry => (
        getMemberKey(entry.member) === getMemberKey(member)
    ));
    memberConnections.set(conn.peer, { conn, member });
    publishHostMembers();
    if (isNewDevice) {
        showToast(memberAlreadyConnected
            ? `${member.name} connected another device`
            : `${member.name} joined the room`, {
            detail: memberAlreadyConnected
                ? 'Both devices will continue receiving the shared cart in real time.'
                : 'Their shopping list is now synchronized with the local host.',
            tone: 'success'
        });
    }
    return member;
}

function sendCurrentState(conn) {
    if (!conn?.open) return;
    conn.send({
        type: 'SYNC_STATE',
        items: state.groceryItems,
        analytics: state.analyticsRecords,
        activity: state.activityRecords,
        historyClearedAt: state.historyClearedAt,
        members: mergeMembers(state.cloudMembers || [], getLocalIdentity('Host'), mergedHostMembers()),
        room: state.currentCloudRoomId ? {
            id: state.currentCloudRoomId,
            name: state.currentCloudRoomName || state.globalUserContext.name,
            hybrid: true
        } : null
    });
}

function sendLocalMutationAck(conn, eventId) {
    if (!conn?.open) return false;
    try {
        conn.send({
            type: 'LOCAL_MUTATION_ACK',
            eventId,
            items: state.groceryItems
        });
        return true;
    } catch {
        return false;
    }
}

function findGroceryItem(id) {
    return state.groceryItems.find(item => String(item.id) === String(id)) || null;
}

function cachePendingHostMutation(eventId, mutation) {
    pendingHostMutations.delete(eventId);
    pendingHostMutations.set(eventId, mutation);
    if (pendingHostMutations.size > MAX_LOCAL_MUTATION_LEDGER) {
        pendingHostMutations.delete(pendingHostMutations.keys().next().value);
    }
    return mutation;
}

function applyHostMutation(message) {
    const cached = pendingHostMutations.get(message.eventId);
    if (cached) return cached;

    if (message.type === 'NEW_ITEM') {
        const incomingItem = { ...message.data };
        const existing = findGroceryItem(incomingItem.id);
        if (!existing) addGroceryItem(incomingItem);
        return cachePendingHostMutation(message.eventId, {
            type: 'ADD',
            item: { ...(findGroceryItem(incomingItem.id) || incomingItem) },
            details: {
                at: incomingItem.createdAt,
                eventId: message.eventId,
                actorName: incomingItem.addedBy,
                actorEmail: incomingItem.addedByEmail,
                actorPhoto: incomingItem.addedByPhoto,
                deviceId: incomingItem.addedFromDeviceId,
                deviceLabel: incomingItem.addedFromDeviceLabel
            }
        });
    }

    const details = {
        ...(message.details && typeof message.details === 'object' ? message.details : {}),
        eventId: message.eventId
    };
    const currentItem = findGroceryItem(message.id);
    const suppliedItem = message.item && typeof message.item === 'object'
        ? { ...message.item }
        : null;
    const itemSnapshot = currentItem ? { ...currentItem } : suppliedItem;

    if (message.type === 'LIST_ACTION' && message.action === 'COMPLETE') {
        if (currentItem) {
            completeGroceryItem(currentItem.id, message.boughtBy, details.at);
            const completedItem = findGroceryItem(currentItem.id);
            if (completedItem) {
                completedItem.boughtByEmail = details.actorEmail || '';
                completedItem.boughtByPhoto = details.actorPhoto || null;
                completedItem.boughtFromDeviceId = details.deviceId || '';
                completedItem.boughtFromDeviceLabel = details.deviceLabel || '';
            }
        }
        const completedItem = findGroceryItem(message.id) || (itemSnapshot ? {
            ...itemSnapshot,
            completed: true,
            availability: 'bought',
            boughtBy: message.boughtBy || details.actorName || itemSnapshot.boughtBy,
            boughtAt: Number(details.at) || Number(itemSnapshot.boughtAt) || Date.now(),
            boughtByEmail: details.actorEmail || itemSnapshot.boughtByEmail || '',
            boughtByPhoto: details.actorPhoto || itemSnapshot.boughtByPhoto || null,
            boughtFromDeviceId: details.deviceId || itemSnapshot.boughtFromDeviceId || '',
            boughtFromDeviceLabel: details.deviceLabel || itemSnapshot.boughtFromDeviceLabel || ''
        } : null);
        return cachePendingHostMutation(message.eventId, {
            type: 'COMPLETE',
            id: message.id,
            boughtBy: message.boughtBy,
            details,
            item: completedItem ? { ...completedItem } : null
        });
    }

    if (message.type === 'LIST_ACTION' && message.action === 'DELETE') {
        if (currentItem) deleteGroceryItem(currentItem.id);
        return cachePendingHostMutation(message.eventId, {
            type: 'DELETE',
            id: message.id,
            boughtBy: message.boughtBy,
            details,
            item: itemSnapshot
        });
    }

    if (message.type === 'ITEM_STATUS') {
        if (currentItem && !currentItem.completed) {
            if (message.notFound) markGroceryItemNotFound(currentItem.id, details);
            else clearGroceryItemNotFound(currentItem.id, details);
        }
        return cachePendingHostMutation(message.eventId, {
            type: message.notFound ? 'NOT_FOUND' : 'NEEDED',
            id: message.id,
            details,
            item: findGroceryItem(message.id)
                ? { ...findGroceryItem(message.id) }
                : itemSnapshot
        });
    }
    return null;
}

async function processHostMutation(conn, candidate) {
    const message = normalizeNearbyMutationMessage(candidate);
    if (!message) return false;

    if (wasLocalMutationProcessed(message.eventId)) {
        sendLocalMutationAck(conn, message.eventId);
        return true;
    }

    // The host serializes, persists, and broadcasts each mutation before ACK;
    // members therefore never discard work that exists only in host memory.
    const mutation = applyHostMutation(message);
    if (!mutation) return false;
    const savedLocally = saveToLocalStorage();
    if (state.syncMode !== 'CLOUD' && savedLocally === false) return false;

    const persisted = await persistLocalMutation(mutation);
    if (persisted !== true) return false;

    rememberProcessedLocalMutation(message.eventId);
    pendingHostMutations.delete(message.eventId);
    broadcastLocalList();
    sendLocalMutationAck(conn, message.eventId);
    return true;
}

function queueHostMutation(conn, message) {
    const normalized = normalizeNearbyMutationMessage(message);
    if (!normalized || queuedHostMutationIds.has(normalized.eventId)) return false;
    queuedHostMutationIds.add(normalized.eventId);
    // One promise chain preserves arrival order across async cloud/local writes.
    hostMutationQueue = hostMutationQueue
        .catch(() => false)
        .then(() => processHostMutation(conn, normalized))
        .catch(error => {
            console.error('Unable to apply a nearby-room change:', error);
            return false;
        })
        .finally(() => queuedHostMutationIds.delete(normalized.eventId));
    return true;
}

function attachHostConnection(conn) {
    conn.on('open', () => {
        registerLocalMember(conn, conn.metadata?.member);
        sendCurrentState(conn);
    });

    conn.on('close', () => {
        const entry = memberConnections.get(conn.peer);
        if (!entry || entry.conn !== conn) return;
        memberConnections.delete(conn.peer);
        const memberStillConnected = [...memberConnections.values()].some(candidate => (
            getMemberKey(candidate.member) === getMemberKey(entry.member)
        ));
        publishHostMembers();
        if (!conn._geoGoKicked && !conn._geoGoSuperseded && !conn._geoGoIntentional && !intentionalDisconnect) {
            showToast(memberStillConnected
                ? `${entry.member.name}'s device disconnected`
                : `${entry.member.name} left the local room`, {
                detail: memberStillConnected
                    ? 'Their other connected devices remain synchronized.'
                    : 'Their device is no longer receiving list updates.'
            });
        }
    });

    conn.on('data', msg => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'MEMBER_HELLO') {
            registerLocalMember(conn, msg.member);
            sendCurrentState(conn);
        } else if (msg.type === 'NEW_ITEM' || msg.type === 'LIST_ACTION' || msg.type === 'ITEM_STATUS') {
            queueHostMutation(conn, msg);
        } else if (msg.type === 'ROOM_ACTIVITY' && msg.data?.eventId) {
            const alreadySaved = state.activityRecords.some(record => (
                String(record.eventId || record.id) === String(msg.data.eventId)
            ));
            if (alreadySaved) {
                if (conn.open) conn.send({ type: 'ROOM_ACTIVITY_ACK', eventId: msg.data.eventId });
                return;
            }
            void persistLocalMutation({
                type: 'ROOM_ACTIVITY',
                activity: msg.data
            }).then(saved => {
                if (saved && conn.open) conn.send({ type: 'ROOM_ACTIVITY_ACK', eventId: msg.data.eventId });
            });
        }
    });
}

export function startLocalAdmin(onSuccess = () => {}, options = {}) {
    resetPeerConnection();
    const restoring = options.restoring === true;
    const pin = String(options.pin || Math.floor(1000 + Math.random() * 9000));
    if (!restoring) {
        writeLocalMutationOutbox([], pin);
        try { localStorage.removeItem(localMutationLedgerKey(pin)); } catch {}
    }
    setLocalSharing(true, 'host', pin, 'connecting');
    updateLocalLobbyStatus(restoring ? 'Restoring your local room…' : 'Creating a secure local room…', false);
    peer = new Peer(APP_PREFIX + pin, {
        config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }
    });

    let settled = false;
    const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        updateLocalLobbyStatus('Could not create the room. Check your connection and try again.', true);
        resetPeerConnection({ intentional: false });
        setLocalMembers([]);
        setLocalSharing(false);
    }, CONNECTION_TIMEOUT_MS);

    peer.on('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reconnectAttempts = 0;
        setLocalSharing(true, 'host', pin, 'connected');
        persistLocalSession(pin, 'host');
        setLocalMembers([]);

        if (state.syncMode !== 'CLOUD' && state.groceryItems.length === 0) {
            const savedItems = loadItemsFromLocalStorage();
            if (savedItems.length) setGroceryItems(savedItems);
        } else {
            saveToLocalStorage();
        }

        updateLocalLobbyStatus(`Local room ${pin} is ready.`, false);
        onSuccess(pin);
        if (restoring) {
            showToast('Local room restored', {
                detail: `Family members can reconnect with PIN ${pin}.`,
                tone: 'success'
            });
        }
    });

    peer.on('connection', attachHostConnection);
    peer.on('error', error => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        updateLocalLobbyStatus(
            error?.type === 'unavailable-id'
                ? 'That room PIN is temporarily busy. Retrying may help.'
                : 'Could not create the room. Check your connection and retry.',
            true
        );
        resetPeerConnection({ intentional: false });
        setLocalMembers([]);
        setLocalSharing(false);
        if (restoring && reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
            reconnectAttempts += 1;
            reconnectTimer = setTimeout(() => startLocalAdmin(onSuccess, options), 1600 * reconnectAttempts);
        }
    });
}

function scheduleMemberReconnect(pin) {
    const session = readLocalSession();
    if (!session || session.role !== 'member' || String(session.pin) !== String(pin)) return;
    if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS || reconnectTimer) return;

    // Linear backoff is bounded so a stale saved PIN cannot retry forever.
    reconnectAttempts += 1;
    updateLocalLobbyStatus(`Connection lost. Reconnecting (${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})…`, false);
    reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        joinLocalMember(pin, () => {}, { restoring: true });
    }, 1200 * reconnectAttempts);
}

export function joinLocalMember(pin, onSuccess = () => {}, options = {}) {
    const normalizedPin = String(pin || '').trim();
    if (!/^\d{4}$/.test(normalizedPin)) {
        updateLocalLobbyStatus('Please enter a 4-digit PIN.', true);
        return false;
    }

    resetPeerConnection();
    const restoring = options.restoring === true;
    setLocalSharing(true, 'member', normalizedPin, 'connecting');
    updateLocalLobbyStatus(restoring ? 'Reconnecting to your saved room…' : 'Connecting securely…', false);
    peer = new Peer(null, {
        config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }
    });

    let settled = false;
    const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        updateLocalLobbyStatus('Connection timed out. Check the PIN and try again.', true);
        resetPeerConnection({ intentional: false });
        setLocalMembers([]);
        setLocalSharing(false);
        if (restoring) scheduleMemberReconnect(normalizedPin);
    }, CONNECTION_TIMEOUT_MS);

    peer.on('open', () => {
        if (settled) return;
        const connection = peer.connect(APP_PREFIX + normalizedPin, {
            reliable: true,
            metadata: { member: getLocalIdentity('Member') }
        });
        hostConnection = connection;

        connection.on('open', () => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            reconnectAttempts = 0;
            setLocalSharing(true, 'member', normalizedPin, 'connected');
            persistLocalSession(normalizedPin, 'member');
            connection.send({ type: 'MEMBER_HELLO', member: getLocalIdentity('Member') });
            flushLocalMutationOutbox();
            flushLocalActivityOutbox();
            updateLocalLobbyStatus('Connected to the shared local list.', false);
            onSuccess();
            if (restoring) {
                showToast('Reconnected to your saved room', {
                    detail: 'The shared list is synchronized again.',
                    tone: 'success'
                });
            }
        });

        connection.on('data', msg => {
            if (!msg || typeof msg !== 'object') return;
            if (msg.type === 'SYNC_STATE') {
                const hostedCloudRoomId = msg.room?.id || null;
                if (state.currentCloudRoomId && hostedCloudRoomId !== state.currentCloudRoomId) {
                    connection._geoGoRemoved = true;
                    clearLocalSession();
                    resetPeerConnection();
                    setLocalMembers([]);
                    setLocalSharing(false);
                    showToast('That nearby PIN belongs to a different cart', {
                        detail: 'Your current cloud room was kept unchanged. Use a PIN hosted by a member of this room.'
                    });
                    return;
                }
                applyMemberHostSnapshot(msg.items);
                setHistoryClearedAt(Number(msg.historyClearedAt) || 0);
                setAnalyticsRecords(Array.isArray(msg.analytics) ? msg.analytics : [], { replace: true });
                setActivityRecords(Array.isArray(msg.activity) ? msg.activity : [], { replace: true });
                setLocalMembers(Array.isArray(msg.members) ? msg.members : []);
                if (hostedCloudRoomId && !state.currentCloudRoomId && state.globalUserContext.email) {
                    window.dispatchEvent(new CustomEvent('local-cloud-room-available', { detail: {
                        roomId: hostedCloudRoomId,
                        adminName: msg.room?.name || 'Family'
                    } }));
                }
            } else if (msg.type === 'SYNC_LIST') {
                applyMemberHostSnapshot(msg.data);
            } else if (msg.type === 'MEMBERS_SYNC') {
                setLocalMembers(Array.isArray(msg.data) ? msg.data : []);
            } else if (msg.type === 'HISTORY_SYNC') {
                setHistoryClearedAt(Number(msg.historyClearedAt) || 0);
                setAnalyticsRecords(Array.isArray(msg.analytics) ? msg.analytics : [], { replace: msg.replace === true });
                setActivityRecords(Array.isArray(msg.activity) ? msg.activity : [], { replace: msg.replace === true });
            } else if (msg.type === 'ROOM_ACTIVITY_ACK') {
                acknowledgeLocalActivity(msg.eventId);
            } else if (msg.type === 'LOCAL_MUTATION_ACK') {
                const pendingMutations = acknowledgeLocalMutation(msg.eventId);
                if (Array.isArray(msg.items)) {
                    applyMemberHostSnapshot(msg.items, pendingMutations);
                } else if (lastHostGroceryItems) {
                    setGroceryItems(applyNearbyMutationOverlay(lastHostGroceryItems, pendingMutations));
                }
            } else if (msg.type === 'REMOVED') {
                connection._geoGoRemoved = true;
                writeLocalMutationOutbox([]);
                writeLocalActivityOutbox([]);
                clearLocalSession();
                setLocalMembers([]);
                setLocalSharing(false);
                saveToLocalStorage();
                showToast('You were removed from the local room', {
                    detail: 'Your current list remains safely available on this device.'
                });
            } else if (msg.type === 'ROOM_CLOSED') {
                connection._geoGoRemoved = true;
                writeLocalMutationOutbox([]);
                writeLocalActivityOutbox([]);
                clearLocalSession();
                setLocalMembers([]);
                setLocalSharing(false);
                saveToLocalStorage();
                showToast('The local host closed the room', {
                    detail: 'Your current list remains available on this device.'
                });
            } else if (msg.type === 'CLOUD_ROOM_AVAILABLE') {
                window.dispatchEvent(new CustomEvent('local-cloud-room-available', { detail: msg.data }));
            }
        });

        connection.on('error', () => {
            if (!settled) {
                settled = true;
                clearTimeout(timeout);
                updateLocalLobbyStatus('Host unavailable. Check the PIN and retry.', true);
                resetPeerConnection({ intentional: false });
                setLocalMembers([]);
                setLocalSharing(false);
                if (restoring) scheduleMemberReconnect(normalizedPin);
            }
        });

        connection.on('close', () => {
            if (intentionalDisconnect || connection._geoGoIntentional || connection._geoGoRemoved) return;
            if (readLocalSession()?.pin === normalizedPin) {
                setLocalSharing(true, 'member', normalizedPin, 'reconnecting');
                showToast('Local connection interrupted', {
                    detail: 'Geo Go is trying to reconnect. Your list remains visible.'
                });
                scheduleMemberReconnect(normalizedPin);
            }
        });
    });

    peer.on('error', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        updateLocalLobbyStatus('Unable to connect. Check your network and retry.', true);
        resetPeerConnection({ intentional: false });
        setLocalMembers([]);
        setLocalSharing(false);
        if (restoring) scheduleMemberReconnect(normalizedPin);
    });
    return true;
}

export function restoreLocalRoomSession() {
    const session = readLocalSession();
    if (!session || state.localSharingActive) return false;
    if (session.role === 'host') {
        startLocalAdmin(() => {}, { pin: session.pin, restoring: true });
    } else {
        joinLocalMember(session.pin, () => {}, { restoring: true });
    }
    return true;
}

export function getConnectedLocalMembers() {
    return isLocalHost() ? mergedHostMembers() : [];
}

export function refreshLocalMemberIdentity() {
    if (!state.localSharingActive) return false;
    if (isLocalHost()) {
        publishHostMembers();
        return true;
    }
    if (hostConnection?.open) {
        hostConnection.send({ type: 'MEMBER_HELLO', member: getLocalIdentity('Member') });
        return true;
    }
    return false;
}

export function announceLocalCloudUpgrade(roomId, adminName) {
    memberConnections.forEach(({ conn }) => {
        if (conn.open) conn.send({
            type: 'CLOUD_ROOM_AVAILABLE',
            data: { roomId, adminName }
        });
    });
}

export async function leaveLocalRoom({ silent = false } = {}) {
    if (!state.localSharingActive) return false;
    const wasHost = isLocalHost();
    if (wasHost) {
        memberConnections.forEach(({ conn }) => {
            if (conn.open) conn.send({ type: 'ROOM_CLOSED' });
        });
    }
    writeLocalMutationOutbox([]);
    writeLocalActivityOutbox([]);
    clearLocalSession();
    resetPeerConnection();
    setLocalMembers([]);
    setLocalSharing(false);
    saveToLocalStorage();
    if (!silent) {
        showToast(wasHost ? 'Local room closed' : 'You left the local room', {
            detail: 'The shopping list remains saved on this device.',
            tone: 'success'
        });
    }
    return true;
}

export function removeLocalMember(identifier) {
    if (!isLocalHost()) return false;
    const normalizedIdentifier = String(identifier || '').toLowerCase();
    const entries = [...memberConnections.values()].filter(({ member }) => (
        String(member.id || '').toLowerCase() === normalizedIdentifier
        || String(member.email || '').toLowerCase() === normalizedIdentifier
        || getMemberKey(member).toLowerCase() === normalizedIdentifier
    ));
    if (!entries.length) return false;

    entries.forEach(entry => {
        entry.conn._geoGoKicked = true;
        if (entry.conn.open) entry.conn.send({ type: 'REMOVED' });
        setTimeout(() => {
            try { entry.conn.close(); } catch {}
        }, 80);
        memberConnections.delete(entry.conn.peer);
    });
    publishHostMembers();
    showToast(`${entries[0].member.name} was removed from the room`, {
        detail: entries.length === 1
            ? 'Their device will stop receiving local list updates.'
            : `Their ${entries.length} connected devices will stop receiving local list updates.`,
        tone: 'success'
    });
    return true;
}

export function broadcastLocalList() {
    if (isLocalHost()) {
        memberConnections.forEach(({ conn }) => {
            if (conn.open) conn.send({ type: 'SYNC_LIST', data: state.groceryItems });
        });
    }
}

export function broadcastLocalHistory({ replace = false } = {}) {
    if (!isLocalHost()) return false;
    memberConnections.forEach(({ conn }) => {
        if (conn.open) conn.send({
            type: 'HISTORY_SYNC',
            analytics: state.analyticsRecords,
            activity: state.activityRecords,
            historyClearedAt: state.historyClearedAt,
            replace: Boolean(replace)
        });
    });
    return true;
}

export function sendItemToHost(item) {
    return sendOrQueueLocalMutation({
        type: 'NEW_ITEM',
        data: item
    });
}

export function sendRoomActivityToHost(record) {
    if (!record?.eventId) return false;
    const records = readLocalActivityOutbox();
    const index = records.findIndex(candidate => String(candidate.eventId) === String(record.eventId));
    if (index >= 0) records[index] = record;
    else records.push(record);
    writeLocalActivityOutbox(records);
    if (!hostConnection?.open) return false;
    hostConnection.send({ type: 'ROOM_ACTIVITY', data: record });
    return true;
}

export function sendListActionToHost(action, id, boughtBy = null, details = {}) {
    const item = findGroceryItem(id);
    return sendOrQueueLocalMutation({
        type: 'LIST_ACTION',
        action,
        id,
        boughtBy,
        details,
        item: item ? { ...item } : null
    });
}

export function sendItemStatusToHost(id, notFound, details = {}) {
    const item = findGroceryItem(id);
    return sendOrQueueLocalMutation({
        type: 'ITEM_STATUS',
        id,
        notFound: Boolean(notFound),
        details,
        item: item ? { ...item } : null
    });
}

export function loadItemsFromLocalStorage() {
    try {
        const savedData = JSON.parse(localStorage.getItem('familyRadarData_LOCAL'));
        return Array.isArray(savedData) ? savedData : [];
    } catch (error) {
        console.warn('Unable to load local shopping list:', error);
        return [];
    }
}

export function saveToLocalStorage() {
    try {
        localStorage.setItem('familyRadarData_LOCAL', JSON.stringify(state.groceryItems));
        return true;
    } catch (error) {
        console.warn('Unable to cache the shopping list on this device:', error);
        return false;
    }
}
