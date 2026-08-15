import {
    getRadarSnapshot,
    openNearbyStoreSelector,
    selectRadarStore
} from '../../core/geofenceEngine.js';
import {
    activateVoiceNotifications,
    getVoiceNotificationPreferences,
    isVoiceNotificationSupported,
    setVoiceNotificationsEnabled
} from '../../services/voiceNotificationService.js';
import { initializeMap, recenterMap } from '../mapUI.js';

export function renderMap() {
    const container = document.createElement('div');
    container.className = 'app-page max-w-6xl';

    container.innerHTML = `
        <div class="page-header">
            <div class="min-w-0">
                <p class="eyebrow">Live shopping radar</p>
                <h1 class="page-title">Find shops nearby</h1>
                <p class="page-subtitle hidden sm:block">See matching shops within 500m, choose one, and follow the walking route.</p>
            </div>

            <button id="start-btn" type="button" aria-pressed="false" class="btn-primary w-full sm:w-auto whitespace-nowrap">
                <span class="material-symbols-outlined text-[18px]">my_location</span>
                <span class="radar-live-dot" aria-hidden="true"></span>
                <span>Start live radar</span>
            </button>
        </div>

        <div class="ui-panel px-3 py-2.5 sm:px-4 flex flex-wrap items-center gap-2 sm:gap-3">
            <div class="flex items-center gap-2.5 min-w-[160px] flex-1">
                <span class="status-dot bg-outline-variant" id="tracking-indicator"></span>
                <div class="min-w-0">
                    <p id="status-text" class="font-label-md text-label-md text-slate-text leading-snug">Location is off</p>
                    <p id="location-confidence-label" class="hidden text-[11px] leading-tight text-slate-text mt-0.5"></p>
                </div>
            </div>
            <div id="shop-selection-actions" class="hidden items-center shrink-0">
                <button id="choose-shop-btn" type="button" disabled class="btn-secondary min-h-11 !px-3">
                    <span class="material-symbols-outlined text-[18px]">storefront</span>
                    <span id="choose-shop-label">Choose shop</span>
                </button>
            </div>
            <button id="map-voice-toggle" type="button" aria-pressed="true" class="min-h-11 inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-primary/10 text-primary font-label-md text-label-md transition-colors hover:bg-primary/20 disabled:opacity-50 disabled:cursor-not-allowed shrink-0">
                    <span id="map-voice-icon" class="material-symbols-outlined text-[18px]">record_voice_over</span>
                    <span id="map-voice-label" class="hidden min-[360px]:inline">Voice on</span>
            </button>
        </div>

        <section id="shopping-presence-panel" class="ui-panel p-3 sm:p-4 order-6 sm:order-none" aria-labelledby="shopping-presence-heading" aria-live="polite">
            <div class="flex flex-col sm:flex-row sm:items-center gap-3">
                <div class="flex items-center gap-3 min-w-0 sm:w-52 shrink-0">
                    <span class="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                        <span class="material-symbols-outlined text-[20px]">local_mall</span>
                    </span>
                    <div class="min-w-0">
                        <p id="shopping-presence-heading" class="eyebrow">Room activity</p>
                        <p id="shopping-presence-count" class="text-[13px] font-extrabold text-on-surface truncate">No one shopping</p>
                        <p id="shopping-presence-sync-status" class="hidden text-[10px] font-semibold mt-0.5" role="status"></p>
                    </div>
                </div>
                <p id="shopping-presence-empty" class="flex-1 text-[12px] leading-snug text-slate-text">Start a trip to show your name and profile picture to every room member.</p>
                <ul id="shopping-presence-list" class="hidden flex-1 flex gap-2 overflow-x-auto no-scrollbar" aria-label="Room members shopping now"></ul>
                <button id="shopping-presence-action" type="button" aria-pressed="false" class="min-h-11 px-3 rounded-xl bg-primary-fixed text-primary text-[12px] font-extrabold whitespace-nowrap shrink-0">I'm shopping</button>
            </div>
        </section>

        <div id="radar-distance-indicator" class="radar-nearby-alert hidden order-3" role="status" aria-live="polite">
            <div class="min-w-0 flex flex-1 items-center gap-3">
                <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                    <span class="material-symbols-outlined text-[21px]">radar</span>
                </span>
                <div class="min-w-0">
                    <p class="eyebrow">Nearby</p>
                    <p id="radar-distance-text" class="truncate text-[13px] font-bold text-on-surface">Scanning&hellip;</p>
                </div>
            </div>
            <button id="radar-nav-btn" type="button" class="hidden btn-primary !min-h-10 !px-3 shrink-0 items-center gap-1.5">
                <span class="material-symbols-outlined text-[17px]">route</span>
                <span class="hidden min-[360px]:inline">Route</span>
            </button>
        </div>

        <section id="nearby-shops-panel" class="hidden ui-panel p-3 sm:p-4 order-4" aria-live="polite">
            <div class="flex items-center justify-between gap-3 mb-3">
                <div class="min-w-0">
                    <p class="eyebrow">Nearby choices</p>
                    <p id="selected-shop-label" class="font-body-sm text-body-sm text-slate-text leading-snug break-words">Choose a shop to draw your route.</p>
                </div>
                <span class="material-symbols-outlined text-primary bg-primary/10 rounded-xl p-2 shrink-0">storefront</span>
            </div>
            <div id="nearby-stores-list" class="hidden flex sm:grid sm:grid-cols-2 lg:grid-cols-3 gap-2 overflow-x-auto sm:overflow-visible snap-x snap-mandatory no-scrollbar pb-1 sm:pb-0"></div>
        </section>

        <div class="relative w-full order-5">
            <div id="map-target" class="ui-panel overflow-hidden p-1.5 sm:p-2 h-[clamp(360px,58vh,680px)] relative z-20 transition-opacity duration-500 opacity-100">
                <div class="pointer-events-none absolute inset-0 z-30 flex flex-col p-3 sm:p-4 overflow-hidden">
                    <div class="flex flex-col items-center w-full gap-2">
                        <div id="route-info-badge" class="pointer-events-auto hidden bg-white/95 backdrop-blur-md text-on-surface px-2.5 py-1 sm:px-3 sm:py-1.5 rounded-2xl sm:rounded-full shadow-md flex-wrap items-center justify-center gap-1.5 max-w-full">
                            <span class="material-symbols-outlined text-[16px] text-primary">route</span>
                            <span id="route-info-text" class="font-label-md text-label-md">Calculating...</span>
                            <button id="route-retry-btn" type="button" class="hidden min-h-9 text-primary hover:bg-primary/10 px-2 py-1 rounded-lg font-label-md text-label-md">Retry</button>
                            <button id="route-external-btn" type="button" class="min-h-9 text-primary hover:bg-primary/10 px-2 py-1 rounded-lg font-label-md text-label-md flex items-center gap-1">
                                <span class="material-symbols-outlined text-[14px]">open_in_new</span>
                                Walking
                            </button>
                            <button id="route-clear-btn" type="button" aria-label="Clear selected shop and route" class="w-9 h-9 sm:w-11 sm:h-11 text-slate-text hover:text-error transition-colors rounded-full flex items-center justify-center">
                                <span class="material-symbols-outlined text-[16px]">close</span>
                            </button>
                        </div>
                    </div>
                    <button id="map-recenter-btn" type="button" aria-label="Recenter map on my location" class="pointer-events-auto mt-auto self-start w-11 h-11 rounded-full bg-white text-primary shadow-md flex items-center justify-center hover:bg-primary-fixed transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
                        <span class="material-symbols-outlined">my_location</span>
                    </button>
                </div>
            </div>
        </div>

        <section class="ui-panel overflow-hidden order-6">
            <div class="px-4 py-3 border-b border-outline-variant/25 flex justify-between items-center">
                <div>
                    <p class="eyebrow">Shopping matches</p>
                    <h2 class="font-headline-sm text-headline-sm text-on-surface">Active radar list</h2>
                </div>
                <span id="map-cart-count" class="status-pill bg-primary-container text-on-primary-container">0</span>
            </div>
            <div class="p-2 max-h-56 overflow-y-auto scrollbar-hide">
                <ul id="map-grocery-list" class="grid sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    <li class="text-center p-4 text-slate-text font-body-sm text-body-sm sm:col-span-2 lg:col-span-3">Add an item to start matching shops.</li>
                </ul>
            </div>
        </section>
    `;

    bindVoiceControls(container);
    bindRadarControls(container);
    bindLiveRadarControl(container);

    setTimeout(() => {
        if (!container.isConnected || window.location.hash !== '#map') return;
        const mapTarget = container.querySelector('#map-target');
        const persistentMap = document.getElementById('persistent-map-wrapper');
        if (mapTarget && persistentMap) {
            persistentMap.classList.remove('hidden');
            mapTarget.appendChild(persistentMap);
            initializeMap();
            window.mapInstance?.invalidateSize();
        }

    }, 50);

    return container;
}

