import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { SEARCH_RADIUS_METERS } from '../config/constants.js';
import { calculateDistance, getStoreKey } from '../core/radarUtils.js';

// Leaflet state outlives route DOM; the router reparents its persistent container.
let map = null;
let userMarker = null;
let geofenceCircle = null;
let storeLayerGroup = null;
let routePolyline = null;
let routeRequestController = null;
let routeRequestSequence = 0;
let routeClearHandler = null;
let lastUserLocation = null;
let lastRouteRequest = null;
let followUser = true;
const DEFAULT_MAP_CENTER = [6.9271, 79.8612];

function createUserIcon() {
    return L.divIcon({
        className: 'user-marker',
        html: '<div style="width:20px;height:20px;background:#007AFF;border-radius:50%;border:4px solid #FFF;box-shadow:0 0 10px rgba(0,122,255,.4)"></div>',
        iconSize: [20, 20],
        iconAnchor: [10, 10]
    });
}

function createStoreIcon(selected = false) {
    return L.divIcon({
        className: 'store-marker',
        html: `<div style="width:${selected ? 34 : 28}px;height:${selected ? 34 : 28}px;background:${selected ? '#493ee5' : '#ffffff'};color:${selected ? '#ffffff' : '#493ee5'};border:3px solid #493ee5;border-radius:50% 50% 50% 0;transform:rotate(-45deg);display:flex;align-items:center;justify-content:center;box-shadow:0 4px 14px rgba(73,62,229,.3)"><span class="material-symbols-outlined" style="font-size:${selected ? 19 : 16}px;transform:rotate(45deg)">storefront</span></div>`,
        iconSize: [selected ? 34 : 28, selected ? 34 : 28],
        iconAnchor: [selected ? 17 : 14, selected ? 34 : 28]
    });
}

function createMap(lat, lng, zoom) {
    const mapElement = document.getElementById('leaflet-map');
    if (!mapElement) return false;

    map = L.map(mapElement, {
            zoomControl: true,
            dragging: true,
            touchZoom: true,
            scrollWheelZoom: true,
            doubleClickZoom: true
    }).setView([lat, lng], zoom);
    window.mapInstance = map;
    L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=cb1_2cx4_1_cd58903389ae728cb9df364d', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap &copy; CARTO'
    }).addTo(map);
    storeLayerGroup = L.layerGroup().addTo(map);

    map.on('dragstart zoomstart', () => {
        // Respect a viewport the user positioned until they explicitly recenter.
        followUser = false;
    });
    return true;
}

export function initializeMap() {
    if (!map && !createMap(DEFAULT_MAP_CENTER[0], DEFAULT_MAP_CENTER[1], 13)) return false;
    requestAnimationFrame(() => map?.invalidateSize());
    return true;
}

export function updateMap(lat, lng, { forceRecenter = false } = {}) {
    const numericLat = Number(lat);
    const numericLng = Number(lng);
    if (!Number.isFinite(numericLat) || !Number.isFinite(numericLng)) return false;

    const firstUserFix = lastUserLocation === null;
    lastUserLocation = { lat: numericLat, lng: numericLng };
    if (!map && !createMap(numericLat, numericLng, 16)) return false;

    if (!userMarker) {
        userMarker = L.marker([numericLat, numericLng], { icon: createUserIcon(), zIndexOffset: 1000 }).addTo(map);
        geofenceCircle = L.circle([numericLat, numericLng], {
            color: '#007AFF',
            weight: 2,
            fillColor: '#007AFF',
            fillOpacity: 0.08,
            radius: SEARCH_RADIUS_METERS
        }).addTo(map);
    } else {
        userMarker.setLatLng([numericLat, numericLng]);
        geofenceCircle.setLatLng([numericLat, numericLng]);
    }

    if (firstUserFix || forceRecenter || (followUser && !routePolyline)) {
        followUser = true;
        map.setView([numericLat, numericLng], Math.max(map.getZoom(), 16));
    }
    requestAnimationFrame(() => map?.invalidateSize());
    return true;
}

