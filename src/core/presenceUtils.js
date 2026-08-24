export const DEFAULT_SHOPPING_PRESENCE_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_SHOPPING_CLOCK_SKEW_MS = 60 * 1000;

function numericTimestamp(value, fallback = 0) {
    if (value && typeof value.toMillis === 'function') {
        const timestamp = Number(value.toMillis());
        return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : fallback;
    }
    if (value && typeof value.toDate === 'function') {
        const timestamp = Number(value.toDate()?.getTime?.());
        return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : fallback;
    }
    // Firestore Timestamp instances lose their prototype when a cloud roster is
    // persisted to JSON or relayed over PeerJS. Accept both public and emulator
    // field names so the server-backed lease remains readable after either hop.
    if (value && typeof value === 'object') {
        const seconds = Number(value.seconds ?? value._seconds);
        const nanoseconds = Number(value.nanoseconds ?? value._nanoseconds ?? 0);
        if (Number.isFinite(seconds) && seconds >= 0 && Number.isFinite(nanoseconds)) {
            const timestamp = (seconds * 1000) + Math.floor(nanoseconds / 1_000_000);
            return timestamp > 0 ? timestamp : fallback;
        }
    }
    const timestamp = Number(value);
    return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : fallback;
}

// Shared roster merging also needs to compare server leases without depending
// on a live Firestore Timestamp prototype (nearby relays and JSON caches strip
// it). Keep that comparison on the exact same normalization path used by the
// presence reader.
export function shoppingPresenceTimestamp(value, fallback = 0) {
    return numericTimestamp(value, fallback);
}

function isFreshTimestamp(timestamp, now, ttlMs, futureSkewMs) {
    const value = numericTimestamp(timestamp);
    if (!value) return false;
    const age = now - value;
    return age >= -futureSkewMs && age <= ttlMs;
}

