import { getStoreKey } from './radarUtils.js';

export const DEFAULT_PROXIMITY_ENTRY_RADIUS_METERS = 500;
export const DEFAULT_PROXIMITY_EXIT_RADIUS_METERS = 550;
export const DEFAULT_PROXIMITY_COOLDOWN_MS = 5 * 60 * 1000;
export const DEFAULT_PRECISE_ACCURACY_METERS = 200;

function finiteNonNegative(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : fallback;
}

/**
 * Returns whether a location fix is trustworthy enough to trigger an entry.
 * Missing accuracy is accepted because callers must explicitly enable alerts
 * before the tracker consults this helper.
 */
export function isProximityAlertConfident(distance, accuracy, {
    radiusMeters = DEFAULT_PROXIMITY_ENTRY_RADIUS_METERS,
    preciseAccuracyMeters = DEFAULT_PRECISE_ACCURACY_METERS
} = {}) {
    const safeRadius = finiteNonNegative(radiusMeters, DEFAULT_PROXIMITY_ENTRY_RADIUS_METERS);
    const safePreciseAccuracy = finiteNonNegative(
        preciseAccuracyMeters,
        DEFAULT_PRECISE_ACCURACY_METERS
    );
    const safeDistance = Number(distance);

    if (!Number.isFinite(safeDistance) || safeDistance < 0 || safeDistance > safeRadius) {
        return false;
    }
    if (accuracy === null || accuracy === undefined) return true;

    const safeAccuracy = Number(accuracy);
    if (!Number.isFinite(safeAccuracy) || safeAccuracy < 0) return false;
    if (safeAccuracy <= safePreciseAccuracy) return true;

    return safeDistance + safeAccuracy <= safeRadius;
}

export class ProximityAlertTracker {
    constructor({
        entryRadiusMeters = DEFAULT_PROXIMITY_ENTRY_RADIUS_METERS,
        exitRadiusMeters = DEFAULT_PROXIMITY_EXIT_RADIUS_METERS,
        cooldownMs = DEFAULT_PROXIMITY_COOLDOWN_MS,
        now = Date.now
    } = {}) {
        this.entryRadiusMeters = finiteNonNegative(
            entryRadiusMeters,
            DEFAULT_PROXIMITY_ENTRY_RADIUS_METERS
        );
        this.exitRadiusMeters = finiteNonNegative(
            exitRadiusMeters,
            DEFAULT_PROXIMITY_EXIT_RADIUS_METERS
        );
        if (this.exitRadiusMeters < this.entryRadiusMeters) {
            throw new RangeError('exitRadiusMeters must be greater than or equal to entryRadiusMeters.');
        }

        this.cooldownMs = finiteNonNegative(cooldownMs, DEFAULT_PROXIMITY_COOLDOWN_MS);
        this.now = typeof now === 'function' ? now : Date.now;
        this.insideStoreKeys = new Set();
        this.lastAlertAt = new Map();
    }

    /**
     * Consumes a complete distance-sorted or unsorted store snapshot and
     * returns only stores that should produce a new alert on this fix.
     */
    update(stores, { alertsEnabled = false, accuracy = null } = {}) {
        if (!alertsEnabled) {
            this.insideStoreKeys.clear();
            return [];
        }

        const candidates = new Map();
        for (const store of Array.isArray(stores) ? stores : []) {
            const distance = Number(store?.distance);
            if (!store || !Number.isFinite(distance) || distance < 0) continue;

            const key = getStoreKey(store);
            const existing = candidates.get(key);
            if (!existing || distance < existing.distance) {
                candidates.set(key, { store, distance });
            }
        }

        for (const key of this.insideStoreKeys) {
            const candidate = candidates.get(key);
            // A wider exit radius adds hysteresis, preventing GPS jitter around
            // 500 m from repeatedly looking like a fresh store entry.
            if (!candidate || candidate.distance > this.exitRadiusMeters) {
                this.insideStoreKeys.delete(key);
            }
        }

        const currentTime = Number(this.now());
        const alertTime = Number.isFinite(currentTime) ? currentTime : Date.now();
        const newlyEligibleStores = [];

        for (const [key, candidate] of candidates) {
            if (this.insideStoreKeys.has(key)) continue;
            if (!isProximityAlertConfident(candidate.distance, accuracy, {
                radiusMeters: this.entryRadiusMeters
            })) {
                continue;
            }

            this.insideStoreKeys.add(key);
            const previousAlertAt = this.lastAlertAt.get(key);
            // Record re-entry before the cooldown check so subsequent inside
            // fixes stay quiet instead of retrying the suppressed alert.
            if (previousAlertAt !== undefined && alertTime - previousAlertAt < this.cooldownMs) {
                continue;
            }

            this.lastAlertAt.set(key, alertTime);
            newlyEligibleStores.push(candidate.store);
        }

        return newlyEligibleStores;
    }

    reset({ clearCooldown = false } = {}) {
        this.insideStoreKeys.clear();
        if (clearCooldown) this.lastAlertAt.clear();
    }
}
