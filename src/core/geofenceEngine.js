import { state } from './stateStore.js';
import { CATEGORIES, SEARCH_RADIUS_METERS } from '../config/constants.js';
import {
    clearRoute,
    drawRoute,
    setRouteClearHandler,
    showMapMarkers,
    updateMap
} from '../ui/mapUI.js';
import {
    showShopDiscoveryAlert,
    showStoreSelectorModal,
    showToast
} from '../ui/notificationsUI.js';
import { ensureLargeAreaCache, getLocalMapCache } from '../services/mapCacheService.js';
import {
    announceNearbyStore,
    announceShopFound
} from '../services/voiceNotificationService.js';
import {
    calculateDistance,
    dedupeAndSortStores,
    getStoreKey,
    getStoresWithinRadius
} from './radarUtils.js';
import { canBuyItemAtStore } from './storeMatching.js';

export { calculateDistance } from './radarUtils.js';

const DISCOVERY_REPEAT_COOLDOWN_MS = 5 * 60 * 1000;
const voiceNotificationAttempts = new Set();
const lastDiscoveryNotificationAt = new Map();
let knownNearbyStoreKeys = new Set();
let latestNearbyStores = [];
let selectedStoreSnapshot = null;
let currentRouteStoreId = null;
let lastRouteUpdateLocation = null;
let currentLat = null;
let currentLng = null;
let currentStatusCallback = null;
let geolocationWatchId = null;
let fallbackIntervalId = null;
let fallbackRequestSession = null;
let selectorActive = false;
let radarSession = 0;
let radarScanPromise = null;
let pendingRadarScan = null;
let pendingSystemNotification = null;
let currentLocationMode = 'none';
let currentLocationAccuracy = null;

function getRouteStoreId(store) {
    return getStoreKey(store);
}

function getStoreCategory(store) {
    return CATEGORIES.find(category => {
        if (!category.tag || !store?.tags) return false;
        const [key, value] = category.tag.split('=');
        return store.tags[key] === value;
    })?.id || null;
}

function getBuyableItems(activeItems, storeCategory) {
    return activeItems.filter(item => {
        const itemCategory = CATEGORIES.find(category => category.id === item.categoryId)?.id || 'supermarket';
        return canBuyItemAtStore(itemCategory, storeCategory);
    });
}

function dispatchRadarSnapshot() {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent('radar-stores-updated', {
        detail: getRadarSnapshot()
    }));
}

function dispatchPreferredStoreChanged() {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent('preferred-store-changed', {
        detail: { selectedStore: selectedStoreSnapshot ? { ...selectedStoreSnapshot } : null }
    }));
}

function buildDiscoveryNotificationBody(store, additionalShopCount = 0) {
    const storeName = store?.name || 'Nearby shop';
    const distance = Math.max(0, Math.round(Number(store?.distance) || 0));
    const itemNames = (store?.buyableItems || [])
        .map(item => String(item?.name || '').trim())
        .filter(Boolean);
    const shownItems = itemNames.slice(0, 3);
    const remainingItems = Math.max(0, itemNames.length - shownItems.length);
    const itemText = shownItems.length
        ? ` Buy ${shownItems.join(', ')}${remainingItems ? ` and ${remainingItems} more` : ''}.`
        : '';
    const shopsText = additionalShopCount > 0
        ? ` ${additionalShopCount} more matching shop${additionalShopCount === 1 ? '' : 's'} nearby.`
        : '';
    return `${storeName} is ${distance}m away.${itemText}${shopsText}`;
}

async function queueSystemNotification(title, options) {
    pendingSystemNotification = { title, options };
    const delivered = await sendSystemNotification(title, options);
    if (delivered && pendingSystemNotification?.title === title) {
        pendingSystemNotification = null;
    }
    return delivered;
}

function flushPendingSystemNotification() {
    if (!pendingSystemNotification || !("Notification" in window) || Notification.permission !== 'granted') {
        return false;
    }
    const pending = { ...pendingSystemNotification };
    queueSystemNotification(pending.title, pending.options);
    return true;
}

if (typeof window !== 'undefined') {
    window.addEventListener('notification-permission-granted', flushPendingSystemNotification);
}