export function mergeShoppingDevices(...deviceLists) {
    const merged = new Map();

    // Presence is last-write-wins per installation, not per member, because one
    // person can shop from several connected devices at the same time.
    deviceLists.flat().filter(device => device && device.id).forEach(device => {
        const id = String(device.id);
        const current = merged.get(id);
        const updatedAt = numericTimestamp(device.updatedAt);
        if (current && current.updatedAt > updatedAt) return;

        const active = Boolean(device.active);
        merged.set(id, {
            ...current,
            ...device,
            id,
            label: String(device.label || current?.label || 'Browser device'),
            active,
            startedAt: active
                ? numericTimestamp(device.startedAt, numericTimestamp(current?.startedAt, updatedAt))
                : null,
            updatedAt
        });
    });

    return [...merged.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function normalizeShoppingDevices(member, now = Date.now(), maxDevices = 12) {
    return (Array.isArray(member?.shoppingDevices) ? member.shoppingDevices : [])
        .filter(device => device && device.id)
        .map(device => ({
            id: String(device.id),
            label: String(device.label || 'Browser device'),
            active: Boolean(device.active),
            startedAt: device.active
                ? numericTimestamp(device.startedAt, numericTimestamp(device.updatedAt, now))
                : null,
            updatedAt: numericTimestamp(device.updatedAt)
        }))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, maxDevices);
}

export function summarizeShoppingDevices(
    devices,
    now = Date.now(),
    ttlMs = DEFAULT_SHOPPING_PRESENCE_TTL_MS,
    futureSkewMs = DEFAULT_SHOPPING_CLOCK_SKEW_MS
) {
    const activeDevices = devices.filter(device => (
        device.active
        && isFreshTimestamp(device.updatedAt, now, ttlMs, futureSkewMs)
    ));
    const newestActiveUpdate = activeDevices.reduce((latest, device) => (
        Math.max(latest, numericTimestamp(device.updatedAt))
    ), 0);
    return {
        shoppingActive: activeDevices.length > 0,
        shoppingStartedAt: activeDevices.length
            ? Math.min(...activeDevices.map(device => numericTimestamp(device.startedAt, device.updatedAt)))
            : null,
        shoppingUpdatedAt: newestActiveUpdate || (devices.length
            ? Math.max(...devices.map(device => Number(device.updatedAt) || 0))
            : now),
        activeShoppingDevices: activeDevices
    };
}

export function getMemberShoppingPresence(
    member,
    now = Date.now(),
    ttlMs = DEFAULT_SHOPPING_PRESENCE_TTL_MS,
    options = {}
) {
    const maxDevices = Number(options.maxDevices) || 12;
    const futureSkewMs = Number(options.futureSkewMs) || DEFAULT_SHOPPING_CLOCK_SKEW_MS;
    let devices = normalizeShoppingDevices(member, now, maxDevices);
    const scalarDeviceId = String(member?.deviceId || '').trim();
    const scalarUpdatedAt = numericTimestamp(member?.shoppingUpdatedAt, numericTimestamp(member?.shoppingStartedAt));
    if (devices.length && scalarDeviceId && scalarUpdatedAt) {
        devices = mergeShoppingDevices(devices, [{
            id: scalarDeviceId,
            label: member?.deviceLabel,
            active: member?.shoppingActive,
            startedAt: member?.shoppingStartedAt,
            updatedAt: scalarUpdatedAt
        }]).slice(0, maxDevices);
    }

    // New cloud records carry a Firestore server timestamp alongside the
    // existing per-device array. That lease is the authoritative freshness
    // signal across phones whose local clocks may disagree by several minutes.
    // Older records have no lease and continue through the legacy device/scalar
    // path below without any migration requirement.
    const leaseUpdatedAt = numericTimestamp(member?.shoppingLeaseUpdatedAt);
    const hasServerLease = typeof member?.shoppingLeaseActive === 'boolean'
        && leaseUpdatedAt > 0;
    if (hasServerLease) {
        const leaseActive = Boolean(member.shoppingLeaseActive)
            && isFreshTimestamp(leaseUpdatedAt, now, ttlMs, futureSkewMs);
        const activeDeviceIds = new Set(
            (Array.isArray(member.shoppingLeaseDeviceIds) ? member.shoppingLeaseDeviceIds : [])
                .map(deviceId => String(deviceId || ''))
                .filter(Boolean)
        );
        let activeShoppingDevices = leaseActive
            ? devices.filter(device => (
                activeDeviceIds.size ? activeDeviceIds.has(device.id) : device.active
            ))
            : [];

        // A hybrid room can receive a newer presence command over its nearby
        // relay before the matching Firestore transaction is observed. The
        // explicit scalar device identifies that independently observed command.
        // Let it supersede the older lease for that device only; otherwise an
        // inactive cloud lease makes every nearby observer incorrectly render
        // "No one shopping" during the cloud acknowledgement window.
        const scalarSupersedesLease = Boolean(scalarDeviceId && scalarUpdatedAt > leaseUpdatedAt)
            && isFreshTimestamp(scalarUpdatedAt, now, ttlMs, futureSkewMs);
        let resolvedActive = leaseActive;
        let resolvedStartedAt = leaseActive
            ? numericTimestamp(
                member.shoppingLeaseStartedAt,
                activeShoppingDevices.length
                    ? Math.min(...activeShoppingDevices.map(device => (
                        numericTimestamp(device.startedAt, device.updatedAt)
                    )))
                    : leaseUpdatedAt
            )
            : null;

        if (scalarSupersedesLease) {
            const scalarDevice = devices.find(device => device.id === scalarDeviceId);
            activeShoppingDevices = activeShoppingDevices.filter(device => device.id !== scalarDeviceId);
            if (member?.shoppingActive) {
                if (scalarDevice) activeShoppingDevices.unshift(scalarDevice);
                resolvedActive = true;
                const scalarStartedAt = numericTimestamp(member.shoppingStartedAt, scalarUpdatedAt);
                resolvedStartedAt = resolvedStartedAt
                    ? Math.min(resolvedStartedAt, scalarStartedAt)
                    : scalarStartedAt;
            } else if (activeDeviceIds.size) {
                // Preserve another cloud device's active trip when only this
                // newer nearby device stopped.
                resolvedActive = [...activeDeviceIds].some(deviceId => deviceId !== scalarDeviceId);
                if (!resolvedActive) resolvedStartedAt = null;
            } else {
                // Legacy leases without device ids represent one aggregate
                // command, so a newer explicit stop safely ends that command.
                resolvedActive = false;
                resolvedStartedAt = null;
            }
        }

        return {
            shoppingActive: resolvedActive,
            shoppingStartedAt: resolvedStartedAt,
            shoppingUpdatedAt: Math.max(leaseUpdatedAt, scalarSupersedesLease ? scalarUpdatedAt : 0),
            activeShoppingDevices,
            shoppingDevices: devices
        };
    }

    if (devices.length) {
        return {
            ...summarizeShoppingDevices(devices, now, ttlMs, futureSkewMs),
            shoppingDevices: devices
        };
    }

    const updatedAt = scalarUpdatedAt;
    const active = Boolean(member?.shoppingActive)
        && isFreshTimestamp(updatedAt, now, ttlMs, futureSkewMs);
    return {
        shoppingActive: active,
        shoppingStartedAt: active
            ? numericTimestamp(member?.shoppingStartedAt, updatedAt)
            : null,
        shoppingUpdatedAt: updatedAt,
        activeShoppingDevices: [],
        shoppingDevices: []
    };
}

export function applyShoppingDevicePresence(member, command, options = {}) {
    const receivedAt = numericTimestamp(options.now, numericTimestamp(command.updatedAt, Date.now()));
    const futureSkewMs = Number(options.futureSkewMs) || DEFAULT_SHOPPING_CLOCK_SKEW_MS;
    const requestedAt = numericTimestamp(command.updatedAt, receivedAt);
    // Clamp client clocks to a small future window before comparing commands;
    // otherwise one incorrect clock could suppress valid updates indefinitely.
    const now = Math.min(requestedAt, receivedAt + futureSkewMs);
    const ttlMs = Number(options.ttlMs) || DEFAULT_SHOPPING_PRESENCE_TTL_MS;
    const maxDevices = Number(options.maxDevices) || 12;
    const deviceId = String(command.deviceId || 'browser-device');
    const devices = normalizeShoppingDevices(member, now, maxDevices);
    const existingDevice = devices.find(device => device.id === deviceId);

    // Ignore delayed relays after a newer command for the same device landed.
    if (existingDevice && existingDevice.updatedAt > now) {
        return { changed: false, member };
    }

    const active = Boolean(command.active);
    const requestedStart = numericTimestamp(
        command.startedAt,
        numericTimestamp(existingDevice?.startedAt, now)
    );
    const nextDevice = {
        id: deviceId,
        label: String(command.deviceLabel || existingDevice?.label || 'Browser device'),
        active,
        startedAt: active
            ? Math.min(requestedStart, receivedAt)
            : null,
        updatedAt: now
    };
    const nextDevices = [nextDevice, ...devices.filter(device => device.id !== deviceId)]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, maxDevices);

    return {
        changed: true,
        member: {
            ...member,
            shoppingDevices: nextDevices,
            ...summarizeShoppingDevices(nextDevices, receivedAt, ttlMs, futureSkewMs),
            lastSeen: now
        }
    };
}