export function recenterMap() {
    if (!map || !lastUserLocation) return false;
    followUser = true;
    map.setView([lastUserLocation.lat, lastUserLocation.lng], Math.max(map.getZoom(), 16));
    return true;
}

export function showMapMarkers(stores, onStoreSelect, { selectedStoreId = null } = {}) {
    if (!storeLayerGroup) return;
    // Rebuild one owned layer so removed stores and selection styling cannot go stale.
    storeLayerGroup.clearLayers();

    stores.forEach(store => {
        const isSelected = getStoreKey(store) === selectedStoreId;
        const marker = L.marker([store.lat, store.lon], {
            icon: createStoreIcon(isSelected),
            keyboard: true,
            title: `${store.name || 'Nearby shop'}, ${Math.round(store.distance)} meters away`
        }).addTo(storeLayerGroup);

        const tooltip = document.createElement('div');
        const name = document.createElement('strong');
        const details = document.createElement('div');
        name.textContent = store.name || 'Nearby shop';
        details.textContent = `${Math.round(store.distance)}m away · ${store.buyableCount || 0} matching items`;
        tooltip.append(name, details);
        marker.bindTooltip(tooltip, { direction: 'top', offset: [0, -22] });

        if (typeof onStoreSelect === 'function') {
            marker.on('click', () => onStoreSelect(store));
        }
    });
}

export function revealMapContainer() {
    const mapContainer = document.getElementById('persistent-map-wrapper');
    if (!mapContainer) return;

    mapContainer.classList.remove('hidden');
    setTimeout(() => {
        // Leaflet must measure only after the persistent container is visible and laid out.
        mapContainer.classList.remove('opacity-0');
        initializeMap();
        if (map) {
            map.invalidateSize();
            recenterMap();
        }
    }, 50);
}

export function setRouteClearHandler(handler) {
    routeClearHandler = typeof handler === 'function' ? handler : null;
}

function updateRouteBadge(message, { error = false, loading = false } = {}) {
    const badge = document.getElementById('route-info-badge');
    const text = document.getElementById('route-info-text');
    const retryButton = document.getElementById('route-retry-btn');
    const externalButton = document.getElementById('route-external-btn');

    if (!badge || !text) return;
    text.innerText = message;
    text.classList.toggle('text-error', error);
    badge.classList.remove('hidden');
    badge.classList.add('flex');
    if (retryButton) retryButton.classList.toggle('hidden', !error);
    if (externalButton) externalButton.classList.toggle('hidden', loading);
}

function bindRouteControls() {
    const clearButton = document.getElementById('route-clear-btn');
    const retryButton = document.getElementById('route-retry-btn');
    const externalButton = document.getElementById('route-external-btn');

    if (clearButton) clearButton.onclick = () => clearRoute({ fromUser: true });
    if (retryButton) retryButton.onclick = () => retryLastRoute();
    if (externalButton) externalButton.onclick = () => openExternalDirections();
}

function replaceRoutePolyline(coordinates, { fallback = false, fitRoute = true } = {}) {
    const newPolyline = L.polyline(coordinates, {
        color: fallback ? '#f59e0b' : '#635bff',
        weight: 4,
        opacity: 0.7,
        dashArray: fallback ? '6, 10' : null,
        lineJoin: 'round'
    }).addTo(map);

    if (routePolyline) map.removeLayer(routePolyline);
    routePolyline = newPolyline;
    followUser = false;
    if (fitRoute) map.fitBounds(routePolyline.getBounds(), { padding: [50, 50] });
}