function notifyNewNearbyStores(newlyEnteredStores) {
    const now = Date.now();
    const eligibleStores = newlyEnteredStores.filter(store => (
        now - (lastDiscoveryNotificationAt.get(getStoreKey(store)) || 0) >= DISCOVERY_REPEAT_COOLDOWN_MS
    ));
    if (!eligibleStores.length) return false;

    eligibleStores.forEach(store => lastDiscoveryNotificationAt.set(getStoreKey(store), now));
    const primaryStore = eligibleStores[0];
    const additionalShopCount = Math.max(0, latestNearbyStores.length - 1);
    const voiceKey = `discovery:${getStoreKey(primaryStore)}`;

    if (!voiceNotificationAttempts.has(voiceKey)) {
        voiceNotificationAttempts.add(voiceKey);
        announceShopFound(primaryStore, additionalShopCount);
    }

    showShopDiscoveryAlert(
        primaryStore,
        additionalShopCount,
        () => openNearbyStoreSelector()
    );

    queueSystemNotification(`Shop found: ${primaryStore.name || 'Nearby shop'}`, {
        body: buildDiscoveryNotificationBody(primaryStore, additionalShopCount),
        icon: new URL('./assets/app-icon.png', document.baseURI).href,
        badge: new URL('./assets/app-icon.png', document.baseURI).href,
        tag: `shop-found-${getStoreKey(primaryStore)}`,
        renotify: true,
        vibrate: [180, 80, 260],
        timestamp: Date.now(),
        data: { url: '#map' }
    });
    return true;
}

async function routeToStore(store) {
    if (!store || currentLat === null || currentLng === null) return false;

    selectedStoreSnapshot = { ...store };
    currentRouteStoreId = getRouteStoreId(store);
    lastRouteUpdateLocation = null;
    showMapMarkers(latestNearbyStores, candidate => routeToStore(candidate), {
        selectedStoreId: currentRouteStoreId
    });
    dispatchRadarSnapshot();
    dispatchPreferredStoreChanged();

    const routeResult = await drawRoute(currentLat, currentLng, store.lat, store.lon, {
        storeName: store.name || 'Selected shop'
    });
    if (routeResult.success) {
        lastRouteUpdateLocation = { lat: currentLat, lng: currentLng };
        showToast(`Route ready to ${store.name || 'the selected shop'}.`, {
            detail: 'Items available at this shop are now shown first in your list.',
            tone: 'success'
        });
    }

    return routeResult.success;
}

export function getRadarSnapshot() {
    return {
        nearbyStores: latestNearbyStores.map(store => ({ ...store })),
        selectedStore: selectedStoreSnapshot ? { ...selectedStoreSnapshot } : null,
        radiusMeters: SEARCH_RADIUS_METERS,
        tracking: geolocationWatchId !== null || fallbackIntervalId !== null || fallbackRequestSession !== null,
        locationReady: currentLat !== null && currentLng !== null,
        locationMode: currentLocationMode,
        locationAccuracy: currentLocationAccuracy,
        proximityAlertsEnabled: currentLocationMode === 'precise'
    };
}

export function bindTrackingStatusCallback(callback) {
    if (typeof callback === 'function') currentStatusCallback = callback;
}

export async function selectRadarStore(store) {
    return routeToStore(store);
}

export function openNearbyStoreSelector({ automatic = false } = {}) {
    if (!latestNearbyStores.length) {
        if (!automatic) showToast(`No matching shops found within ${SEARCH_RADIUS_METERS}m yet.`);
        return false;
    }
    if (selectorActive) return false;

    selectorActive = true;
    const opened = showStoreSelectorModal(
        latestNearbyStores.slice(0, 5),
        chosenStore => {
            selectorActive = false;
            if (chosenStore) {
                routeToStore(chosenStore);
            }
        },
        { selectedStoreId: currentRouteStoreId }
    );

    if (!opened) selectorActive = false;
    return opened;
}

export function repeatSelectedStoreReminder() {
    if (!selectedStoreSnapshot) {
        showToast('Choose a nearby shop first.');
        return false;
    }

    announceNearbyStore(
        selectedStoreSnapshot.name || 'Selected shop',
        selectedStoreSnapshot.buyableItems || []
    );
    return true;
}

