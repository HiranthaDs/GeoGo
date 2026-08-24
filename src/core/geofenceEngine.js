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
import {
    ensureLargeAreaCache,
    getLocalMapCache,
    isMapCacheFresh
} from '../services/mapCacheService.js';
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
import { ProximityAlertTracker } from './proximityAlertTracker.js';

export { calculateDistance } from './radarUtils.js';

const DISCOVERY_REPEAT_COOLDOWN_MS = 5 * 60 * 1000;
const SYSTEM_NOTIFICATION_TTL_MS = 60 * 1000;
const proximityAlertTracker = new ProximityAlertTracker({
    entryRadiusMeters: SEARCH_RADIUS_METERS,
    exitRadiusMeters: SEARCH_RADIUS_METERS + 50,
    cooldownMs: DISCOVERY_REPEAT_COOLDOWN_MS
});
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
// Guarded IP and cache callbacks ignore work from an older tracking session.
let radarSession = 0;
let pendingSystemNotification = null;
let systemNotificationSequence = 0;
const systemNotificationDeliveries = new Map();
let notificationServiceWorkerRegistration = null;
let currentLocationMode = 'none';
let currentLocationAccuracy = null;
let currentAllowProximityAlerts = false;
let isRadarScanning = false;
let pendingCacheRefresh = null;
let cacheRefreshWorker = null;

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

function deliverSystemNotification(notification) {
    if (!notification || pendingSystemNotification?.id !== notification.id) {
        return Promise.resolve(false);
    }
    if (Date.now() - notification.createdAt > SYSTEM_NOTIFICATION_TTL_MS) {
        pendingSystemNotification = null;
        return Promise.resolve(false);
    }
    if (systemNotificationDeliveries.has(notification.id)) {
        // Permission and service-worker readiness can trigger the same flush;
        // share its promise so one discovery produces one system notification.
        return systemNotificationDeliveries.get(notification.id);
    }

    const delivery = sendSystemNotification(notification.title, notification.options)
        .then(delivered => {
            if (delivered && pendingSystemNotification?.id === notification.id) {
                pendingSystemNotification = null;
            }
            return delivered;
        })
        .finally(() => {
            systemNotificationDeliveries.delete(notification.id);
        });
    systemNotificationDeliveries.set(notification.id, delivery);
    return delivery;
}

function queueSystemNotification(title, options) {
    const notification = {
        id: ++systemNotificationSequence,
        title,
        options,
        createdAt: Date.now()
    };
    pendingSystemNotification = notification;
    void deliverSystemNotification(notification);
    return notification.id;
}

function flushPendingSystemNotification() {
    if (!pendingSystemNotification || !("Notification" in window)) return false;
    if (Notification.permission === 'denied') {
        pendingSystemNotification = null;
        return false;
    }
    if (Notification.permission !== 'granted') return false;

    void deliverSystemNotification(pendingSystemNotification);
    return true;
}

function prepareSystemNotificationDelivery() {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;

    Promise.resolve(navigator.serviceWorker.ready)
        .then(registration => {
            if (!registration?.showNotification) return;
            notificationServiceWorkerRegistration = registration;
            flushPendingSystemNotification();
        })
        .catch(error => {
            console.warn('Notification service worker is not ready:', error);
        });
    return true;
}

if (typeof window !== 'undefined') {
    window.addEventListener('notification-permission-granted', () => {
        prepareSystemNotificationDelivery();
        flushPendingSystemNotification();
    });
    prepareSystemNotificationDelivery();
}

function notifyNewNearbyStores(newlyEnteredStores) {
    if (!newlyEnteredStores.length) return false;

    const primaryStore = newlyEnteredStores[0];
    const additionalShopCount = Math.max(0, latestNearbyStores.length - 1);
    announceShopFound(primaryStore, additionalShopCount);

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
        isScanning: isRadarScanning,
        locationReady: currentLat !== null && currentLng !== null,
        locationMode: currentLocationMode,
        locationAccuracy: currentLocationAccuracy,
        proximityAlertsEnabled: currentAllowProximityAlerts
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
        allowProximityAlerts: currentAllowProximityAlerts
    });
    return true;
}

