const MUTATION_TYPES = new Set(['NEW_ITEM', 'LIST_ACTION', 'ITEM_STATUS']);
const LIST_ACTIONS = new Set(['COMPLETE', 'DELETE']);

function hasItemId(value) {
    return value !== null && value !== undefined && String(value).trim() !== '';
}

function cleanEventId(value) {
    const eventId = String(value || '').trim();
    return eventId ? eventId.slice(0, 256) : '';
}

function safeTimestamp(value, fallback) {
    const timestamp = Number(value);
    return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : fallback;
}

export function deriveNearbyMutationEventId(message, now = Date.now()) {
    if (!message || typeof message !== 'object') return '';
    const explicit = cleanEventId(message.eventId || message.details?.eventId);
    if (explicit) return explicit;

    // Older peers may omit eventId. Prefer their action time, with now as fallback.
    const fallbackTime = safeTimestamp(now, Date.now());
    if (message.type === 'NEW_ITEM' && hasItemId(message.data?.id)) {
        const at = safeTimestamp(message.data?.createdAt || message.data?.updatedAt, fallbackTime);
        return cleanEventId(`added-${message.data.id}-${at}`);
    }
    if (message.type === 'LIST_ACTION' && hasItemId(message.id)) {
        const action = String(message.action || '').toLowerCase() || 'updated';
        const at = safeTimestamp(message.details?.at, fallbackTime);
        return cleanEventId(`${action}-${message.id}-${at}`);
    }
    if (message.type === 'ITEM_STATUS' && hasItemId(message.id)) {
        const action = message.notFound ? 'not-found' : 'restored';
        const at = safeTimestamp(message.details?.at, fallbackTime);
        return cleanEventId(`${action}-${message.id}-${at}`);
    }
    return '';
}

export function normalizeNearbyMutationMessage(message, now = Date.now()) {
    if (!message || typeof message !== 'object' || !MUTATION_TYPES.has(message.type)) return null;
    if (message.type === 'NEW_ITEM' && !hasItemId(message.data?.id)) return null;
    if (message.type === 'LIST_ACTION' && (
        !hasItemId(message.id) || !LIST_ACTIONS.has(String(message.action || '').toUpperCase())
    )) return null;
    if (message.type === 'ITEM_STATUS' && !hasItemId(message.id)) return null;

    const eventId = deriveNearbyMutationEventId(message, now);
    if (!eventId) return null;
    const normalized = { ...message, eventId };
    if (message.type === 'NEW_ITEM') {
        normalized.data = { ...message.data };
    } else {
        normalized.details = {
            ...(message.details && typeof message.details === 'object' ? message.details : {}),
            eventId
        };
        normalized.item = message.item && typeof message.item === 'object'
            ? { ...message.item }
            : null;
    }
    if (message.type === 'LIST_ACTION') normalized.action = String(message.action).toUpperCase();
    if (message.type === 'ITEM_STATUS') normalized.notFound = Boolean(message.notFound);
    return normalized;
}

export function normalizeNearbyMutationOutbox(records, { limit = 200 } = {}) {
    const safeLimit = Math.max(1, Number(limit) || 200);
    const mutations = new Map();
    (Array.isArray(records) ? records : []).forEach(record => {
        const normalized = normalizeNearbyMutationMessage(record);
        if (!normalized) return;
        // Reinsert duplicates so their latest payload and ordering win.
        mutations.delete(normalized.eventId);
        mutations.set(normalized.eventId, normalized);
    });
    return [...mutations.values()].slice(-safeLimit);
}

export function enqueueNearbyMutation(records, message, { limit = 200, now = Date.now() } = {}) {
    const normalized = normalizeNearbyMutationMessage(message, now);
    const current = normalizeNearbyMutationOutbox(records, { limit });
    if (!normalized) return { accepted: false, overflow: false, records: current, mutation: null };

    const existingIndex = current.findIndex(record => record.eventId === normalized.eventId);
    if (existingIndex < 0 && current.length >= Math.max(1, Number(limit) || 200)) {
        return { accepted: false, overflow: true, records: current, mutation: normalized };
    }
    if (existingIndex >= 0) current.splice(existingIndex, 1);
    current.push(normalized);
    return { accepted: true, overflow: false, records: current, mutation: normalized };
}

