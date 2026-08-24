import { renderDashboard } from './views/dashboard.js';
import { renderNetwork } from './views/network.js';
import { renderCart } from './views/cart.js';
import { renderMap } from './views/mapView.js';
import { renderAnalytics } from './views/analytics.js';

export function initRouter() {
    window.addEventListener('hashchange', handleRoute);

    // Initial load
    if (!window.location.hash) {
        window.location.hash = '#dashboard';
    } else {
        handleRoute();
    }
}

function handleRoute() {
    const hash = window.location.hash || '#dashboard';
    const requestedTab = hash.replace('#', '');
    // Keep arbitrary hashes from selecting renderers or leaving navigation out of sync.
    const knownTabs = new Set(['dashboard', 'cart', 'map', 'network', 'analytics']);
    const tabName = knownTabs.has(requestedTab) ? requestedTab : 'dashboard';
    if (tabName !== requestedTab) window.history.replaceState(null, '', '#dashboard');
    
    updateActiveNav(tabName);
    
    const routerView = document.getElementById('app-router-view');
    
    // Rescue persistent map container if it's currently inside the router view
    const persistentMap = document.getElementById('persistent-map-wrapper');
    if (persistentMap && persistentMap.closest('#app-router-view')) {
        document.body.appendChild(persistentMap);
        persistentMap.classList.add('hidden');
    }
    
    // Each renderer owns one disposable route subtree; persistent map DOM is rescued above.
    routerView.innerHTML = '';
    
    let viewElement;
    
    switch (tabName) {
        case 'dashboard':
            viewElement = renderDashboard();
            break;
        case 'cart':
            viewElement = renderCart();
            break;
        case 'map':
            viewElement = renderMap();
            break;
        case 'network':
            viewElement = renderNetwork();
            break;
        case 'analytics':
            viewElement = renderAnalytics();
            break;
        default:
            viewElement = renderDashboard();
    }
    
    if (viewElement) {
        routerView.appendChild(viewElement);
    }
    
    // Later route mounts can render their live room state immediately. Keep a
    // one-shot fallback only for the initial module startup, before main.js has
    // exposed the refresh bridge.
    if (window.refreshDynamicUI) {
        window.refreshDynamicUI();
    } else {
        setTimeout(() => window.refreshDynamicUI?.(), 50);
    }
}

function updateActiveNav(activeTab) {
    // Desktop and mobile controls are separate nodes but expose one selected route.
    document.querySelectorAll('.nav-link').forEach(link => {
        const isSelected = link.getAttribute('data-tab') === activeTab;
        link.classList.toggle('is-active', isSelected);
        if (isSelected) {
            link.classList.add('text-primary', 'font-bold');
            link.classList.remove('text-on-surface-variant');
            
            const icon = link.querySelector('.material-symbols-outlined');
            if (icon) icon.style.fontVariationSettings = "'FILL' 1";
        } else {
            link.classList.remove('text-primary', 'font-bold');
            link.classList.add('text-on-surface-variant');
            
            const icon = link.querySelector('.material-symbols-outlined');
            if (icon) icon.style.fontVariationSettings = "'FILL' 0";
        }
    });

    document.querySelectorAll('.nav-link-mobile').forEach(link => {
        const isSelected = link.getAttribute('data-tab') === activeTab;
        link.classList.toggle('is-active', isSelected);
        if (isSelected) {
            link.classList.add('bg-primary-container', 'text-on-primary-container');
            link.classList.remove('text-slate-text');
            
            const icon = link.querySelector('.material-symbols-outlined');
            if (icon) icon.style.fontVariationSettings = "'FILL' 1";
        } else {
            link.classList.remove('bg-primary-container', 'text-on-primary-container');
            link.classList.add('text-slate-text');
            
            const icon = link.querySelector('.material-symbols-outlined');
            if (icon) icon.style.fontVariationSettings = "'FILL' 0";
        }
    });
}
