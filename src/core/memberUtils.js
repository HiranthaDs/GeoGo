import { mergeShoppingDevices, shoppingPresenceTimestamp } from './presenceUtils.js';

export function normalizeEmail(value) {
    return String(value || '').trim().toLowerCase();
}

function scalarShoppingDevice(member = {}) {
    const updatedAt = Number(member.shoppingUpdatedAt || member.shoppingStartedAt || 0);
    if (!Number.isFinite(updatedAt) || updatedAt <= 0) return null;

    return {
        id: String(member.deviceId || `legacy:${member.source || 'room'}:${getMemberKey(member)}`),
        label: String(member.deviceLabel || 'Browser device'),
        active: Boolean(member.shoppingActive),
        startedAt: member.shoppingActive
            ? (Number(member.shoppingStartedAt) || updatedAt)
            : null,
        updatedAt
    };
}

function shoppingDevicesForMerge(member = {}) {
    const devices = Array.isArray(member.shoppingDevices) ? member.shoppingDevices : [];
    const scalarDevice = scalarShoppingDevice(member);
    // An explicit deviceId means the scalar belongs to a nearby/device channel
    // even when this object also contains cloud device history. A legacy
    // aggregate without a deviceId is only promoted when no device array exists,
    // otherwise it could duplicate and later resurrect an ended device session.
    if (scalarDevice && (member.deviceId || !devices.length)) {
        return mergeShoppingDevices(devices, [scalarDevice]);
    }
    return devices;
}

function shoppingLeaseForMerge(member = {}) {
    const updatedAt = shoppingPresenceTimestamp(member.shoppingLeaseUpdatedAt);
    if (typeof member.shoppingLeaseActive !== 'boolean' || !updatedAt) return null;
    return {
        active: member.shoppingLeaseActive,
        startedAt: member.shoppingLeaseStartedAt ?? null,
        deviceIds: Array.isArray(member.shoppingLeaseDeviceIds)
            ? member.shoppingLeaseDeviceIds
            : [],
        updatedAt: member.shoppingLeaseUpdatedAt,
        updatedAtMs: updatedAt
    };
}

function newestShoppingLease(current, incoming) {
    const currentLease = shoppingLeaseForMerge(current);
    const incomingLease = shoppingLeaseForMerge(incoming);
    if (!currentLease) return incomingLease;
    if (!incomingLease) return currentLease;
    return incomingLease.updatedAtMs >= currentLease.updatedAtMs
        ? incomingLease
        : currentLease;
}

export function getMemberKey(member = {}) {
    const email = normalizeEmail(member.email || member.contact);
    if (email) return `email:${email}`;
    if (member.id) return `id:${String(member.id)}`;
    return `name:${String(member.name || 'Family Member').trim().toLowerCase()}`;
}

export function normalizeMember(member = {}, defaults = {}) {
    const email = normalizeEmail(member.email || member.contact || defaults.email || defaults.contact);
    const source = member.source || defaults.source || 'cloud';
    const channels = [...new Set([
        ...(Array.isArray(defaults.channels) ? defaults.channels : []),
        ...(Array.isArray(member.channels) ? member.channels : []),
        ...(source === 'hybrid' ? ['cloud', 'local'] : [source])
    ].filter(channel => channel === 'cloud' || channel === 'local'))];
    return {
        ...defaults,
        ...member,
        id: member.id || defaults.id || email || null,
        email,
        contact: email || String(member.contact || defaults.contact || '').trim(),
        name: String(member.name || defaults.name || (email ? email.split('@')[0] : 'Family Member')).trim(),
        photo: member.photo || defaults.photo || null,
        role: member.role || defaults.role || 'Member',
        status: member.status || defaults.status || 'active',
        source: channels.length > 1 ? 'hybrid' : source,
        channels
    };
}

export function mergeMembers(...memberLists) {
    const merged = new Map();

    // Cloud and nearby channels can describe the same person concurrently.
    // Active membership and host authority must survive a stale channel update.
    memberLists.flat().filter(Boolean).forEach(candidate => {
        const member = normalizeMember(candidate);
        const key = getMemberKey(member);
        const current = merged.get(key);
        if (!current) {
            merged.set(key, member);
            return;
        }

        const channels = [...new Set([...(current.channels || []), ...(member.channels || [])])];
        const shoppingDevices = mergeShoppingDevices(
            shoppingDevicesForMerge(current),
            shoppingDevicesForMerge(member)
        );
        const shoppingLease = newestShoppingLease(current, member);
        merged.set(key, {
            ...current,
            ...member,
            photo: member.photo || current.photo || null,
            email: member.email || current.email || '',
            contact: member.contact || current.contact || '',
            id: current.id || member.id || null,
            role: current.role === 'Host' || member.role === 'Host' ? 'Host' : (member.role || current.role),
            status: current.status === 'active' || member.status === 'active' ? 'active' : (member.status || current.status),
            channels,
            source: channels.length > 1 ? 'hybrid' : (member.source || current.source),
            ...(shoppingDevices.length ? { shoppingDevices } : {}),
            ...(shoppingLease ? {
                shoppingLeaseActive: shoppingLease.active,
                shoppingLeaseStartedAt: shoppingLease.startedAt,
                shoppingLeaseDeviceIds: shoppingLease.deviceIds,
                shoppingLeaseUpdatedAt: shoppingLease.updatedAt
            } : {})
        });
    });

    return [...merged.values()];
}