function bindLiveRadarControl(container) {
    const startButton = container.querySelector('#start-btn');
    if (!startButton) return;
    // main.js mounts the router only after this bridge is defined. Bind while
    // the view is being constructed so its very first interactive frame works.
    if (typeof window.setupGPSButton !== 'function') {
        startButton.disabled = true;
        startButton.setAttribute('aria-label', 'Live radar is still loading');
        return;
    }
    window.setupGPSButton(
        startButton,
        container.querySelector('#status-text'),
        container.querySelector('#tracking-indicator')
    );
    startButton.dataset.radarControlBound = 'true';
}

function bindVoiceControls(container) {
    const toggle = container.querySelector('#map-voice-toggle');
    const icon = container.querySelector('#map-voice-icon');
    const label = container.querySelector('#map-voice-label');

    const refresh = () => {
        const supported = isVoiceNotificationSupported();
        const { enabled } = getVoiceNotificationPreferences();
        const active = supported && enabled;

        toggle.disabled = !supported;
        toggle.setAttribute('aria-pressed', String(active));
        toggle.setAttribute('aria-label', supported
            ? `${active ? 'Turn off' : 'Turn on'} voice notifications`
            : 'Voice notifications are unavailable');
        icon.innerText = active ? 'record_voice_over' : 'voice_over_off';
        label.innerText = supported ? `Voice ${active ? 'On' : 'Off'}` : 'Unavailable';
        toggle.classList.toggle('bg-primary/10', active);
        toggle.classList.toggle('text-primary', active);
        toggle.classList.toggle('bg-surface-container-high', !active);
        toggle.classList.toggle('text-slate-text', !active);
    };

    toggle.addEventListener('click', () => {
        if (!isVoiceNotificationSupported()) return;
        const nextEnabled = setVoiceNotificationsEnabled(!getVoiceNotificationPreferences().enabled);
        if (nextEnabled) activateVoiceNotifications();
        refresh();
    });

    if (window._geoGoVoicePreferenceListener) {
        window.removeEventListener('voice-notification-preferences-changed', window._geoGoVoicePreferenceListener);
    }
    window._geoGoVoicePreferenceListener = refresh;
    window.addEventListener('voice-notification-preferences-changed', refresh);
    refresh();
}