export function clearSelectedStore({ clearVisualRoute = true } = {}) {
    currentRouteStoreId = null;
    selectedStoreSnapshot = null;
    lastRouteUpdateLocation = null;
    if (clearVisualRoute) clearRoute();
    showMapMarkers(latestNearbyStores, store => routeToStore(store));
    dispatchRadarSnapshot();
    dispatchPreferredStoreChanged();
}

setRouteClearHandler(() => clearSelectedStore({ clearVisualRoute: false }));

export async function forceRadarUpdate() {
    if (currentLat === null || currentLng === null || currentStatusCallback === null) return false;
    await processRadar(currentLat, currentLng, currentStatusCallback, {
        locationMode: currentLocationMode,
        accuracy: currentLocationAccuracy,
        allowProximityAlerts: currentLocationMode === 'precise'
    });
    return true;
}

export async function sendSystemNotification(title, options) {
    if (!("Notification" in window) || Notification.permission !== 'granted') return false;

    try {
        if ('serviceWorker' in navigator) {
            const registration = await Promise.race([
                navigator.serviceWorker.ready,
                new Promise((_, reject) => setTimeout(() => reject(new Error('Service worker timeout')), 1500))
            ]);
            await registration.showNotification(title, options);
        } else {
            new Notification(title, options);
        }
        return true;
    } catch (error) {
        try {
            new Notification(title, options);
            return true;
        } catch (fallbackError) {
            console.warn('Unable to show system notification:', fallbackError);
            return false;
        }
    }
}

async function runRadarScan(lat, lng, statusCallback, session, scanOptions = {}) {
    currentLat = Number(lat);
    currentLng = Number(lng);
    currentStatusCallback = statusCallback;
    currentLocationMode = scanOptions.locationMode || 'precise';
    currentLocationAccuracy = Number.isFinite(Number(scanOptions.accuracy))
        ? Math.max(0, Math.round(Number(scanOptions.accuracy)))
        : null;
    const allowProximityAlerts = scanOptions.allowProximityAlerts !== false
        && currentLocationMode === 'precise';

    try {
        updateMap(currentLat, currentLng);
    } catch (error) {
        // Shop detection and notifications must continue even if map tiles or
        // the map library are temporarily unavailable on a mobile connection.
        console.warn('Map rendering unavailable; radar will continue:', error);
    }
    await ensureLargeAreaCache(currentLat, currentLng, statusCallback);
    if (session !== radarSession) return;

    const activeItems = state.groceryItems.filter(item => !item.completed);
    const localMapCache = getLocalMapCache();

    const matchedStores = [];
    localMapCache.forEach(store => {
        const distance = calculateDistance(currentLat, currentLng, store.lat, store.lon);
        const storeCategory = getStoreCategory(store);
        const buyableItems = activeItems.length ? getBuyableItems(activeItems, storeCategory) : [];

        if (activeItems.length > 0 && buyableItems.length > 0) {
            matchedStores.push({
                ...store,
                storeCategory,
                distance,
                buyableCount: buyableItems.length,
                buyableItems
            });
        }
    });

    const allMatchedStores = dedupeAndSortStores(matchedStores);
    latestNearbyStores = getStoresWithinRadius(allMatchedStores, SEARCH_RADIUS_METERS);
    const nearbyKeys = new Set(latestNearbyStores.map(getStoreKey));
    const newlyEnteredStores = latestNearbyStores.filter(store => !knownNearbyStoreKeys.has(getStoreKey(store)));
    knownNearbyStoreKeys.forEach(key => {
        if (!nearbyKeys.has(key)) voiceNotificationAttempts.delete(`discovery:${key}`);
    });
    knownNearbyStoreKeys = allowProximityAlerts ? nearbyKeys : new Set();

    if (allowProximityAlerts && newlyEnteredStores.length > 0 && activeItems.length > 0) {
        notifyNewNearbyStores(newlyEnteredStores);
    }

    if (activeItems.length === 0 && currentRouteStoreId) {
        clearSelectedStore();
    }

    let selectedStore = currentRouteStoreId
        ? allMatchedStores.find(store => getRouteStoreId(store) === currentRouteStoreId)
        : null;

    if (!selectedStore && currentRouteStoreId && selectedStoreSnapshot && activeItems.length > 0) {
        const refreshedBuyableItems = getBuyableItems(activeItems, selectedStoreSnapshot.storeCategory);
        if (refreshedBuyableItems.length > 0) {
            selectedStore = {
                ...selectedStoreSnapshot,
                buyableItems: refreshedBuyableItems,
                buyableCount: refreshedBuyableItems.length,
                distance: calculateDistance(
                    currentLat,
                    currentLng,
                    selectedStoreSnapshot.lat,
                    selectedStoreSnapshot.lon
                )
            };
        }
    }

    if (selectedStore) {
        selectedStoreSnapshot = { ...selectedStore };

        const distanceMoved = lastRouteUpdateLocation
            ? calculateDistance(currentLat, currentLng, lastRouteUpdateLocation.lat, lastRouteUpdateLocation.lng)
            : Infinity;
        if (distanceMoved > 20) {
            const routeResult = await drawRoute(
                currentLat,
                currentLng,
                selectedStore.lat,
                selectedStore.lon,
                { storeName: selectedStore.name || 'Selected shop', fitRoute: false }
            );
            if (routeResult.success) {
                lastRouteUpdateLocation = { lat: currentLat, lng: currentLng };
            }
        }
    } else if (currentRouteStoreId) {
        clearSelectedStore();
    }

    showMapMarkers(latestNearbyStores, store => routeToStore(store), {
        selectedStoreId: currentRouteStoreId
    });

    const nearestStore = selectedStore || latestNearbyStores[0] || allMatchedStores[0] || null;
    updateDistanceIndicator(nearestStore);
    dispatchRadarSnapshot();

    if (activeItems.length === 0) {
        statusCallback(
            state.groceryItems.some(item => item.completed)
                ? 'Your shopping list is complete'
                : 'Add items to find matching shops',
            'text-primary'
        );
    } else if (!allowProximityAlerts) {
        const accuracyText = currentLocationAccuracy ? ` (${currentLocationAccuracy}m accuracy)` : '';
        statusCallback(`Approximate area${accuracyText} · alerts paused until GPS improves`, 'text-amber-700');
    } else if (latestNearbyStores.length > 0) {
        statusCallback(`${latestNearbyStores.length} matching shop${latestNearbyStores.length === 1 ? '' : 's'} within 500m`, 'text-emerald-700');
    } else {
        statusCallback('Scanning for matching shops within 500m…', 'text-slate-text');
        voiceNotificationAttempts.clear();
    }
}

