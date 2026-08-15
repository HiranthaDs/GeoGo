import { CACHE_RADIUS_METERS, SEARCH_RADIUS_METERS } from '../config/constants.js';
import { calculateDistance, dedupeAndSortStores } from '../core/radarUtils.js';

const MAP_CACHE_SOURCE = 'overpass';
let localMapCache = [];
let lastCacheCenter = null;
let lastCacheTimestamp = 0;
let cacheRefreshPromise = null;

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

export function getLocalMapCache() {
    return localMapCache;
}

async function refreshLargeAreaCache(lat, lng, statusCallback) {
    if (lastCacheCenter) {
        const distFromCenter = calculateDistance(lat, lng, lastCacheCenter.lat, lastCacheCenter.lng);
        // With an 800 m cache and a 500 m radar, moving more than 300 m can
        // leave part of the radar outside cached coverage.
        const safeReuseDistance = Math.max(100, CACHE_RADIUS_METERS - SEARCH_RADIUS_METERS);
        const cacheIsFresh = Date.now() - lastCacheTimestamp < 24 * 60 * 60 * 1000;
        if (cacheIsFresh && distFromCenter < safeReuseDistance && localMapCache.length > 0) return true;
    }

    statusCallback(`UPDATING ${CACHE_RADIUS_METERS}M SHOP CACHE...`, "text-orange-500");
    
    // Overpass API Query: Find all shops, pharmacies, cafes, banks, and ATMs in radius.
    // (Removed the global name regex query because it causes 504 timeouts by scanning all nodes; local JS logic filters the fetched shops perfectly).
    const queryNodes = `nwr["shop"](around:${CACHE_RADIUS_METERS},${lat},${lng});nwr["amenity"="pharmacy"](around:${CACHE_RADIUS_METERS},${lat},${lng});nwr["amenity"="cafe"](around:${CACHE_RADIUS_METERS},${lat},${lng});nwr["amenity"="bank"](around:${CACHE_RADIUS_METERS},${lat},${lng});nwr["amenity"="atm"](around:${CACHE_RADIUS_METERS},${lat},${lng});`;
    const query = `[out:json][timeout:25];(${queryNodes});out center;`;
    
    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 15000);
        const response = await fetch(
            "https://overpass-api.de/api/interpreter?data=" + encodeURIComponent(query),
            { signal: controller.signal }
        );
        clearTimeout(timeoutId);
        
        if (!response.ok) {
            console.log(`Overpass API responded with status ${response.status}`);
            statusCallback(`API ERROR: ${response.status}`, "text-red-500");
            return false;
        }

        let data;
        try {
            data = await response.json();
        } catch(jsonErr) {
            console.log("JSON Parse Error: ", jsonErr);
            statusCallback(`API ERROR: INVALID FORMAT`, "text-red-500");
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
        localStorage.setItem('familyRadar_MapCache', JSON.stringify({
            source: MAP_CACHE_SOURCE,
            lat,
            lng,
            stores: localMapCache,
            timestamp: lastCacheTimestamp
        }));
        statusCallback("AREA CACHED SECURELY", "text-green-500");
        return true;
    } catch (error) {
        console.log("Cache Fetch Error", error);
        statusCallback("OFFLINE: USING OLD CACHE", "text-gray-500");
        return false;
    }
}

export function ensureLargeAreaCache(lat, lng, statusCallback) {
    if (!cacheRefreshPromise) {
        cacheRefreshPromise = refreshLargeAreaCache(lat, lng, statusCallback)
            .finally(() => {
                cacheRefreshPromise = null;
            });
    }
    return cacheRefreshPromise;
}