function bindRadarControls(container) {
    const chooseButton = container.querySelector('#choose-shop-btn');
    const chooseLabel = container.querySelector('#choose-shop-label');
    const selectionActions = container.querySelector('#shop-selection-actions');
    const selectedLabel = container.querySelector('#selected-shop-label');
    const nearbyPanel = container.querySelector('#nearby-shops-panel');
    const nearbyList = container.querySelector('#nearby-stores-list');
    const recenterButton = container.querySelector('#map-recenter-btn');
    const confidenceLabel = container.querySelector('#location-confidence-label');

    const refresh = event => {
        const snapshot = event?.detail || getRadarSnapshot();
        const stores = snapshot.nearbyStores || [];
        const selectedStore = snapshot.selectedStore;

        chooseButton.disabled = stores.length === 0;
        chooseLabel.textContent = selectedStore ? `Change Shop (${stores.length})` : `Choose Shop (${stores.length})`;
        selectionActions.classList.toggle('hidden', stores.length === 0);
        selectionActions.classList.toggle('flex', stores.length > 0);
        nearbyPanel.classList.toggle('hidden', stores.length === 0);
        recenterButton.disabled = !snapshot.locationReady;
        // Escapes keep these symbols stable in Windows editors that are not
        // configured for UTF-8.
        selectedLabel.textContent = selectedStore
            ? `Selected: ${selectedStore.name || 'Shop'} \u00b7 ${Math.round(selectedStore.distance)}m away`
            : (stores.length
                ? `${stores.length} matching shop${stores.length === 1 ? '' : 's'} found. Choose one below or on the map.`
                : (snapshot.tracking ? 'Scanning the 500m area for matching shops\u2026' : 'Start tracking to discover shops within 500m.'));

        if (snapshot.locationMode === 'approximate') {
            confidenceLabel.textContent = snapshot.locationAccuracy
                ? `Accuracy about ${snapshot.locationAccuracy}m \u00b7 alerts paused`
                : 'Approximate area \u00b7 alerts paused';
            confidenceLabel.classList.remove('hidden');
        } else if (snapshot.locationMode === 'precise' && snapshot.locationAccuracy) {
            confidenceLabel.textContent = `GPS accuracy about ${snapshot.locationAccuracy}m`;
            confidenceLabel.classList.remove('hidden');
        } else {
            confidenceLabel.classList.add('hidden');
            confidenceLabel.textContent = '';
        }

        nearbyList.replaceChildren();
        nearbyList.classList.toggle('hidden', stores.length === 0);
        stores.slice(0, 6).forEach((store, index) => {
            const button = document.createElement('button');
            const topRow = document.createElement('span');
            const name = document.createElement('span');
            const badge = document.createElement('span');
            const details = document.createElement('span');
            const selected = selectedStore && selectedStore.name === store.name
                && Number(selectedStore.lat) === Number(store.lat)
                && Number(selectedStore.lon) === Number(store.lon);

            button.type = 'button';
            button.className = `min-w-[220px] min-h-11 sm:min-w-0 snap-start text-left p-2.5 rounded-2xl transition-all active:scale-95 ${selected ? 'bg-primary-fixed ring-1 ring-primary/20' : 'bg-surface-container-low hover:bg-primary-fixed/55'}`;
            button.setAttribute('aria-pressed', String(Boolean(selected)));
            button.dataset.selected = selected ? 'true' : 'false';
            topRow.className = 'flex items-center justify-between gap-1.5 min-w-0';
            name.className = 'font-body-md text-body-md text-on-surface font-semibold truncate flex-1 min-w-0';
            badge.className = `text-[10px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded-full shrink-0 flex items-center gap-0.5 ${selected ? 'bg-primary text-white' : 'bg-surface-container-high text-slate-text'}`;
            details.className = 'block mt-0.5 font-body-sm text-[12px] text-slate-text truncate';
            name.textContent = store.name || 'Nearby shop';
            
            if (selected) {
                badge.innerHTML = '<span class="material-symbols-outlined text-[12px]">check</span>Selected';
            } else {
                badge.textContent = index === 0 ? 'Closest' : `${index + 1}`;
            }

            details.textContent = `${Math.round(store.distance)}m \u00b7 ${store.buyableCount || 0} matching item${store.buyableCount === 1 ? '' : 's'}`;
            topRow.append(name, badge);
            button.append(topRow, details);
            button.addEventListener('click', () => selectRadarStore(store));
            nearbyList.appendChild(button);
        });
    };

    chooseButton.addEventListener('click', () => openNearbyStoreSelector());
    recenterButton.addEventListener('click', () => recenterMap());

    if (window._geoGoRadarStoresListener) {
        window.removeEventListener('radar-stores-updated', window._geoGoRadarStoresListener);
    }
    window._geoGoRadarStoresListener = refresh;
    window.addEventListener('radar-stores-updated', refresh);
    refresh();
}