export function processRadar(lat, lng, statusCallback, scanOptions = {}) {
    pendingRadarScan = {
        lat: Number(lat),
        lng: Number(lng),
        statusCallback,
        session: radarSession,
        scanOptions
    };

    if (!radarScanPromise) {
        radarScanPromise = (async () => {
            while (pendingRadarScan && pendingRadarScan.session === radarSession) {
                const scan = pendingRadarScan;
                pendingRadarScan = null;
                try {
                    await runRadarScan(scan.lat, scan.lng, scan.statusCallback, scan.session, scan.scanOptions);
                } catch (error) {
                    console.warn('Radar scan failed and will retry on the next location update:', error);
                    scan.statusCallback?.('RADAR RETRYING...', 'text-orange-500');
                }
            }
        })().finally(() => {
            radarScanPromise = null;
            if (pendingRadarScan && pendingRadarScan.session === radarSession) {
                processRadar(
                    pendingRadarScan.lat,
                    pendingRadarScan.lng,
                    pendingRadarScan.statusCallback,
                    pendingRadarScan.scanOptions
                );
            }
        });
    }

    return radarScanPromise;
}

function updateDistanceIndicator(store) {
    const indicator = document.getElementById('radar-distance-indicator');
    const text = document.getElementById('radar-distance-text');
    const navigationButton = document.getElementById('radar-nav-btn');

    if (!indicator || !text) return;
    if (!store) {
        indicator.classList.add('hidden');
        indicator.classList.remove('flex');
        if (navigationButton) {
            navigationButton.classList.add('hidden');
            navigationButton.classList.remove('flex');
        }
        return;
    }

    const distance = Number(store.distance);
    const insideRadius = distance <= SEARCH_RADIUS_METERS;
    indicator.classList.remove('hidden');
    indicator.classList.add('flex');
    indicator.classList.toggle('bg-green-600/90', insideRadius);
    indicator.classList.toggle('bg-inverse-surface/80', !insideRadius);
    text.innerText = insideRadius
        ? `Nearby: ${store.name || 'Shop'} (${Math.round(distance)}m)`
        : `Closest: ${store.name || 'Shop'} (${Math.round(distance)}m)`;

    if (navigationButton) {
        navigationButton.classList.remove('hidden');
        navigationButton.classList.add('flex');
        navigationButton.onclick = () => routeToStore(store);
    }
}

