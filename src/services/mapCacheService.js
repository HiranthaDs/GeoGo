import { CACHE_RADIUS_METERS, SEARCH_RADIUS_METERS } from '../config/constants.js';
import { calculateDistance, dedupeAndSortStores } from '../core/radarUtils.js';

const MAP_CACHE_SOURCE = 'overpass';
let localMapCache = [];
let lastCacheCenter = null;
let lastCacheTimestamp = 0;
let cacheRefreshPromise = null;

const OVERPASS_ENDPOINTS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
];
const OVERPASS_REQUEST_TIMEOUT_MS = 7000;
const OVERPASS_HEDGE_DELAY_MS = 400;

export function loadMapCacheFromStorage() {
    try {
        const savedCache = JSON.parse(localStorage.getItem('familyRadar_MapCache'));
        if (
            savedCache?.source === MAP_CACHE_SOURCE
            && Array.isArray(savedCache.stores)
            && savedCache.timestamp
        ) {
            localMapCache = savedCache.stores;
            lastCacheCenter = { lat: savedCache.lat, lng: savedCache.lng };
            lastCacheTimestamp = savedCache.timestamp;
        } else {
            localStorage.removeItem('familyRadar_MapCache');
        }
    } catch(e) {}
}

// Warm cache immediately on module load
loadMapCacheFromStorage();

export function getLocalMapCache() {
    return localMapCache;
}

export function isMapCacheFresh(lat, lng) {
    if (!lastCacheCenter || !lastCacheTimestamp) return false;
    const distFromCenter = calculateDistance(lat, lng, lastCacheCenter.lat, lastCacheCenter.lng);
    const safeReuseDistance = Math.max(100, CACHE_RADIUS_METERS - SEARCH_RADIUS_METERS);
    const cacheIsFresh = Date.now() - lastCacheTimestamp < 24 * 60 * 60 * 1000;
    // An empty Overpass result is still a valid cache entry. Requiring at least
    // one shop causes an empty area to refetch on every GPS update.
    return cacheIsFresh && distFromCenter < safeReuseDistance;
}

async function fetchFromOverpassEndpoint(url, query, timeoutMs, controller) {
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(
            `${url}?data=${encodeURIComponent(query)}`,
            { signal: controller.signal }
        );
        if (!response.ok) return null;
        const data = await response.json();
        return Array.isArray(data?.elements) ? data : null;
    } catch (e) {
        return null;
    } finally {
        clearTimeout(timeoutId);
    }
}

function fetchFirstOverpassResult(query) {
    return new Promise(resolve => {
        const controllers = new Array(OVERPASS_ENDPOINTS.length);
        const startTimers = new Array(OVERPASS_ENDPOINTS.length);
        const started = new Set();
        let completedAttempts = 0;
        let settled = false;

        const clearPendingStarts = () => {
            startTimers.forEach(timerId => clearTimeout(timerId));
        };

        const settleWith = (data, winnerIndex = -1) => {
            if (settled) return;
            settled = true;
            clearPendingStarts();
            controllers.forEach((controller, index) => {
                if (index !== winnerIndex) controller?.abort();
            });
            resolve(data);
        };

        const startAttempt = index => {
            if (settled || started.has(index) || index >= OVERPASS_ENDPOINTS.length) return;
            started.add(index);
            clearTimeout(startTimers[index]);

            const controller = new AbortController();
            controllers[index] = controller;
            fetchFromOverpassEndpoint(
                OVERPASS_ENDPOINTS[index],
                query,
                OVERPASS_REQUEST_TIMEOUT_MS,
                controller
            ).then(data => {
                if (settled) return;
                completedAttempts += 1;
                if (data) {
                    settleWith(data, index);
                    return;
                }

                // A definite failure should not wait for the next hedge timer.
                startAttempt(index + 1);
                if (completedAttempts === OVERPASS_ENDPOINTS.length) {
                    settleWith(null);
                }
            });
        };

        // Stagger mirrors instead of waiting for a slow primary sequentially;
        // the first valid response cancels every remaining request.
        OVERPASS_ENDPOINTS.forEach((_, index) => {
            if (index === 0) {
                startAttempt(index);
                return;
            }
            startTimers[index] = setTimeout(
                () => startAttempt(index),
                OVERPASS_HEDGE_DELAY_MS * index
            );
        });
    });
}

async function refreshLargeAreaCache(lat, lng, statusCallback) {
    if (isMapCacheFresh(lat, lng)) return true;

    if (typeof statusCallback === 'function') {
        statusCallback(`SEARCHING ${CACHE_RADIUS_METERS}M AREA...`, "text-primary font-bold animate-pulse");
    }

    const queryNodes = `nwr["shop"](around:${CACHE_RADIUS_METERS},${lat},${lng});nwr["amenity"="pharmacy"](around:${CACHE_RADIUS_METERS},${lat},${lng});nwr["amenity"="cafe"](around:${CACHE_RADIUS_METERS},${lat},${lng});nwr["amenity"="bank"](around:${CACHE_RADIUS_METERS},${lat},${lng});nwr["amenity"="atm"](around:${CACHE_RADIUS_METERS},${lat},${lng});`;
    const query = `[out:json][timeout:15];(${queryNodes});out center;`;

    const data = await fetchFirstOverpassResult(query);

    if (!Array.isArray(data?.elements)) {
        if (localMapCache.length > 0 && typeof statusCallback === 'function') {
            statusCallback("USING OFFLINE CACHE", "text-slate-text");
        } else if (typeof statusCallback === 'function') {
            statusCallback("SHOPS TEMPORARILY UNAVAILABLE", "text-orange-500");
        }
        return false;
    }

    const osmShops = (data.elements || []).map(element => ({
        lat: element.lat ?? element.center?.lat,
        lon: element.lon ?? element.center?.lon,
        name: element.tags?.name || 'Nearby shop',
        tags: element.tags || {}
    })).filter(shop => Number.isFinite(Number(shop.lat)) && Number.isFinite(Number(shop.lon)));

    localMapCache = dedupeAndSortStores(osmShops);

    lastCacheCenter = { lat, lng };
    lastCacheTimestamp = Date.now();
    try {
        localStorage.setItem('familyRadar_MapCache', JSON.stringify({
            source: MAP_CACHE_SOURCE,
            lat,
            lng,
            stores: localMapCache,
            timestamp: lastCacheTimestamp
        }));
    } catch (error) {
        // Private browsing or storage pressure must not discard a successful
        // in-memory shop refresh or delay the matching pass that follows it.
        console.warn('Unable to persist the shop cache:', error);
    }

    if (typeof statusCallback === 'function') {
        statusCallback(`${localMapCache.length} SHOPS LOCATED`, "text-emerald-600 font-bold");
    }
    return true;
}

export function ensureLargeAreaCache(lat, lng, statusCallback) {
    // Share concurrent refreshes from rapid GPS fixes; the radar reevaluates
    // the completed cache against the latest coordinates in geofenceEngine.
    if (!cacheRefreshPromise) {
        cacheRefreshPromise = refreshLargeAreaCache(lat, lng, statusCallback)
            .finally(() => {
                cacheRefreshPromise = null;
            });
    }
    return cacheRefreshPromise;
}
