export function calculateDistance(lat1, lon1, lat2, lon2) {
    const earthRadiusMeters = 6371e3;
    const toRadians = value => Number(value) * Math.PI / 180;
    const latitude1 = toRadians(lat1);
    const latitude2 = toRadians(lat2);
    const latitudeDelta = toRadians(Number(lat2) - Number(lat1));
    const longitudeDelta = toRadians(Number(lon2) - Number(lon1));
    const a = Math.sin(latitudeDelta / 2) ** 2
        + Math.cos(latitude1) * Math.cos(latitude2) * Math.sin(longitudeDelta / 2) ** 2;
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return earthRadiusMeters * c;
}

export function getStoreKey(store) {
    const name = String(store?.name || 'unknown-store').trim().toLowerCase();
    const lat = Number(store?.lat);
    const lon = Number(store?.lon);
    const safeLat = Number.isFinite(lat) ? lat.toFixed(5) : 'unknown-lat';
    const safeLon = Number.isFinite(lon) ? lon.toFixed(5) : 'unknown-lon';

    // Five decimals are precise enough to distinguish storefronts while
    // collapsing duplicate node/way results for the same mapped location.
    return `${name}:${safeLat},${safeLon}`;
}

export function dedupeAndSortStores(stores = []) {
    const uniqueStores = new Map();

    stores.forEach(store => {
        if (!store || !Number.isFinite(Number(store.lat)) || !Number.isFinite(Number(store.lon))) return;

        const key = getStoreKey(store);
        const existing = uniqueStores.get(key);
        // Keep the nearest duplicate because distance drives both entry alerts
        // and the order presented to the shopper.
        if (!existing || Number(store.distance) < Number(existing.distance)) {
            uniqueStores.set(key, store);
        }
    });

    return [...uniqueStores.values()].sort((a, b) => Number(a.distance) - Number(b.distance));
}

export function getStoresWithinRadius(stores = [], radiusMeters) {
    return stores.filter(store => Number(store.distance) <= Number(radiusMeters));
}
