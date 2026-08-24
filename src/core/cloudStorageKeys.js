function stableToken(value, { lowercase = true } = {}) {
    // The readable prefix aids diagnostics; the hash reduces namespace collisions.
    const input = String(value || '').trim();
    const normalized = lowercase ? input.toLowerCase() : input;
    let hash = 2166136261;
    for (let index = 0; index < normalized.length; index += 1) {
        hash ^= normalized.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    const readable = normalized.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 36) || 'anonymous';
    return `${readable}-${(hash >>> 0).toString(36)}`;
}

export function activeCloudRoomStorageKey(accountEmail) {
    return `familyRadar_activeRoom_${stableToken(accountEmail)}`;
}

export function promptedCloudRoomsStorageKey(accountEmail) {
    return `promptedRooms_${stableToken(accountEmail)}`;
}

export function cloudRoomCacheStorageKey(roomId, accountEmail) {
    return `familyRadar_cloudCache_${stableToken(roomId, { lowercase: false })}_${stableToken(accountEmail)}`;
}

export function pendingCloudCartStorageKey(roomId, accountEmail) {
    return `familyRadar_pendingCart_${stableToken(roomId, { lowercase: false })}_${stableToken(accountEmail)}`;
}