function stopTrackingSources() {
    if (geolocationWatchId !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(geolocationWatchId);
        geolocationWatchId = null;
    }
    if (fallbackIntervalId !== null) {
        clearInterval(fallbackIntervalId);
        fallbackIntervalId = null;
    }
    fallbackRequestSession = null;
}

export function toggleTracking(onStatusUpdate, onStart, onError) {
    if (geolocationWatchId !== null || fallbackIntervalId !== null || fallbackRequestSession !== null) {
        stopTrackingSources();
        currentStatusCallback = null;
        radarSession += 1;
        pendingRadarScan = null;
        currentLocationMode = 'none';
        currentLocationAccuracy = null;
        dispatchRadarSnapshot();
        return false;
    }

    if (!navigator.geolocation) {
        onError('Geolocation not supported.');
        return false;
    }

    voiceNotificationAttempts.clear();
    lastDiscoveryNotificationAt.clear();
    knownNearbyStoreKeys.clear();
    radarSession += 1;
    pendingRadarScan = null;
    onStart();
    geolocationWatchId = navigator.geolocation.watchPosition(
        position => {
            const accuracy = Number(position.coords.accuracy);
            const isPrecise = Number.isFinite(accuracy) && accuracy <= 200;
            processRadar(position.coords.latitude, position.coords.longitude, onStatusUpdate, {
                locationMode: isPrecise ? 'precise' : 'approximate',
                accuracy,
                allowProximityAlerts: isPrecise
            });
        },
        error => {
            console.warn('GPS Error', error);
            if (error.code === 1 || error.code === 2) {
                onStatusUpdate('GPS unavailable · showing an approximate area', 'text-amber-700');
                if (geolocationWatchId !== null) {
                    navigator.geolocation.clearWatch(geolocationWatchId);
                    geolocationWatchId = null;
                }
                fallbackRequestSession = radarSession;
                fallbackToIPLocation(onStatusUpdate, radarSession);
                dispatchRadarSnapshot();
            } else {
                onStatusUpdate('GPS timed out · tracking will keep trying', 'text-error');
            }
        },
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 }
    );
    dispatchRadarSnapshot();
    return true;
}

async function fallbackToIPLocation(statusCallback, expectedSession) {
    try {
        const response = await fetch('https://ipapi.co/json/');
        if (!response.ok) throw new Error(`IP location returned ${response.status}`);
        const data = await response.json();
        if (!data.latitude || !data.longitude) throw new Error('No approximate coordinates returned');
        if (expectedSession !== radarSession) return;

        statusCallback('Approximate area · proximity alerts are paused', 'text-amber-700');
        const approximateOptions = {
            locationMode: 'approximate',
            accuracy: null,
            allowProximityAlerts: false
        };
        await processRadar(data.latitude, data.longitude, statusCallback, approximateOptions);
        if (expectedSession !== radarSession) return;
        fallbackRequestSession = null;
        fallbackIntervalId = setInterval(() => {
            processRadar(data.latitude, data.longitude, statusCallback, approximateOptions);
        }, 15000);
        dispatchRadarSnapshot();
    } catch (error) {
        if (expectedSession !== radarSession) return;
        fallbackRequestSession = null;
        console.warn('Approximate location failed:', error);
        statusCallback('Location unavailable · check browser permissions', 'text-error');
        fallbackIntervalId = null;
        dispatchRadarSnapshot();
        window.dispatchEvent(new CustomEvent('radar-tracking-failed', {
            detail: { reason: 'location-unavailable', session: expectedSession }
        }));
    }
}