export async function sendSystemNotification(title, options) {
    if (!("Notification" in window) || Notification.permission !== 'granted') return false;

    if (notificationServiceWorkerRegistration?.showNotification) {
        try {
            await notificationServiceWorkerRegistration.showNotification(title, options);
            return true;
        } catch (error) {
            notificationServiceWorkerRegistration = null;
            console.warn('Service-worker notification failed; trying foreground delivery:', error);
        }
    }

    try {
        new Notification(title, options);
        return true;
    } catch (error) {
        // Mobile browsers commonly require service-worker delivery. Keep the
        // alert pending and flush it as soon as the worker becomes active.
        prepareSystemNotificationDelivery();
        return false;
    }
}

function evaluateAndRenderStores(allowProximityAlerts, statusCallback) {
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
    // Feed the tracker the full distance set so it can observe stores crossing
    // the wider exit boundary even after they leave the visible 500 m list.
    const newlyEnteredStores = proximityAlertTracker.update(allMatchedStores, {
        alertsEnabled: allowProximityAlerts && activeItems.length > 0,
        accuracy: currentLocationAccuracy
    });

    if (newlyEnteredStores.length > 0) {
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
        // Route recalculation is much more expensive than distance updates, so
        // refresh it only after meaningful movement.
        if (distanceMoved > 20) {
            const routeUpdateLocation = { lat: currentLat, lng: currentLng };
            lastRouteUpdateLocation = routeUpdateLocation;
            void drawRoute(
                currentLat,
                currentLng,
                selectedStore.lat,
                selectedStore.lon,
                { storeName: selectedStore.name || 'Selected shop', fitRoute: false }
            ).then(routeResult => {
                if (!routeResult.success && lastRouteUpdateLocation === routeUpdateLocation) {
                    lastRouteUpdateLocation = null;
                }
            }).catch(error => {
                if (lastRouteUpdateLocation === routeUpdateLocation) lastRouteUpdateLocation = null;
                console.warn('Unable to refresh the selected shop route:', error);
            });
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

    if (typeof statusCallback === 'function') {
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
        } else if (isRadarScanning) {
            statusCallback('Searching for matching shops within 500m…', 'text-slate-text');
        } else {
            statusCallback('No matching shops found within 500m', 'text-slate-text');
        }
    }
}

function setRadarScanning(scanning) {
    const nextValue = Boolean(scanning);
    if (isRadarScanning === nextValue) return;
    isRadarScanning = nextValue;
    dispatchRadarSnapshot();
}

function scheduleCacheRefresh(lat, lng, statusCallback, session) {
    // Keep at most one network worker and replace queued coordinates with the
    // newest fix; intermediate GPS points provide no additional cache coverage.
    pendingCacheRefresh = { lat, lng, statusCallback, session };
    if (cacheRefreshWorker) return cacheRefreshWorker;

    cacheRefreshWorker = (async () => {
        while (pendingCacheRefresh) {
            const refresh = pendingCacheRefresh;
            pendingCacheRefresh = null;
            if (refresh.session !== radarSession) continue;
            if (isMapCacheFresh(refresh.lat, refresh.lng)) continue;

            setRadarScanning(true);
            let refreshed = false;
            try {
                refreshed = await ensureLargeAreaCache(refresh.lat, refresh.lng, refresh.statusCallback);
            } catch (error) {
                console.warn('Shop cache refresh failed:', error);
            }

            if (refresh.session !== radarSession) continue;

            // The cache request may have taken several seconds. Always evaluate
            // its result against the newest GPS fix, never the old request fix.
            if (currentLat !== null && currentLng !== null) {
                runRadarScan(currentLat, currentLng, currentStatusCallback, radarSession, {
                    locationMode: currentLocationMode,
                    accuracy: currentLocationAccuracy,
                    allowProximityAlerts: currentAllowProximityAlerts,
                    refreshCache: false
                });
            }

            // Do not loop through failed public API requests without a new GPS
            // update. A later fix will schedule the next safe retry.
            if (!refreshed) {
                pendingCacheRefresh = null;
                break;
            }
        }
    })().finally(() => {
        cacheRefreshWorker = null;
        setRadarScanning(false);
        if (currentLat !== null && currentLng !== null && currentStatusCallback) {
            evaluateAndRenderStores(currentAllowProximityAlerts, currentStatusCallback);
        }
        if (pendingCacheRefresh) {
            const refresh = pendingCacheRefresh;
            pendingCacheRefresh = null;
            scheduleCacheRefresh(refresh.lat, refresh.lng, refresh.statusCallback, refresh.session);
        }
    });

    return cacheRefreshWorker;
}

function runRadarScan(lat, lng, statusCallback, session, scanOptions = {}) {
    if (session !== radarSession) return false;
    const numericLat = Number(lat);
    const numericLng = Number(lng);
    if (!Number.isFinite(numericLat) || !Number.isFinite(numericLng)) return false;

    currentLat = numericLat;
    currentLng = numericLng;
    currentStatusCallback = statusCallback;
    currentLocationMode = scanOptions.locationMode || 'precise';
    currentLocationAccuracy = Number.isFinite(Number(scanOptions.accuracy))
        ? Math.max(0, Math.round(Number(scanOptions.accuracy)))
        : null;
    currentAllowProximityAlerts = scanOptions.allowProximityAlerts !== false;

    try {
        updateMap(currentLat, currentLng, { forceRecenter: true });
    } catch (error) {
        console.warn('Map rendering unavailable; radar will continue:', error);
    }

    // Detection runs before any network work. This keeps every GPS fix on the
    // immediate path even when Overpass or route services are slow.
    evaluateAndRenderStores(currentAllowProximityAlerts, statusCallback);

    if (scanOptions.refreshCache !== false) {
        scheduleCacheRefresh(currentLat, currentLng, statusCallback, session);
    }
    return true;
}

export function processRadar(lat, lng, statusCallback, scanOptions = {}) {
    try {
        const processed = runRadarScan(lat, lng, statusCallback, radarSession, scanOptions);
        return Promise.resolve(processed);
    } catch (error) {
        console.warn('Radar scan failed and will retry on the next location update:', error);
        statusCallback?.('RADAR RETRYING...', 'text-orange-500');
        return Promise.resolve(false);
    }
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
        pendingCacheRefresh = null;
        proximityAlertTracker.reset();
        currentLocationMode = 'none';
        currentLocationAccuracy = null;
        currentAllowProximityAlerts = false;
        setRadarScanning(false);
        dispatchRadarSnapshot();
        return false;
    }

    if (!navigator.geolocation) {
        onError('Geolocation not supported.');
        return false;
    }

    // Re-arm entry detection, but preserve cooldown timestamps so toggling the
    // radar cannot spam the same shop alert.
    proximityAlertTracker.reset();
    radarSession += 1;
    pendingCacheRefresh = null;
    prepareSystemNotificationDelivery();
    onStart();
    geolocationWatchId = navigator.geolocation.watchPosition(
        position => {
            const accuracy = Number(position.coords.accuracy);
            const isPrecise = Number.isFinite(accuracy) && accuracy <= 200;
            processRadar(position.coords.latitude, position.coords.longitude, onStatusUpdate, {
                locationMode: isPrecise ? 'precise' : 'approximate',
                accuracy,
                // Coarser GPS fixes use the tracker's conservative
                // distance+accuracy check instead of pausing every alert.
                allowProximityAlerts: Number.isFinite(accuracy)
            });
        },
        error => {
            console.warn('GPS Error', error);
            if (error.code === 1) {
                onStatusUpdate('GPS unavailable · showing an approximate area', 'text-amber-700');
                if (geolocationWatchId !== null) {
                    navigator.geolocation.clearWatch(geolocationWatchId);
                    geolocationWatchId = null;
                }
                fallbackRequestSession = radarSession;
                fallbackToIPLocation(onStatusUpdate, radarSession);
                dispatchRadarSnapshot();
            } else if (error.code === 2) {
                // POSITION_UNAVAILABLE is normally transient. Keep watching so
                // the next GPS fix can still produce a proximity alert.
                onStatusUpdate('GPS signal unavailable; tracking is still trying', 'text-amber-700');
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