export function acknowledgeNearbyMutation(records, eventId, { limit = 200 } = {}) {
    const acknowledgedId = cleanEventId(eventId);
    return normalizeNearbyMutationOutbox(records, { limit }).filter(record => (
        record.eventId !== acknowledgedId
    ));
}

function mutationItemIndex(items, id) {
    return items.findIndex(item => String(item?.id) === String(id));
}

function mutationTime(details, fallback = 0) {
    const timestamp = Number(details?.at);
    return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : (Number(fallback) || 0);
}

function replaceOrAppendItem(items, id, item) {
    const index = mutationItemIndex(items, id);
    if (index >= 0) items[index] = item;
    else items.push(item);
}

export function applyNearbyMutationOverlay(hostItems, pendingMutations) {
    // Reapply unacknowledged member changes over each authoritative host
    // snapshot so reconnects do not make optimistic edits briefly disappear.
    let items = (Array.isArray(hostItems) ? hostItems : [])
        .filter(item => item && typeof item === 'object')
        .map(item => ({ ...item }));

    normalizeNearbyMutationOutbox(pendingMutations).forEach(mutation => {
        if (mutation.type === 'NEW_ITEM') {
            const index = mutationItemIndex(items, mutation.data.id);
            if (index < 0) items.push({ ...mutation.data });
            else items[index] = { ...mutation.data, ...items[index] };
            return;
        }

        const index = mutationItemIndex(items, mutation.id);
        const current = index >= 0 ? items[index] : null;
        const snapshot = current || (mutation.item ? { ...mutation.item } : null);

        if (mutation.type === 'LIST_ACTION' && mutation.action === 'DELETE') {
            items = items.filter(item => String(item?.id) !== String(mutation.id));
            return;
        }

        if (mutation.type === 'LIST_ACTION' && mutation.action === 'COMPLETE') {
            if (!snapshot) return;
            const details = mutation.details || {};
            const boughtAt = mutationTime(details, snapshot.boughtAt || snapshot.updatedAt);
            const boughtBy = mutation.boughtBy || details.actorName || snapshot.boughtBy || 'Room member';
            const completed = {
                ...snapshot,
                completed: true,
                availability: 'bought',
                boughtBy,
                boughtByEmail: details.actorEmail || '',
                boughtByPhoto: details.actorPhoto || null,
                boughtFromDeviceId: details.deviceId || '',
                boughtFromDeviceLabel: details.deviceLabel || '',
                updatedBy: boughtBy
            };
            if (boughtAt) {
                completed.boughtAt = boughtAt;
                completed.updatedAt = Math.max(Number(snapshot.updatedAt) || 0, boughtAt);
            }
            delete completed.notFoundBy;
            delete completed.notFoundAt;
            delete completed.notFoundStore;
            replaceOrAppendItem(items, mutation.id, completed);
            return;
        }

        if (mutation.type === 'ITEM_STATUS') {
            if (!snapshot || snapshot.completed) return;
            const details = mutation.details || {};
            const at = mutationTime(details, snapshot.updatedAt);
            const memberName = String(details.by || details.actorName || snapshot.updatedBy || 'Room member').trim();
            const updated = {
                ...snapshot,
                availability: mutation.notFound ? 'not_found' : 'needed',
                updatedBy: memberName
            };
            if (at) updated.updatedAt = at;
            if (mutation.notFound) {
                updated.notFoundBy = memberName;
                updated.notFoundAt = at || null;
                updated.notFoundStore = String(details.storeName || '').trim() || null;
            } else {
                delete updated.notFoundBy;
                delete updated.notFoundAt;
                delete updated.notFoundStore;
            }
            replaceOrAppendItem(items, mutation.id, updated);
        }
    });
    return items;
}

export function normalizeProcessedMutationIds(records, { limit = 500 } = {}) {
    // The bounded replay ledger lets a host acknowledge duplicate deliveries
    // without applying their cart or history effects twice.
    const safeLimit = Math.max(1, Number(limit) || 500);
    const ids = new Set();
    (Array.isArray(records) ? records : []).forEach(value => {
        const eventId = cleanEventId(value);
        if (!eventId) return;
        ids.delete(eventId);
        ids.add(eventId);
    });
    return [...ids].slice(-safeLimit);
}

export function rememberProcessedMutation(records, eventId, { limit = 500 } = {}) {
    return normalizeProcessedMutationIds([
        ...normalizeProcessedMutationIds(records, { limit }),
        cleanEventId(eventId)
    ], { limit });
}
