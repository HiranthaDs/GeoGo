const DEVICE_ID_STORAGE_KEY = 'geoGo_installationId';
const PRESENCE_ENDED_STORAGE_PREFIX = 'geoGo_presenceEndedAt_';

let fallbackDeviceId = null;

function createDeviceId() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    return `device-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function getDeviceId() {
    try {
        const saved = localStorage.getItem(DEVICE_ID_STORAGE_KEY);
        if (saved) return saved;
        const created = createDeviceId();
        localStorage.setItem(DEVICE_ID_STORAGE_KEY, created);
        return created;
    } catch {
        // Privacy modes can block localStorage. Keep one in-memory identity so
        // presence updates from this page still refer to the same device.
        fallbackDeviceId ||= createDeviceId();
        return fallbackDeviceId;
    }
}

export function getDeviceLabel() {
    const userAgent = String(globalThis.navigator?.userAgent || '').toLowerCase();
    const standalone = Boolean(globalThis.matchMedia?.('(display-mode: standalone)')?.matches)
        || globalThis.navigator?.standalone === true;
    let label = 'Browser device';

    if (/ipad/.test(userAgent)) label = 'iPad';
    else if (/iphone|ipod/.test(userAgent)) label = 'iPhone';
    else if (/android/.test(userAgent)) label = /mobile/.test(userAgent) ? 'Android phone' : 'Android tablet';
    else if (/windows/.test(userAgent)) label = 'Windows device';
    else if (/macintosh|mac os/.test(userAgent)) label = 'Mac';
    else if (/cros/.test(userAgent)) label = 'Chromebook';
    else if (/linux/.test(userAgent)) label = 'Linux device';

    return standalone ? `${label} · installed app` : label;
}

export function getCurrentDeviceContext() {
    return {
        deviceId: getDeviceId(),
        deviceLabel: getDeviceLabel()
    };
}

function presenceScope(scope) {
    return String(scope || 'anonymous').trim().toLowerCase().replace(/[^a-z0-9@._-]/g, '-') || 'anonymous';
}

// A scoped stop marker prevents a delayed heartbeat from reviving a trip after
// this device has explicitly ended it or changed rooms.
export function getLocalPresenceEndedAt(scope) {
    try {
        return Number(localStorage.getItem(`${PRESENCE_ENDED_STORAGE_PREFIX}${presenceScope(scope)}`)) || 0;
    } catch {
        return 0;
    }
}

export function markLocalPresenceEnded(scope, at = Date.now()) {
    const timestamp = Number(at) || Date.now();
    try {
        localStorage.setItem(`${PRESENCE_ENDED_STORAGE_PREFIX}${presenceScope(scope)}`, String(timestamp));
    } catch {}
    return timestamp;
}

export function clearLocalPresenceEnded(scope) {
    try {
        localStorage.removeItem(`${PRESENCE_ENDED_STORAGE_PREFIX}${presenceScope(scope)}`);
    } catch {}
}