function showDirectFallback(startLat, startLng, endLat, endLng, fitRoute) {
    const directDistance = calculateDistance(startLat, startLng, endLat, endLng);
    const walkingMinutes = Math.max(1, Math.round((directDistance / 1000) / 4.8 * 60));
    replaceRoutePolyline([[startLat, startLng], [endLat, endLng]], { fallback: true, fitRoute });
    updateRouteBadge(`${(directDistance / 1000).toFixed(1)} km · ~${walkingMinutes} min direct guide`, { error: true });
    bindRouteControls();

    return { success: true, fallback: true, distance: directDistance, duration: walkingMinutes * 60 };
}

export async function drawRoute(startLat, startLng, endLat, endLng, options = {}) {
    if (!map) return { success: false, reason: 'map-not-ready' };

    // Abort old work and sequence responses so a late request cannot replace a newer route.
    const requestId = ++routeRequestSequence;
    if (routeRequestController) routeRequestController.abort();
    routeRequestController = new AbortController();
    const timeoutId = setTimeout(() => routeRequestController?.abort(), 12000);
    const fitRoute = options.fitRoute !== false;
    lastRouteRequest = { startLat, startLng, endLat, endLng, options: { ...options } };
    updateRouteBadge(`Calculating route to ${options.storeName || 'shop'}...`, { loading: true });
    bindRouteControls();

    try {
        // The public OSRM demo is a road router. Google Maps walking directions
        // remain available from the route badge for true pedestrian guidance.
        const response = await fetch(
            `https://router.project-osrm.org/route/v1/driving/${startLng},${startLat};${endLng},${endLat}?overview=full&geometries=geojson`,
            { signal: routeRequestController.signal }
        );
        if (!response.ok) throw new Error(`Route service returned ${response.status}`);
        const data = await response.json();
        if (requestId !== routeRequestSequence) return { success: false, reason: 'superseded' };
        if (data.code !== 'Ok' || !data.routes?.[0]) throw new Error(data.message || 'No route found');

        const route = data.routes[0];
        const coordinates = route.geometry.coordinates.map(coordinate => [coordinate[1], coordinate[0]]);
        replaceRoutePolyline(coordinates, { fitRoute });
        updateRouteBadge(`${(route.distance / 1000).toFixed(1)} km · ~${Math.max(1, Math.round(route.duration / 60))} min road route`);
        bindRouteControls();
        return { success: true, fallback: false, distance: route.distance, duration: route.duration };
    } catch (error) {
        if (requestId !== routeRequestSequence) return { success: false, reason: 'superseded' };
        console.warn('Route service unavailable, using direct guide:', error);
        return showDirectFallback(startLat, startLng, endLat, endLng, fitRoute);
    } finally {
        clearTimeout(timeoutId);
        if (requestId === routeRequestSequence) routeRequestController = null;
    }
}

export function retryLastRoute() {
    if (!lastRouteRequest) return Promise.resolve({ success: false, reason: 'no-route' });
    return drawRoute(
        lastRouteRequest.startLat,
        lastRouteRequest.startLng,
        lastRouteRequest.endLat,
        lastRouteRequest.endLng,
        lastRouteRequest.options
    );
}

export function openExternalDirections() {
    if (!lastRouteRequest) return false;
    const { endLat, endLng } = lastRouteRequest;
    const url = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${endLat},${endLng}`)}&travelmode=walking`;
    window.open(url, '_blank', 'noopener,noreferrer');
    return true;
}

export function clearRoute({ fromUser = false } = {}) {
    // Advancing the sequence also invalidates a response that wins the abort race.
    routeRequestSequence += 1;
    if (routeRequestController) {
        routeRequestController.abort();
        routeRequestController = null;
    }
    if (routePolyline && map) map.removeLayer(routePolyline);
    routePolyline = null;
    lastRouteRequest = null;
    followUser = true;

    const badge = document.getElementById('route-info-badge');
    if (badge) {
        badge.classList.add('hidden');
        badge.classList.remove('flex');
    }
    // Notify selection state only for an explicit UI clear, avoiding update loops.
    if (fromUser && routeClearHandler) routeClearHandler();
}
