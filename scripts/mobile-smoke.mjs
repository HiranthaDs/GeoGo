import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

// Runs the real Vite UI in headless Chromium at representative phone widths.
// Browser APIs and third-party routes are mocked for deterministic, offline CI.
const ROOT = path.resolve(import.meta.dirname, '..');
const CHROME_CANDIDATES = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
].filter(Boolean);
const VIEWPORTS = [
    { width: 390, height: 844, label: 'phone-390x844' },
    { width: 320, height: 568, label: 'compact-320x568' }
];
const HERO_CARD_VIEWS = ['high', 'medium', 'not_found', 'all'];
const HERO_IMAGE_FILES = ['highpriority.png', 'midpriority.png', 'cannotfind.png', 'gotocart.png'];

function invariant(condition, message) {
    if (!condition) throw new Error(message);
}

function delay(milliseconds) {
    return new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function freePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.unref();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            server.close(error => error ? reject(error) : resolve(address.port));
        });
    });
}

async function waitForHttp(url, processHandle, logs, timeout = 20_000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        if (processHandle.exitCode !== null) {
            throw new Error(`Vite exited early (${processHandle.exitCode}).\n${logs.join('')}`);
        }
        try {
            const response = await fetch(url);
            if (response.ok) return;
        } catch {}
        await delay(100);
    }
    throw new Error(`Timed out waiting for ${url}.\n${logs.join('')}`);
}

async function waitForJson(url, timeout = 15_000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        try {
            const response = await fetch(url);
            if (response.ok) return response.json();
        } catch {}
        await delay(100);
    }
    throw new Error(`Timed out waiting for Chrome DevTools at ${url}.`);
}

class CdpSession {
    constructor(webSocketUrl) {
        this.webSocket = new WebSocket(webSocketUrl);
        this.nextId = 0;
        this.pending = new Map();
        this.listeners = new Map();
    }

    async connect() {
        if (this.webSocket.readyState === WebSocket.OPEN) return this;
        await new Promise((resolve, reject) => {
            this.webSocket.addEventListener('open', resolve, { once: true });
            this.webSocket.addEventListener('error', reject, { once: true });
        });
        this.webSocket.addEventListener('message', event => {
            const message = JSON.parse(String(event.data));
            if (message.id) {
                const request = this.pending.get(message.id);
                if (!request) return;
                this.pending.delete(message.id);
                if (message.error) request.reject(new Error(`${request.method}: ${message.error.message}`));
                else request.resolve(message.result);
                return;
            }
            for (const listener of this.listeners.get(message.method) || []) {
                listener(message.params || {});
            }
        });
        this.webSocket.addEventListener('close', () => {
            for (const request of this.pending.values()) request.reject(new Error('Chrome DevTools connection closed.'));
            this.pending.clear();
        });
        return this;
    }

    send(method, params = {}) {
        const id = ++this.nextId;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject, method });
            this.webSocket.send(JSON.stringify({ id, method, params }));
        });
    }

    on(method, listener) {
        if (!this.listeners.has(method)) this.listeners.set(method, new Set());
        this.listeners.get(method).add(listener);
    }

    async evaluate(expression) {
        const response = await this.send('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true
        });
        if (response.exceptionDetails) {
            const details = response.exceptionDetails.exception?.description
                || response.exceptionDetails.text
                || 'Evaluation failed';
            throw new Error(details);
        }
        return response.result.value;
    }

    close() {
        this.webSocket.close();
    }
}

function browserMocks() {
    // Installed before page code so geolocation, speech, notifications, and shop
    // discovery follow production paths without permissions or external latency.
    return String.raw`
        (() => {
            const userLat = 6.9271;
            const userLng = 79.8612;
            const shops = [
                { lat: 6.9280, lon: 79.8612, name: 'Alpha Supermarket', tags: { shop: 'supermarket' } },
                { lat: 6.9271, lon: 79.8624, name: 'Beta Supermarket', tags: { shop: 'supermarket' } },
                { lat: 6.9330, lon: 79.8612, name: 'Outside Market', tags: { shop: 'supermarket' } }
            ];
            const now = Date.now();
            const activeItems = [
                { id: 4, name: 'Medicine', categoryId: 'pharmacy', priority: 'Low', completed: false, addedBy: 'Mobile Tester' },
                { id: 1, name: 'Milk', categoryId: 'supermarket', priority: 'High', completed: false, addedBy: 'Mobile Tester' },
                { id: 2, name: 'Bread', categoryId: 'bakery', priority: 'Medium', completed: false, addedBy: 'Mobile Tester' },
                { id: 3, name: 'Apples', categoryId: 'greengrocer', priority: 'Medium', completed: false, addedBy: 'Mobile Tester' }
            ];
            const history = Array.from({ length: 24 }, (_, index) => ({
                id: 100 + index,
                name: ['Milk', 'Bread', 'Rice', 'Apples', 'Soap'][index % 5],
                categoryId: ['supermarket', 'bakery', 'supermarket', 'greengrocer', 'supermarket'][index % 5],
                completed: true,
                addedBy: index % 2 ? 'Alex' : 'Sam',
                boughtBy: index % 2 ? 'Alex' : 'Sam',
                boughtFromDeviceLabel: index === 0 ? '' : (index % 2 ? 'Android phone' : 'iPhone'),
                boughtAt: new Date(now - (index % 18) * 86400000 - index * 1800000).toISOString()
            }));

            window.__spoken = [];
            window.__notifications = [];
            window.__mockedRequests = [];
            window.__vibrations = [];

            try {
                localStorage.setItem('familyRadarData_LOCAL', JSON.stringify([...activeItems, ...history]));
                localStorage.setItem('familyRadar_MapCache', JSON.stringify({
                    source: 'overpass',
                    lat: userLat,
                    lng: userLng,
                    stores: shops,
                    timestamp: now
                }));
                localStorage.setItem('geoGo_voiceNotifications', JSON.stringify({
                    enabled: true,
                    rate: 0.95,
                    pitch: 1,
                    volume: 1,
                    voiceURI: 'zira-test'
                }));
                localStorage.setItem('pwa_prompt_shown', 'true');
            } catch {}

            class FakeUtterance {
                constructor(text) {
                    this.text = String(text);
                    this.voice = null;
                    this.lang = '';
                    this.rate = 1;
                    this.pitch = 1;
                    this.volume = 1;
                    this.onstart = null;
                    this.onend = null;
                    this.onerror = null;
                }
            }
            const voices = [
                { name: 'Microsoft Zira - English (United States)', lang: 'en-US', voiceURI: 'zira-test', localService: true, default: true },
                { name: 'Generic English', lang: 'en-US', voiceURI: 'generic-test', localService: true, default: false }
            ];
            const voiceListeners = new Set();
            const speechSynthesis = {
                speaking: false,
                pending: false,
                getVoices: () => voices,
                addEventListener: (name, listener) => { if (name === 'voiceschanged') voiceListeners.add(listener); },
                removeEventListener: (name, listener) => voiceListeners.delete(listener),
                resume() {},
                cancel() { this.speaking = false; this.pending = false; },
                speak(utterance) {
                    this.pending = true;
                    window.__spoken.push({
                        text: utterance.text,
                        voice: utterance.voice?.name || null,
                        lang: utterance.lang,
                        rate: utterance.rate,
                        pitch: utterance.pitch
                    });
                    setTimeout(() => {
                        this.pending = false;
                        this.speaking = true;
                        utterance.onstart?.();
                        setTimeout(() => {
                            this.speaking = false;
                            utterance.onend?.();
                        }, 15);
                    }, 0);
                }
            };
            Object.defineProperty(window, 'SpeechSynthesisUtterance', { configurable: true, value: FakeUtterance });
            Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: speechSynthesis });

            let watchSequence = 0;
            const watchTimers = new Map();
            Object.defineProperty(navigator, 'geolocation', {
                configurable: true,
                value: {
                    watchPosition(success) {
                        const id = watchSequence++;
                        const timers = [
                            setTimeout(() => success({
                                coords: { latitude: userLat + 0.02, longitude: userLng, accuracy: 5 },
                                timestamp: Date.now()
                            }), 40),
                            setTimeout(() => success({
                                coords: { latitude: userLat, longitude: userLng, accuracy: 5 },
                                timestamp: Date.now()
                            }), 90)
                        ];
                        watchTimers.set(id, timers);
                        return id;
                    },
                    clearWatch(id) {
                        (watchTimers.get(id) || []).forEach(timer => clearTimeout(timer));
                        watchTimers.delete(id);
                    }
                }
            });
            Object.defineProperty(navigator, 'vibrate', {
                configurable: true,
                value: pattern => { window.__vibrations.push(pattern); return true; }
            });
            Object.defineProperty(navigator, 'wakeLock', {
                configurable: true,
                value: { request: async () => ({ release: async () => {} }) }
            });

            class FakeAudioParam {
                setValueAtTime() {}
                exponentialRampToValueAtTime() {}
                set value(nextValue) { this._value = nextValue; }
                get value() { return this._value || 0; }
            }
            class FakeAudioNode {
                constructor() { this.frequency = new FakeAudioParam(); this.gain = new FakeAudioParam(); }
                connect() { return this; }
                start() {}
                stop() {}
            }
            class FakeAudioContext {
                constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; }
                resume() { this.state = 'running'; return Promise.resolve(); }
                createOscillator() { return new FakeAudioNode(); }
                createGain() { return new FakeAudioNode(); }
            }
            Object.defineProperty(window, 'AudioContext', { configurable: true, value: FakeAudioContext });
            Object.defineProperty(window, 'webkitAudioContext', { configurable: true, value: FakeAudioContext });

            class FakeNotification {
                static permission = 'granted';
                static requestPermission = async () => 'granted';
                constructor(title, options = {}) {
                    window.__notifications.push({ source: 'window', title, options });
                }
            }
            Object.defineProperty(window, 'Notification', { configurable: true, value: FakeNotification });
            const fakeRegistration = {
                showNotification: async (title, options = {}) => {
                    window.__notifications.push({ source: 'service-worker', title, options });
                }
            };
            try {
                Object.defineProperty(navigator, 'serviceWorker', {
                    configurable: true,
                    value: {
                        controller: {},
                        ready: Promise.resolve(fakeRegistration),
                        register: async () => fakeRegistration,
                        getRegistrations: async () => []
                    }
                });
            } catch {}

            const realFetch = window.fetch.bind(window);
            window.fetch = async (input, init) => {
                const url = String(input?.url || input);
                if (url.includes('overpass')) {
                    window.__mockedRequests.push('overpass');
                    return new Promise((resolve, reject) => {
                        const timer = setTimeout(() => resolve(new Response(JSON.stringify({
                            elements: shops.map((shop, index) => ({
                                type: 'node',
                                id: index + 1,
                                lat: shop.lat,
                                lon: shop.lon,
                                tags: { ...shop.tags, name: shop.name }
                            }))
                        }), {
                            status: 200,
                            headers: { 'content-type': 'application/json' }
                        })), 1800);
                        init?.signal?.addEventListener('abort', () => {
                            clearTimeout(timer);
                            reject(new DOMException('Aborted', 'AbortError'));
                        }, { once: true });
                    });
                }
                if (url.includes('router.project-osrm.org')) {
                    window.__mockedRequests.push('osrm');
                    const match = url.match(/driving\/([^,]+),([^;]+);([^,]+),([^?]+)/);
                    const [, startLng, startLat, endLng, endLat] = match || ['', userLng, userLat, userLng, userLat];
                    return new Response(JSON.stringify({
                        code: 'Ok',
                        routes: [{
                            distance: 180,
                            duration: 150,
                            geometry: { coordinates: [[+startLng, +startLat], [+endLng, +endLat]] }
                        }]
                    }), {
                        status: 200,
                        headers: { 'content-type': 'application/json' }
                    });
                }
                return realFetch(input, init);
            };
        })();
    `;
}

async function waitFor(session, expression, description, timeout = 15_000) {
    const deadline = Date.now() + timeout;
    let lastValue;
    while (Date.now() < deadline) {
        lastValue = await session.evaluate(expression);
        if (lastValue) return lastValue;
        await delay(80);
    }
    throw new Error(`Timed out waiting for ${description}. Last value: ${JSON.stringify(lastValue)}`);
}

async function inspectOverflow(session) {
    return session.evaluate(`(() => {
        const root = document.documentElement;
        const body = document.body;
        const main = document.getElementById('app-router-view');
        return {
            viewportWidth: window.innerWidth,
            documentWidth: root.scrollWidth,
            bodyWidth: body?.scrollWidth || 0,
            mainWidth: main?.scrollWidth || 0,
            horizontalOverflow: root.scrollWidth > window.innerWidth + 1
                || (body?.scrollWidth || 0) > window.innerWidth + 1
                || (main?.scrollWidth || 0) > (main?.clientWidth || window.innerWidth) + 1
        };
    })()`);
}

async function inspectDashboardHero(session) {
    return session.evaluate(`(() => {
        const hero = document.querySelector('.dashboard-hero');
        const rail = document.querySelector('#dashboard-hero-cards');
        const cards = [...document.querySelectorAll('[data-hero-cart-view]')];
        const toRect = element => {
            const rect = element?.getBoundingClientRect();
            return rect ? {
                top: rect.top,
                right: rect.right,
                bottom: rect.bottom,
                left: rect.left,
                width: rect.width,
                height: rect.height
            } : null;
        };
        const images = cards.map(card => {
            const element = card.querySelector('img');
            const source = element?.currentSrc || element?.src || '';
            const pathname = source ? decodeURIComponent(new URL(source).pathname) : '';
            return {
                file: pathname.split('/').pop() || '',
                pathname,
                complete: Boolean(element?.complete),
                naturalWidth: element?.naturalWidth || 0,
                naturalHeight: element?.naturalHeight || 0,
                objectFit: element ? getComputedStyle(element).objectFit : ''
            };
        });
        const isTransparentColor = value => {
            const compact = String(value || '').replaceAll(' ', '');
            return compact === 'transparent'
                || compact.endsWith(',0)')
                || compact.endsWith('/0)')
                || compact.endsWith('/0%)');
        };
        const isContained = (inner, outer) => Boolean(inner && outer
            && inner.top >= outer.top - 1
            && inner.right <= outer.right + 1
            && inner.bottom <= outer.bottom + 1
            && inner.left >= outer.left - 1);
        const overlays = cards.map(card => {
            const meta = card.querySelector('.dashboard-hero-card-meta');
            const label = meta?.querySelector('.dashboard-hero-card-label');
            const count = meta?.querySelector('.dashboard-hero-card-count');
            const arrow = card.querySelector('.dashboard-hero-card-arrow');
            const cardRect = card.getBoundingClientRect();
            const metaRect = meta?.getBoundingClientRect();
            const labelRect = label?.getBoundingClientRect();
            const countRect = count?.getBoundingClientRect();
            const style = meta ? getComputedStyle(meta) : null;
            const labelStyle = label ? getComputedStyle(label) : null;
            const countStyle = count ? getComputedStyle(count) : null;
            const borderWidths = style ? [
                style.borderTopWidth,
                style.borderRightWidth,
                style.borderBottomWidth,
                style.borderLeftWidth
            ] : [];
            const borderColors = style ? [
                style.borderTopColor,
                style.borderRightColor,
                style.borderBottomColor,
                style.borderLeftColor
            ] : [];
            const borderFree = borderWidths.every(width => (parseFloat(width) || 0) <= 0.1)
                || borderColors.every(isTransparentColor);
            const visibleAndContained = (element, rect, elementStyle) => Boolean(
                element
                && rect?.width > 0
                && rect?.height > 0
                && elementStyle?.display !== 'none'
                && elementStyle?.visibility === 'visible'
                && (parseFloat(elementStyle?.opacity) || 0) > 0
                && isContained(rect, metaRect)
                && isContained(rect, cardRect)
            );
            const backdropFilter = style?.backdropFilter || 'none';
            const webkitBackdropFilter = style?.webkitBackdropFilter || 'none';
            const countBorderWidths = countStyle ? [
                countStyle.borderTopWidth,
                countStyle.borderRightWidth,
                countStyle.borderBottomWidth,
                countStyle.borderLeftWidth
            ] : [];
            const countBorderRadii = countStyle ? [
                countStyle.borderTopLeftRadius,
                countStyle.borderTopRightRadius,
                countStyle.borderBottomRightRadius,
                countStyle.borderBottomLeftRadius
            ] : [];
            const countPadding = countStyle ? [
                countStyle.paddingTop,
                countStyle.paddingRight,
                countStyle.paddingBottom,
                countStyle.paddingLeft
            ] : [];
            const parseRgb = value => String(value || '')
                .replace('rgba(', '')
                .replace('rgb(', '')
                .replace(')', '')
                .split(',')
                .slice(0, 3)
                .map(channel => Number(channel.trim()));
            return {
                view: card.dataset.heroCartView,
                arrowExists: Boolean(arrow),
                metaRect: toRect(meta),
                metaContainedInCard: isContained(metaRect, cardRect),
                paint: {
                    color: style?.color || '',
                    colorRgb: parseRgb(style?.color),
                    backgroundColor: style?.backgroundColor || '',
                    backgroundImage: style?.backgroundImage || '',
                    borderWidths,
                    borderColors,
                    backdropFilter,
                    webkitBackdropFilter,
                    filter: style?.filter || '',
                    boxShadow: style?.boxShadow || '',
                    top: style?.top || '',
                    bottom: style?.bottom || ''
                },
                frameFree: Boolean(style
                    && isTransparentColor(style.backgroundColor)
                    && style.backgroundImage === 'none'
                    && borderFree
                    && backdropFilter === 'none'
                    && webkitBackdropFilter === 'none'
                    && style.filter === 'none'
                    && style.boxShadow === 'none'),
                label: {
                    text: label?.textContent.trim() || '',
                    rect: toRect(label),
                    color: labelStyle?.color || '',
                    colorRgb: parseRgb(labelStyle?.color),
                    visibleAndContained: visibleAndContained(label, labelRect, labelStyle)
                },
                count: {
                    text: count?.textContent.trim() || '',
                    rect: toRect(count),
                    color: countStyle?.color || '',
                    colorRgb: parseRgb(countStyle?.color),
                    paint: {
                        backgroundColor: countStyle?.backgroundColor || '',
                        backgroundImage: countStyle?.backgroundImage || '',
                        borderWidths: countBorderWidths,
                        borderRadii: countBorderRadii,
                        padding: countPadding,
                        boxShadow: countStyle?.boxShadow || ''
                    },
                    bareTextOnly: Boolean(countStyle
                        && isTransparentColor(countStyle.backgroundColor)
                        && countStyle.backgroundImage === 'none'
                        && countBorderWidths.every(width => (parseFloat(width) || 0) <= 0.1)
                        && countBorderRadii.every(radius => (parseFloat(radius) || 0) <= 0.1)
                        && countPadding.every(value => (parseFloat(value) || 0) <= 0.1)
                        && countStyle.boxShadow === 'none'),
                    visibleAndContained: visibleAndContained(count, countRect, countStyle)
                }
            };
        });
        const railStyle = rail ? getComputedStyle(rail) : null;
        const bottomNav = document.querySelector('.mobile-bottom-nav');
        const bottomNavStyle = bottomNav ? getComputedStyle(bottomNav) : null;
        const root = document.documentElement;
        const body = document.body;
        const router = document.querySelector('#app-router-view');
        return {
            viewportWidth: window.innerWidth,
            scrollY: window.scrollY,
            hero: toRect(hero),
            bottomNav: bottomNav ? {
                ...toRect(bottomNav),
                position: bottomNavStyle.position,
                display: bottomNavStyle.display,
                visibility: bottomNavStyle.visibility
            } : null,
            rail: rail ? {
                ...toRect(rail),
                clientWidth: rail.clientWidth,
                scrollWidth: rail.scrollWidth,
                scrollLeft: rail.scrollLeft,
                overflowX: railStyle.overflowX,
                scrollSnapType: railStyle.scrollSnapType,
                gridAutoFlow: railStyle.gridAutoFlow
            } : null,
            views: cards.map(card => card.dataset.heroCartView),
            labels: cards.map(card => card.dataset.heroLabel),
            accessibleNames: cards.map(card => card.getAttribute('aria-label') || ''),
            cards: cards.map(card => ({
                ...toRect(card),
                scrollSnapAlign: getComputedStyle(card).scrollSnapAlign
            })),
            images,
            overlays,
            hasOpenRadarButton: [...(hero?.querySelectorAll('a, button') || [])]
                .some(control => control.textContent.trim() === 'Open radar'),
            horizontalOverflow: root.scrollWidth > window.innerWidth + 1
                || (body?.scrollWidth || 0) > window.innerWidth + 1
                || (router?.scrollWidth || 0) > (router?.clientWidth || window.innerWidth) + 1
        };
    })()`);
}

async function openDashboardHeroCartView(session, { view, status, priority, ids }, description) {
    const selector = `[data-hero-cart-view="${view}"]`;
    await session.evaluate(`window.location.hash = '#dashboard'`);
    await waitFor(session, `Boolean(document.querySelector(${JSON.stringify(selector)}))`, `${description} dashboard card`);
    const cardContract = await session.evaluate(`(() => {
        const card = document.querySelector(${JSON.stringify(selector)});
        const contract = {
            tag: card?.tagName || '',
            href: card?.getAttribute('href') || '',
            hasPopup: card?.getAttribute('aria-haspopup') || ''
        };
        card?.click();
        return contract;
    })()`);

    const expectedIds = JSON.stringify(ids);
    const result = await waitFor(session, `(() => {
        const renderedIds = [...document.querySelectorAll('[data-cart-item-id]')]
            .map(row => Number(row.dataset.cartItemId));
        const status = document.querySelector('#cart-status-filter')?.value;
        const priority = document.querySelector('#cart-priority-filter')?.value;
        if (location.hash !== '#cart'
            || status !== ${JSON.stringify(status)}
            || priority !== ${JSON.stringify(priority)}
            || JSON.stringify(renderedIds) !== ${JSON.stringify(expectedIds)}) return null;
        return {
            ids: renderedIds,
            status,
            priority,
            heading: document.querySelector('#cart-list-heading')?.textContent.trim() || '',
            subtitle: document.querySelector('#cart-list-subtitle')?.textContent.trim() || '',
            pendingIntent: sessionStorage.getItem('geoGo_cartViewIntent')
        };
    })()`, description);
    return { ...result, cardContract };
}

async function openDashboardHeroPopup(session, { view, ids }, description) {
    const selector = `[data-hero-cart-view="${view}"]`;
    const expectedIds = JSON.stringify(ids);
    await session.evaluate(`window.location.hash = '#dashboard'`);
    await waitFor(session, `Boolean(document.querySelector(${JSON.stringify(selector)}))`, `${description} dashboard card`);
    await session.evaluate(`(() => {
        const card = document.querySelector(${JSON.stringify(selector)});
        card?.focus();
        card?.click();
    })()`);
    // Measure the settled sheet instead of its 2rem slide-in starting transform.
    await delay(260);

    return waitFor(session, `(() => {
        const popup = document.querySelector('#dashboard-hero-popup');
        const content = popup?.querySelector('.dashboard-hero-popup-panel') || popup;
        const close = document.querySelector('#dashboard-hero-popup-close');
        const list = document.querySelector('#dashboard-hero-popup-list');
        const rows = [...document.querySelectorAll('[data-dashboard-popup-item-id]')];
        const renderedIds = rows.map(row => Number(row.dataset.dashboardPopupItemId));
        if (location.hash !== '#dashboard'
            || !popup?.open
            || popup.getAttribute('aria-hidden') !== 'false'
            || JSON.stringify(renderedIds) !== ${JSON.stringify(expectedIds)}) return null;
        const popupRect = popup.getBoundingClientRect();
        const contentRect = content?.getBoundingClientRect();
        const closeRect = close?.getBoundingClientRect();
        const listRect = list?.getBoundingClientRect();
        const firstRowRect = rows[0]?.getBoundingClientRect();
        return {
            ids: renderedIds,
            itemText: rows.map(row => row.textContent.replace(/\\s+/g, ' ').trim()),
            title: document.querySelector('#dashboard-hero-popup-title')?.textContent.trim() || '',
            role: popup.getAttribute('role'),
            ariaModal: popup.getAttribute('aria-modal'),
            ariaHidden: popup.getAttribute('aria-hidden'),
            popupRect: { top: popupRect.top, right: popupRect.right, bottom: popupRect.bottom, left: popupRect.left, width: popupRect.width, height: popupRect.height },
            contentRect: contentRect ? { top: contentRect.top, right: contentRect.right, bottom: contentRect.bottom, left: contentRect.left, width: contentRect.width, height: contentRect.height } : null,
            closeRect: closeRect ? { width: closeRect.width, height: closeRect.height } : null,
            listScrollTop: list?.scrollTop || 0,
            listRect: listRect ? { top: listRect.top, bottom: listRect.bottom, height: listRect.height } : null,
            firstRowRect: firstRowRect ? { top: firstRowRect.top, bottom: firstRowRect.bottom, height: firstRowRect.height } : null,
            closeFocused: document.activeElement === close,
            cardTag: document.querySelector(${JSON.stringify(selector)})?.tagName || '',
            cardHasPopup: document.querySelector(${JSON.stringify(selector)})?.getAttribute('aria-haspopup') || '',
            pendingIntent: sessionStorage.getItem('geoGo_cartViewIntent'),
            viewport: { width: window.innerWidth, height: window.innerHeight }
        };
    })()`, description);
}

async function closeDashboardHeroPopup(session, view, description) {
    await session.evaluate(`document.querySelector('#dashboard-hero-popup-close')?.click()`);
    return waitFor(session, `(() => {
        const popup = document.querySelector('#dashboard-hero-popup');
        const card = document.querySelector(${JSON.stringify(`[data-hero-cart-view="${view}"]`)});
        return !popup?.open && popup?.getAttribute('aria-hidden') === 'true'
            ? { hash: location.hash, focusReturned: document.activeElement === card }
            : null;
    })()`, description);
}

async function runViewport({ browserPort, appUrl, viewport }) {
    const target = await fetch(`http://127.0.0.1:${browserPort}/json/new?about:blank`, { method: 'PUT' }).then(response => response.json());
    const session = await new CdpSession(target.webSocketDebuggerUrl).connect();
    const uncaught = [];
    const consoleErrors = [];
    session.on('Runtime.exceptionThrown', event => {
        uncaught.push(event.exceptionDetails?.exception?.description || event.exceptionDetails?.text || 'Unknown exception');
    });
    session.on('Runtime.consoleAPICalled', event => {
        if (event.type !== 'error') return;
        consoleErrors.push((event.args || []).map(argument => (
            argument.description || argument.value || argument.type
        )).join(' '));
    });

    try {
        await Promise.all([
            session.send('Page.enable'),
            session.send('Runtime.enable'),
            session.send('Network.enable')
        ]);
        await session.send('Emulation.setDeviceMetricsOverride', {
            width: viewport.width,
            height: viewport.height,
            deviceScaleFactor: 2,
            mobile: true,
            screenWidth: viewport.width,
            screenHeight: viewport.height
        });
        await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        await session.send('Emulation.setUserAgentOverride', {
            userAgent: 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36',
            platform: 'Android'
        });
        await session.send('Page.addScriptToEvaluateOnNewDocument', { source: browserMocks() });
        await session.send('Page.navigate', { url: `${appUrl}/#map` });

        try {
            await waitFor(session, `Boolean(document.querySelector('#start-btn'))`, 'Map view');
        } catch (error) {
            const startup = await session.evaluate(`({
                hash: location.hash,
                body: document.body?.innerText?.slice(0, 500) || '',
                loader: document.querySelector('#geo-go-boot-loader')?.textContent?.trim() || ''
            })`);
            throw new Error(`${error.message}\nStartup state: ${JSON.stringify(startup)}\nRuntime exceptions: ${uncaught.join('\n') || 'none'}\nConsole errors: ${consoleErrors.join('\n') || 'none'}`);
        }
        await waitFor(session, `Boolean(window.mapInstance && document.querySelector('#leaflet-map .leaflet-map-pane'))`, 'initial map');
        await delay(250);

        const mapCopy = await session.evaluate(`document.body.innerText`);
        invariant(!/Test Voice/i.test(mapCopy), `${viewport.label}: Test Voice is still visible on the Map view.`);
        invariant(!/Voice is ready to initialize/i.test(mapCopy), `${viewport.label}: internal voice-ready status is visible on the Map view.`);
        invariant(!/\bRepeat\b/i.test(mapCopy), `${viewport.label}: removed reminder test control is still visible on the Map view.`);

        const initialMap = await session.evaluate(`(() => {
            const map = document.querySelector('#leaflet-map');
            const mapTarget = document.querySelector('#map-target');
            const nearbyStatus = document.querySelector('#radar-distance-indicator');
            const nearbyChoices = document.querySelector('#nearby-shops-panel');
            const pageTitle = document.querySelector('.page-title');
            const bottomNavItems = [...document.querySelectorAll('.mobile-bottom-nav a')];
            const icons = [...document.querySelectorAll('.material-symbols-outlined')];
            return {
                width: map?.clientWidth || 0,
                height: map?.clientHeight || 0,
                mapTargetTop: Math.round(mapTarget?.getBoundingClientRect().top || 0),
                pageTitleBottom: Math.round(pageTitle?.getBoundingClientRect().bottom || 0),
                scrollY: Math.round(window.scrollY),
                hasLeafletPane: Boolean(map?.querySelector('.leaflet-map-pane')),
                tileCount: map?.querySelectorAll('.leaflet-tile').length || 0,
                iconCount: icons.length,
                renderedIconCount: icons.filter(icon => icon.dataset.iconRendered === 'true' && icon.querySelector('.geo-icon')).length,
                fallbackIconCount: icons.filter(icon => icon.dataset.iconFallback === 'true').length,
                bottomNavItems: bottomNavItems.length,
                bottomNavFits: bottomNavItems.every(item => {
                    const rect = item.getBoundingClientRect();
                    return rect.left >= -1 && rect.right <= window.innerWidth + 1;
                }),
                bodyFont: getComputedStyle(document.body).fontFamily,
                mapRadius: parseFloat(getComputedStyle(mapTarget).borderRadius) || 0,
                nearbyStatusOutsideMap: Boolean(nearbyStatus && !mapTarget?.contains(nearbyStatus)),
                nearbyChoicesOutsideMap: Boolean(nearbyChoices && !mapTarget?.contains(nearbyChoices))
            };
        })()`);
        invariant(initialMap.hasLeafletPane && initialMap.width > 0 && initialMap.height >= 300 && initialMap.tileCount > 0, `${viewport.label}: Map did not render before the first GPS fix (${JSON.stringify(initialMap)}).`);
        invariant(initialMap.nearbyStatusOutsideMap && initialMap.nearbyChoicesOutsideMap, `${viewport.label}: Nearby discovery UI is still consuming map overlay space (${JSON.stringify(initialMap)}).`);
        invariant(initialMap.iconCount > 0 && initialMap.renderedIconCount === initialMap.iconCount && initialMap.fallbackIconCount === 0, `${viewport.label}: one or more local SVG icons failed to render (${JSON.stringify(initialMap)}).`);
        invariant(initialMap.scrollY === 0 && initialMap.pageTitleBottom > 68, `${viewport.label}: the #map route auto-scrolled past its page header (${JSON.stringify(initialMap)}).`);
        invariant(initialMap.mapTargetTop < viewport.height - 120, `${viewport.label}: too little of the map is visible above the bottom navigation (${JSON.stringify(initialMap)}).`);
        invariant(initialMap.bottomNavItems === 5 && initialMap.bottomNavFits, `${viewport.label}: mobile navigation is clipped (${JSON.stringify(initialMap)}).`);
        invariant(/Manrope/i.test(initialMap.bodyFont) && initialMap.mapRadius >= 12, `${viewport.label}: the application design CSS or local font did not load (${JSON.stringify(initialMap)}).`);

        const mapOverflowBefore = await inspectOverflow(session);
        invariant(!mapOverflowBefore.horizontalOverflow, `${viewport.label}: Map shell overflows horizontally before tracking (${JSON.stringify(mapOverflowBefore)}).`);

        await session.evaluate(`location.hash = '#dashboard'`);
        const nearbyShopsAction = await waitFor(session, `(() => {
            const row = document.querySelector('.dashboard-hero-primary-row');
            const action = document.querySelector('#dashboard-primary-action');
            const icon = document.querySelector('#dashboard-primary-icon');
            const label = document.querySelector('#dashboard-primary-label');
            if (label?.textContent?.trim() !== 'Find nearby shops') return null;
            const rowRect = row?.getBoundingClientRect();
            const actionRect = action?.getBoundingClientRect();
            const iconRect = icon?.getBoundingClientRect();
            const labelRect = label?.getBoundingClientRect();
            if (!rowRect || !actionRect || !iconRect || !labelRect) return null;
            const rowStyle = getComputedStyle(row);
            const style = getComputedStyle(action);
            const contentLeft = Math.min(iconRect.left, labelRect.left);
            const contentRight = Math.max(iconRect.right, labelRect.right);
            const actionCenterX = (actionRect.left + actionRect.right) / 2;
            const actionCenterY = (actionRect.top + actionRect.bottom) / 2;
            return {
                label: label.textContent.trim(),
                href: action.getAttribute('href'),
                row: {
                    left: rowRect.left,
                    right: rowRect.right,
                    width: rowRect.width,
                    justifyContent: rowStyle.justifyContent
                },
                action: {
                    left: actionRect.left,
                    right: actionRect.right,
                    top: actionRect.top,
                    bottom: actionRect.bottom,
                    width: actionRect.width,
                    height: actionRect.height
                },
                display: style.display,
                justifyContent: style.justifyContent,
                alignItems: style.alignItems,
                paddingLeft: parseFloat(style.paddingLeft) || 0,
                paddingRight: parseFloat(style.paddingRight) || 0,
                maxWidth: parseFloat(style.maxWidth) || 0,
                rowCenterDeltaX: Math.abs(((actionRect.left + actionRect.right) / 2) - ((rowRect.left + rowRect.right) / 2)),
                content: {
                    leftInset: contentLeft - actionRect.left,
                    rightInset: actionRect.right - contentRight,
                    centerDeltaX: Math.abs(((contentLeft + contentRight) / 2) - actionCenterX),
                    iconCenterDeltaY: Math.abs(((iconRect.top + iconRect.bottom) / 2) - actionCenterY),
                    labelCenterDeltaY: Math.abs(((labelRect.top + labelRect.bottom) / 2) - actionCenterY)
                }
            };
        })()`, 'centered Find nearby shops action');
        invariant(
            nearbyShopsAction.label === 'Find nearby shops' && nearbyShopsAction.href === '#map',
            `${viewport.label}: Home primary action did not expose the Find nearby shops route (${JSON.stringify(nearbyShopsAction)}).`
        );
        invariant(
            /flex/.test(nearbyShopsAction.display)
                && nearbyShopsAction.justifyContent === 'center'
                && nearbyShopsAction.alignItems === 'center'
                && nearbyShopsAction.action.height >= 44
                && nearbyShopsAction.action.left >= -1
                && nearbyShopsAction.action.right <= viewport.width + 1
                && nearbyShopsAction.row.justifyContent === 'center'
                && nearbyShopsAction.maxWidth === 320
                && Math.abs(nearbyShopsAction.action.width - Math.min(nearbyShopsAction.row.width, 320)) <= 1.5
                && nearbyShopsAction.rowCenterDeltaX <= 1.5,
            `${viewport.label}: Find nearby shops is not a centered, touch-friendly phone action (${JSON.stringify(nearbyShopsAction)}).`
        );
        invariant(
            nearbyShopsAction.paddingLeft >= 12
                && nearbyShopsAction.paddingRight >= 12
                && nearbyShopsAction.content.leftInset >= 11
                && nearbyShopsAction.content.rightInset >= 11
                && nearbyShopsAction.content.centerDeltaX <= 1.5
                && nearbyShopsAction.content.iconCenterDeltaY <= 2
                && nearbyShopsAction.content.labelCenterDeltaY <= 2,
            `${viewport.label}: Find nearby shops icon and label are not centered with safe insets (${JSON.stringify(nearbyShopsAction)}).`
        );

        const sharingActions = await waitFor(session, `(() => {
            const group = document.querySelector('.dashboard-sharing-actions');
            const panel = group?.closest('.ui-panel');
            const actions = [...(group?.children || [])];
            if (!group || !panel || actions.length !== 2) return null;
            const groupRect = group.getBoundingClientRect();
            const panelRect = panel.getBoundingClientRect();
            const groupStyle = getComputedStyle(group);
            return {
                display: groupStyle.display,
                rowGap: parseFloat(groupStyle.rowGap) || 0,
                panelInsets: {
                    left: groupRect.left - panelRect.left,
                    right: panelRect.right - groupRect.right
                },
                actions: actions.map(action => {
                    const rect = action.getBoundingClientRect();
                    const style = getComputedStyle(action);
                    return {
                        left: rect.left,
                        right: rect.right,
                        top: rect.top,
                        bottom: rect.bottom,
                        width: rect.width,
                        height: rect.height,
                        paddingLeft: parseFloat(style.paddingLeft) || 0,
                        paddingRight: parseFloat(style.paddingRight) || 0,
                        clientWidth: action.clientWidth,
                        scrollWidth: action.scrollWidth
                    };
                })
            };
        })()`, 'inset Family sharing actions');
        const [setupSharing, sharingSettings] = sharingActions.actions;
        invariant(
            sharingActions.display === 'grid'
                && sharingActions.panelInsets.left >= 24
                && sharingActions.panelInsets.right >= 24
                && Math.abs(sharingActions.panelInsets.left - sharingActions.panelInsets.right) <= 1.5
                && setupSharing.height >= 44
                && sharingSettings.height >= 44
                && Math.abs(setupSharing.width - sharingSettings.width) <= 1.5
                && Math.abs(setupSharing.left - sharingSettings.left) <= 1.5
                && Math.abs(setupSharing.right - sharingSettings.right) <= 1.5
                && sharingSettings.top - setupSharing.bottom >= 11
                && sharingActions.rowGap >= 11
                && [setupSharing, sharingSettings].every(action => (
                    action.paddingLeft >= 15
                    && action.paddingRight >= 15
                    && action.scrollWidth <= action.clientWidth + 1
                )),
            `${viewport.label}: Family sharing buttons touch the panel edges, overlap, or clip (${JSON.stringify(sharingActions)}).`
        );

        const heroStatuses = await waitFor(session, `(() => {
            const group = document.querySelector('.dashboard-hero-statuses');
            const elements = [...(group?.querySelectorAll('.status-pill') || [])];
            if (!group || elements.length !== 3) return null;
            const groupRect = group.getBoundingClientRect();
            const style = getComputedStyle(group);
            const pills = elements.map(element => {
                const rect = element.getBoundingClientRect();
                return {
                    text: element.textContent.replace(/\\s+/g, ' ').trim(),
                    top: rect.top,
                    right: rect.right,
                    bottom: rect.bottom,
                    left: rect.left,
                    width: rect.width,
                    height: rect.height,
                    clipped: element.scrollWidth > element.clientWidth + 1
                        || element.scrollHeight > element.clientHeight + 1
                };
            });
            const lines = [];
            pills.forEach(pill => {
                let line = lines.find(candidate => Math.abs(candidate.top - pill.top) <= 1);
                if (!line) {
                    line = { top: pill.top, bottom: pill.bottom, left: pill.left, right: pill.right, count: 0 };
                    lines.push(line);
                }
                line.top = Math.min(line.top, pill.top);
                line.bottom = Math.max(line.bottom, pill.bottom);
                line.left = Math.min(line.left, pill.left);
                line.right = Math.max(line.right, pill.right);
                line.count += 1;
            });
            lines.sort((first, second) => first.top - second.top);
            const groupCenter = (groupRect.left + groupRect.right) / 2;
            lines.forEach(line => {
                line.centerDeltaX = Math.abs(((line.left + line.right) / 2) - groupCenter);
            });
            return {
                display: style.display,
                flexWrap: style.flexWrap,
                justifyContent: style.justifyContent,
                group: {
                    top: groupRect.top,
                    right: groupRect.right,
                    bottom: groupRect.bottom,
                    left: groupRect.left,
                    width: groupRect.width,
                    clientWidth: group.clientWidth,
                    scrollWidth: group.scrollWidth
                },
                pills,
                lines,
                pageOverflows: document.documentElement.scrollWidth > window.innerWidth + 1
                    || document.body.scrollWidth > window.innerWidth + 1
            };
        })()`, 'centered dashboard hero status pills');
        invariant(
            heroStatuses.display === 'flex'
                && heroStatuses.flexWrap === 'wrap'
                && heroStatuses.justifyContent === 'center'
                && JSON.stringify(heroStatuses.pills.map(pill => pill.text)) === JSON.stringify([
                    '500 m matching',
                    'Voice reminders',
                    'One-tap route'
                ]),
            `${viewport.label}: Home hero statuses lost their centered wrapping contract (${JSON.stringify(heroStatuses)}).`
        );
        invariant(
            heroStatuses.lines.length >= 2
                && heroStatuses.lines.every(line => line.centerDeltaX <= 1.5)
                && heroStatuses.lines.every((line, index, lines) => index === 0 || line.top >= lines[index - 1].bottom - 1),
            `${viewport.label}: Home hero status rows are not centered or overlap after wrapping (${JSON.stringify(heroStatuses.lines)}).`
        );
        invariant(
            heroStatuses.group.left >= -1
                && heroStatuses.group.right <= viewport.width + 1
                && heroStatuses.group.scrollWidth <= heroStatuses.group.clientWidth + 1
                && heroStatuses.pills.every(pill => (
                    pill.left >= heroStatuses.group.left - 1
                    && pill.right <= heroStatuses.group.right + 1
                    && pill.left >= -1
                    && pill.right <= viewport.width + 1
                    && pill.width > 0
                    && pill.height >= 30
                    && !pill.clipped
                ))
                && !heroStatuses.pageOverflows,
            `${viewport.label}: Home hero status pills escape their group or create horizontal overflow (${JSON.stringify(heroStatuses)}).`
        );
        await session.evaluate(`location.hash = '#map'`);
        await waitFor(session, `Boolean(document.querySelector('#start-btn') && window.mapInstance)`, 'Map view after Home action check');

        await session.evaluate(`window.__radarStartedAt = performance.now(); document.querySelector('#start-btn').click()`);
        await waitFor(
            session,
            `document.querySelector('#status-text')?.textContent.includes('matching shops within 500m')`,
            'nearby-shop discovery'
        );
        const discovery = await waitFor(session, `(() => {
            const speech = window.__spoken.find(entry => entry.text.startsWith('Shop found.'));
            const alert = document.querySelector('#shop-discovery-alert');
            const radarButton = document.querySelector('#start-btn');
            const radarIcon = radarButton?.querySelector('.material-symbols-outlined');
            const liveDot = radarButton?.querySelector('.radar-live-dot');
            if (!speech || !alert?.classList.contains('opacity-100')) return null;
            return {
                speech,
                alertTitle: document.querySelector('#shop-discovery-title')?.textContent,
                alertBody: document.querySelector('#shop-discovery-body')?.textContent,
                alertRect: (() => {
                    const rect = alert.getBoundingClientRect();
                    return { width: Math.round(rect.width), height: Math.round(rect.height), left: Math.round(rect.left), right: Math.round(rect.right) };
                })(),
                notifications: window.__notifications,
                vibrations: window.__vibrations,
                nearbyCards: document.querySelectorAll('#nearby-stores-list button').length,
                chooserOptions: document.querySelectorAll('#store-selector-list .store-option').length,
                chooserVisible: !document.querySelector('#store-selector-modal')?.classList.contains('pointer-events-none'),
                radarButton: {
                    pressed: radarButton?.getAttribute('aria-pressed'),
                    label: radarButton?.textContent?.trim(),
                    iconAnimation: radarIcon ? getComputedStyle(radarIcon).animationName : 'none',
                    liveDotDisplay: liveDot ? getComputedStyle(liveDot).display : 'none',
                    backgroundImage: radarButton ? getComputedStyle(radarButton).backgroundImage : 'none',
                    backgroundColor: radarButton ? getComputedStyle(radarButton).backgroundColor : ''
                },
                shoppingPresence: {
                    count: document.querySelector('#shopping-presence-count')?.textContent || '',
                    members: [...document.querySelectorAll('#shopping-presence-list > li')].map(row => row.textContent.trim()),
                    actionPressed: document.querySelector('#shopping-presence-action')?.getAttribute('aria-pressed')
                },
                speechCount: window.__spoken.length,
                notificationCount: window.__notifications.length,
                alertLatencyMs: Math.round(performance.now() - window.__radarStartedAt)
            };
        })()`, 'voice and foreground shop alert');

        invariant(/Alpha Supermarket/i.test(discovery.speech.text), `${viewport.label}: discovery voice omitted the shop name.`);
        invariant(/Milk/i.test(discovery.speech.text) && /Bread/i.test(discovery.speech.text), `${viewport.label}: discovery voice omitted matching list items.`);
        invariant(/Shop found: Alpha Supermarket/i.test(discovery.alertTitle), `${viewport.label}: foreground alert omitted the shop name.`);
        invariant(/Milk/i.test(discovery.alertBody) && /Bread/i.test(discovery.alertBody), `${viewport.label}: foreground alert omitted matching list items.`);
        invariant(discovery.alertRect.height <= 64 && discovery.alertRect.left >= 3 && discovery.alertRect.right <= viewport.width - 3, `${viewport.label}: nearby alert is too large or clipped (${JSON.stringify(discovery.alertRect)}).`);
        invariant(discovery.notifications.some(notification => /Shop found: Alpha Supermarket/i.test(notification.title)), `${viewport.label}: no immediate system shop notification was sent.`);
        invariant(discovery.alertLatencyMs < 1000, `${viewport.label}: shop alert waited for the slow map refresh (${discovery.alertLatencyMs}ms).`);
        invariant(discovery.vibrations.length > 0, `${viewport.label}: foreground discovery did not request vibration.`);
        invariant(discovery.nearbyCards === 2, `${viewport.label}: expected 2 shop cards inside 500m, received ${discovery.nearbyCards}.`);
        invariant(discovery.radarButton.pressed === 'true' && /Stop live radar/i.test(discovery.radarButton.label), `${viewport.label}: live radar button did not switch to its active stop state.`);
        invariant(discovery.radarButton.iconAnimation === 'radar-button-icon' && discovery.radarButton.liveDotDisplay !== 'none', `${viewport.label}: restrained live radar animation is missing (${JSON.stringify(discovery.radarButton)}).`);
        invariant(/linear-gradient/i.test(discovery.radarButton.backgroundImage) && /139, 92, 246|109, 40, 217/.test(discovery.radarButton.backgroundImage), `${viewport.label}: Stop live radar is not using the requested purple treatment (${JSON.stringify(discovery.radarButton)}).`);
        invariant(/1 shopping now/i.test(discovery.shoppingPresence.count) && discovery.shoppingPresence.members.some(name => /Family Member \(You\)/i.test(name)) && discovery.shoppingPresence.actionPressed === 'true', `${viewport.label}: starting the radar did not publish the current shopper with their profile (${JSON.stringify(discovery.shoppingPresence)}).`);
        invariant(discovery.shoppingPresence.members.some(name => /Since .+ · (just now|\d+ min|\d+h)/i.test(name)), `${viewport.label}: live shopper does not show a start clock and elapsed time (${JSON.stringify(discovery.shoppingPresence)}).`);
        invariant(discovery.chooserOptions === 0 && !discovery.chooserVisible, `${viewport.label}: shop chooser opened before the user requested it.`);

        await session.evaluate(`import('/src/core/stateStore.js').then(({ setCloudMembers }) => setCloudMembers([{
            id: 'remote-shopper',
            name: 'Alex Remote',
            email: 'alex@example.com',
            photo: null,
            shoppingDevices: [{
                id: 'alex-phone',
                label: 'Alex phone',
                active: true,
                startedAt: Date.now() - 7 * 60 * 1000,
                updatedAt: Date.now()
            }]
        }]))`);
        const sharedShopper = await waitFor(session, `(() => {
            const count = document.querySelector('#shopping-presence-count')?.textContent || '';
            const members = [...document.querySelectorAll('#shopping-presence-list [data-shopping-member]')].map(row => row.textContent);
            return /2 shopping now/i.test(count) && members.some(member => /Alex Remote/i.test(member))
                ? { count, members }
                : null;
        })()`, 'another room member shopping');
        invariant(sharedShopper.members.some(member => /Alex Remote[\s\S]*Since .+ · 7 min/i.test(member)), `${viewport.label}: another member's live radar did not show their name and trip age (${JSON.stringify(sharedShopper)}).`);

        await session.evaluate(`window.location.hash = '#dashboard'`);
        const dashboardSharedShopper = await waitFor(session, `(() => {
            const count = document.querySelector('#dashboard-shopping-count')?.textContent || '';
            const members = [...document.querySelectorAll('#dashboard-shopping-members [data-shopping-member]')].map(row => row.textContent);
            return /2 active/i.test(count) && members.some(member => /Alex Remote/i.test(member))
                ? { count, members }
                : null;
        })()`, 'remote shopper in Home room activity');
        invariant(
            /2 active/i.test(dashboardSharedShopper.count)
                && dashboardSharedShopper.members.some(member => /Alex Remote/i.test(member))
                && dashboardSharedShopper.members.some(member => /Family Member \(You\)/i.test(member)),
            `${viewport.label}: Home Shopping now did not retain both active room members (${JSON.stringify(dashboardSharedShopper)}).`
        );
        invariant(
            dashboardSharedShopper.members.some(member => /Alex Remote[\s\S]*Since .+[\s\S]*Alex phone/i.test(member)),
            `${viewport.label}: Home Shopping now omitted the remote shopper details (${JSON.stringify(dashboardSharedShopper)}).`
        );
        await session.evaluate(`window.location.hash = '#map'`);
        await waitFor(session, `Boolean(document.querySelector('#shopping-presence-action'))`, 'Map room activity after Home');

        await session.evaluate(`import('/src/core/stateStore.js').then(({ setLocalMembers }) => setLocalMembers([{
            id: 'alex-nearby-stale',
            name: 'Alex Remote',
            email: 'alex@example.com',
            source: 'local',
            shoppingDevices: [{
                id: 'alex-phone',
                label: 'Alex phone',
                active: false,
                updatedAt: Date.now() - 60 * 1000
            }]
        }]))`);
        const hybridCloudShopper = await waitFor(session, `(() => {
            const count = document.querySelector('#shopping-presence-count')?.textContent || '';
            const members = [...document.querySelectorAll('#shopping-presence-list [data-shopping-member]')].map(row => row.textContent);
            return /2 shopping now/i.test(count) && members.some(member => /Alex Remote/i.test(member))
                ? { count, members }
                : null;
        })()`, 'newer cloud presence surviving a stale nearby roster');
        invariant(/2 shopping now/i.test(hybridCloudShopper.count), `${viewport.label}: stale nearby presence masked a newer cloud shopper (${JSON.stringify(hybridCloudShopper)}).`);

        await session.evaluate(`import('/src/core/stateStore.js').then(({ setCloudMembers, setLocalMembers }) => {
            const now = Date.now();
            const oldLeaseAt = now - 60 * 1000;
            setCloudMembers([{
                id: 'remote-shopper',
                name: 'Alex Remote',
                email: 'alex@example.com',
                source: 'cloud',
                shoppingDevices: [{ id: 'alex-nearby-phone', active: false, updatedAt: oldLeaseAt }],
                shoppingLeaseActive: false,
                shoppingLeaseStartedAt: null,
                shoppingLeaseDeviceIds: [],
                shoppingLeaseUpdatedAt: {
                    seconds: Math.floor(oldLeaseAt / 1000),
                    nanoseconds: (oldLeaseAt % 1000) * 1000000
                }
            }]);
            setLocalMembers([{
                id: 'alex-nearby-active',
                name: 'Alex Remote',
                email: 'alex@example.com',
                source: 'local',
                deviceId: 'alex-nearby-phone',
                deviceLabel: 'Android phone',
                shoppingActive: true,
                shoppingStartedAt: now - 2 * 60 * 1000,
                shoppingUpdatedAt: now
            }]);
        })`);
        const hybridNearbyShopper = await waitFor(session, `(async () => {
            const { state } = await import('/src/core/stateStore.js');
            const count = document.querySelector('#shopping-presence-count')?.textContent || '';
            const members = [...document.querySelectorAll('#shopping-presence-list [data-shopping-member]')].map(row => row.textContent);
            const remote = state.familyMembers.find(member => member.email === 'alex@example.com');
            return remote?.shoppingActive
                ? { count, members, remote }
                : null;
        })()`, 'active nearby presence surviving a serialized inactive cloud lease');
        invariant(/2 shopping now/i.test(hybridNearbyShopper.count) && hybridNearbyShopper.members.some(member => /Alex Remote[\s\S]*Android phone/i.test(member)), `${viewport.label}: serialized inactive cloud lease masked an active nearby shopper (${JSON.stringify(hybridNearbyShopper)}).`);

        await session.evaluate(`window.location.hash = '#dashboard'`);
        const hybridDashboardShopper = await waitFor(session, `(() => {
            const count = document.querySelector('#dashboard-shopping-count')?.textContent || '';
            const members = [...document.querySelectorAll('#dashboard-shopping-members [data-shopping-member]')].map(row => row.textContent);
            return /2 active/i.test(count) && members.some(member => /Alex Remote[\\s\\S]*Android phone/i.test(member))
                ? { count, members }
                : null;
        })()`, 'hybrid remote shopper in Home room activity');
        invariant(
            hybridDashboardShopper.members.some(member => /Alex Remote[\s\S]*Since /i.test(member)),
            `${viewport.label}: Home Shopping now masked the hybrid remote shopper (${JSON.stringify(hybridDashboardShopper)}).`
        );

        await waitFor(session, `(() => {
            const cards = [...document.querySelectorAll('[data-hero-cart-view]')];
            return cards.length === 4 && cards.every(card => {
                const image = card.querySelector('img');
                return image?.complete && image.naturalWidth > 0 && image.naturalHeight > 0;
            });
        })()`, 'loaded dashboard hero cards');
        const phoneHero = await inspectDashboardHero(session);
        invariant(JSON.stringify(phoneHero.views) === JSON.stringify(HERO_CARD_VIEWS), `${viewport.label}: Home hero card order or view contracts changed (${JSON.stringify(phoneHero)}).`);
        invariant(
            phoneHero.accessibleNames.slice(0, 3).every(name => /preview/i.test(name) && !/cart/i.test(name))
                && /open .*cart/i.test(phoneHero.accessibleNames[3]),
            `${viewport.label}: Home hero card accessible actions do not distinguish previews from cart navigation (${JSON.stringify(phoneHero.accessibleNames)}).`
        );
        invariant(JSON.stringify(phoneHero.images.map(image => image.file)) === JSON.stringify(HERO_IMAGE_FILES), `${viewport.label}: Home hero image order changed (${JSON.stringify(phoneHero.images)}).`);
        invariant(phoneHero.images.every(image => image.complete && image.naturalWidth > 0 && image.naturalHeight > 0 && image.objectFit === 'cover' && image.pathname.includes('/assets/hero images/')), `${viewport.label}: a Home hero image failed to load or crop correctly (${JSON.stringify(phoneHero.images)}).`);
        invariant(
            phoneHero.overlays.length === 4 && phoneHero.overlays.every(overlay => overlay.frameFree),
            `${viewport.label}: a Home hero card metadata overlay still paints a visible container frame (${JSON.stringify(phoneHero.overlays)}).`
        );
        invariant(
            phoneHero.overlays.every((overlay, index) => (
                overlay.view === HERO_CARD_VIEWS[index]
                && overlay.label.text === phoneHero.labels[index]
                && /^\d+ items?$/.test(overlay.count.text)
                && overlay.label.visibleAndContained
                && overlay.count.visibleAndContained
            )),
            `${viewport.label}: Home hero card label or count is hidden or escapes its transparent overlay (${JSON.stringify(phoneHero.overlays)}).`
        );
        invariant(
            phoneHero.overlays.every(overlay => overlay.count.bareTextOnly && !overlay.arrowExists),
            `${viewport.label}: Home hero count regained a chip container or a card arrow is still rendered (${JSON.stringify(phoneHero.overlays)}).`
        );
        if (viewport.width === 320) {
            const notFoundOverlay = phoneHero.overlays.find(overlay => overlay.view === 'not_found');
            const isDarkNonWhite = channels => channels.length === 3
                && channels.every(Number.isFinite)
                && ((channels[0] * 299 + channels[1] * 587 + channels[2] * 114) / 1000) < 160
                && channels.some(channel => channel < 235);
            invariant(
                phoneHero.scrollY <= 1
                    && phoneHero.bottomNav?.position === 'fixed'
                    && phoneHero.bottomNav?.display !== 'none'
                    && phoneHero.bottomNav?.visibility === 'visible'
                    && phoneHero.overlays.every((overlay, index) => (
                        overlay.metaContainedInCard
                        && overlay.metaRect?.bottom <= phoneHero.bottomNav.top - 1
                        && overlay.count.rect?.bottom <= phoneHero.bottomNav.top - 1
                        && parseFloat(overlay.paint.top) > 0
                        && parseFloat(overlay.paint.top) <= 16.5
                        && Math.abs((overlay.metaRect.top - phoneHero.cards[index].top) - parseFloat(overlay.paint.top)) <= 1
                    )),
                `${viewport.label}: top-positioned Home hero metadata is clipped by the fixed bottom navigation at initial scroll (${JSON.stringify({ scrollY: phoneHero.scrollY, bottomNav: phoneHero.bottomNav, overlays: phoneHero.overlays })}).`
            );
            invariant(
                notFoundOverlay
                    && isDarkNonWhite(notFoundOverlay.paint.colorRgb)
                    && isDarkNonWhite(notFoundOverlay.count.colorRgb),
                `${viewport.label}: Cannot find hero metadata and count are not using a dark, non-white contrast color (${JSON.stringify(notFoundOverlay)}).`
            );
        }
        invariant(!phoneHero.hasOpenRadarButton, `${viewport.label}: the removed Open radar hero button is still rendered.`);
        invariant(phoneHero.rail?.gridAutoFlow === 'column' && /auto|scroll/.test(phoneHero.rail.overflowX) && /x/.test(phoneHero.rail.scrollSnapType), `${viewport.label}: Home hero cards are not a horizontal snap carousel (${JSON.stringify(phoneHero.rail)}).`);
        invariant(phoneHero.rail.scrollWidth > phoneHero.rail.clientWidth + 24, `${viewport.label}: Home hero carousel does not expose additional cards to slide to (${JSON.stringify(phoneHero.rail)}).`);
        invariant(phoneHero.cards.length === 4 && phoneHero.cards.every((card, index, cards) => (
            card.width >= 200
            && card.width <= viewport.width - 32
            && card.height >= 44
            && card.scrollSnapAlign === 'start'
            && Math.abs(card.top - cards[0].top) < 1
        )), `${viewport.label}: Home hero cards are clipped, undersized, or not aligned (${JSON.stringify(phoneHero.cards)}).`);
        invariant(!phoneHero.horizontalOverflow, `${viewport.label}: Home hero carousel overflows the phone page (${JSON.stringify(phoneHero)}).`);

        await session.evaluate(`(() => {
            const rail = document.querySelector('#dashboard-hero-cards');
            if (rail) rail.scrollLeft = rail.scrollWidth;
        })()`);
        await delay(80);
        const heroScrollLeft = await session.evaluate(`document.querySelector('#dashboard-hero-cards')?.scrollLeft || 0`);
        invariant(heroScrollLeft > 0, `${viewport.label}: Home hero carousel did not slide horizontally.`);
        await session.evaluate(`(() => {
            const rail = document.querySelector('#dashboard-hero-cards');
            if (rail) rail.scrollLeft = 0;
        })()`);

        await session.send('Emulation.setDeviceMetricsOverride', {
            width: 1280,
            height: 800,
            deviceScaleFactor: 1,
            mobile: false,
            screenWidth: 1280,
            screenHeight: 800
        });
        await delay(120);
        const desktopHero = await inspectDashboardHero(session);
        invariant(desktopHero.viewportWidth === 1280 && JSON.stringify(desktopHero.views) === JSON.stringify(HERO_CARD_VIEWS), `${viewport.label}: Home hero did not retain all four cards on desktop (${JSON.stringify(desktopHero)}).`);
        invariant(JSON.stringify(desktopHero.images.map(image => image.file)) === JSON.stringify(HERO_IMAGE_FILES) && desktopHero.images.every(image => image.complete && image.naturalWidth > 0 && image.naturalHeight > 0 && image.objectFit === 'cover'), `${viewport.label}: Home hero images failed after the desktop reflow (${JSON.stringify(desktopHero.images)}).`);
        invariant(
            desktopHero.overlays.length === 4 && desktopHero.overlays.every(overlay => overlay.frameFree),
            `${viewport.label}: a desktop Home hero metadata overlay regained a background, border, filter, blur, or shadow (${JSON.stringify(desktopHero.overlays)}).`
        );
        invariant(
            desktopHero.overlays.every((overlay, index) => (
                overlay.view === HERO_CARD_VIEWS[index]
                && overlay.label.text === desktopHero.labels[index]
                && /^\d+ items?$/.test(overlay.count.text)
                && overlay.label.visibleAndContained
                && overlay.count.visibleAndContained
            )),
            `${viewport.label}: desktop Home hero label or count is hidden or outside its card metadata bounds (${JSON.stringify(desktopHero.overlays)}).`
        );
        invariant(
            desktopHero.overlays.every(overlay => overlay.count.bareTextOnly && !overlay.arrowExists),
            `${viewport.label}: desktop Home hero count regained a chip container or a card arrow is still rendered (${JSON.stringify(desktopHero.overlays)}).`
        );
        invariant(!desktopHero.hasOpenRadarButton, `${viewport.label}: the removed Open radar hero button returned on desktop.`);
        invariant(desktopHero.hero && desktopHero.rail && desktopHero.rail.left >= desktopHero.hero.left && desktopHero.rail.right <= desktopHero.hero.right + 1, `${viewport.label}: Home hero rail escapes the desktop hero panel (${JSON.stringify(desktopHero)}).`);
        invariant(desktopHero.cards.length === 4 && desktopHero.cards.every((card, index, cards) => card.width >= 145 && card.height >= 44 && Math.abs(card.top - cards[0].top) < 1), `${viewport.label}: Home hero desktop cards are cramped or misaligned (${JSON.stringify(desktopHero.cards)}).`);
        invariant(!desktopHero.horizontalOverflow, `${viewport.label}: Home hero carousel overflows the desktop page (${JSON.stringify(desktopHero)}).`);

        const desktopHighPopup = await openDashboardHeroPopup(session, { view: 'high', ids: [1] }, 'desktop High priority hero popup');
        invariant(
            desktopHighPopup.viewport.width === 1280
                && desktopHighPopup.itemText.length === 1
                && /Milk/i.test(desktopHighPopup.itemText[0])
                && desktopHighPopup.contentRect?.left >= -1
                && desktopHighPopup.contentRect?.right <= desktopHighPopup.viewport.width + 1
                && desktopHighPopup.contentRect?.top >= -1
                && desktopHighPopup.contentRect?.bottom <= desktopHighPopup.viewport.height + 1,
            `${viewport.label}: High priority popup is clipped or incorrect on desktop (${JSON.stringify(desktopHighPopup)}).`
        );
        const closedDesktopHighPopup = await closeDashboardHeroPopup(session, 'high', 'closed desktop High priority hero popup');
        invariant(closedDesktopHighPopup.hash === '#dashboard' && closedDesktopHighPopup.focusReturned, `${viewport.label}: desktop hero popup did not close back to its card (${JSON.stringify(closedDesktopHighPopup)}).`);
        await session.send('Emulation.setDeviceMetricsOverride', {
            width: viewport.width,
            height: viewport.height,
            deviceScaleFactor: 2,
            mobile: true,
            screenWidth: viewport.width,
            screenHeight: viewport.height
        });
        await delay(100);
        await session.evaluate(`window.location.hash = '#map'`);
        await waitFor(session, `Boolean(document.querySelector('#shopping-presence-action'))`, 'Map after hybrid Home presence');

        await session.evaluate(`import('/src/core/stateStore.js').then(({ setCloudMembers, setLocalMembers }) => {
            setCloudMembers([]);
            setLocalMembers([]);
        })`);
        await waitFor(session, `/1 shopping now/i.test(document.querySelector('#shopping-presence-count')?.textContent || '')`, 'remote shopper cleanup');

        await session.evaluate(`document.querySelector('#shop-discovery-choose')?.click()`);
        const chooser = await waitFor(session, `(() => {
            const options = document.querySelectorAll('#store-selector-list .store-option').length;
            const visible = !document.querySelector('#store-selector-modal')?.classList.contains('pointer-events-none');
            return options === 2 && visible ? { options, visible } : null;
        })()`, 'user-requested shop chooser');
        invariant(chooser.options === 2 && chooser.visible, `${viewport.label}: shop chooser did not offer both nearby shops after the user requested it.`);

        await session.evaluate(`document.querySelector('#store-selector-list .store-option')?.click()`);
        const selection = await waitFor(session, `(() => {
            const selected = document.querySelector('#selected-shop-label')?.textContent || '';
            const route = document.querySelector('#route-info-badge');
            const routeText = document.querySelector('#route-info-text')?.textContent || '';
            if (!selected.includes('Alpha Supermarket') || route?.classList.contains('hidden') || !routeText.includes('road route')) return null;
            return {
                selected,
                routeText,
                selectionActionsVisible: !document.querySelector('#shop-selection-actions')?.classList.contains('hidden'),
                selectedCardCount: document.querySelectorAll('#nearby-stores-list button[aria-pressed="true"]').length,
                selectedVoice: window.__spoken.find(entry => entry.text.startsWith('You are near Alpha Supermarket')) || null,
                speechCount: window.__spoken.length,
                notificationCount: window.__notifications.length
            };
        })()`, 'selected-shop route');
        invariant(selection.selectionActionsVisible && selection.selectedCardCount === 1, `${viewport.label}: selected shop controls were not reflected in the map UI.`);
        invariant(!selection.selectedVoice && selection.speechCount === discovery.speechCount, `${viewport.label}: selecting a shop repeated the spoken alert.`);
        invariant(selection.notificationCount === discovery.notificationCount, `${viewport.label}: selecting a shop repeated the system notification.`);

        const mapOverflowAfter = await inspectOverflow(session);
        invariant(!mapOverflowAfter.horizontalOverflow, `${viewport.label}: Map shell overflows horizontally after discovery (${JSON.stringify(mapOverflowAfter)}).`);

        await session.evaluate(`location.hash = '#analytics'`);
        await waitFor(session, `Boolean(document.querySelector('[data-analytics-content]'))`, 'Analytics view');
        await waitFor(session, `document.querySelectorAll('canvas').length >= 4`, 'Analytics charts');
        await delay(400);
        const analytics = await session.evaluate(`(() => {
            const copy = document.body.innerText.toLowerCase();
            return {
                title: document.querySelector('section[data-analytics-view] h2')?.textContent,
                charts: [...document.querySelectorAll('canvas')].map(canvas => canvas.id),
                hasPurchasesMetric: copy.includes('purchases'),
                hasTopCategory: copy.includes('top category'),
                hasPopularItems: copy.includes('most purchased items'),
                hasRecentActivity: copy.includes('recent purchases'),
                hasLifetimeActivity: copy.includes('lifetime room activity'),
                hasLifetimePurchases: copy.includes('lifetime purchase history'),
                lifetimePurchases: document.querySelectorAll('[data-lifetime-purchases] ol > li').length,
                lifetimePurchaseAvatars: document.querySelectorAll('[data-lifetime-purchases] [data-activity-avatar]').length,
                recentPurchaseRows: document.querySelectorAll('[data-recent-purchases] ol > li').length,
                recentPurchaseAvatars: document.querySelectorAll('[data-recent-purchases] [data-activity-avatar]').length,
                recentPurchaseCopy: document.querySelector('[data-recent-purchases]')?.textContent || '',
                recentDeviceLabels: [...document.querySelectorAll('[data-recent-purchases] [data-device-label]')].map(node => node.textContent.trim()),
                lifetimeEvents: document.querySelectorAll('[data-lifetime-activity] ol > li').length,
                lifetimeAvatars: document.querySelectorAll('[data-lifetime-activity] [data-activity-avatar]').length,
                lifetimeCopy: document.querySelector('[data-lifetime-activity]')?.textContent || '',
                lifetimeActivityDeviceLabels: [...document.querySelectorAll('[data-lifetime-activity] [data-device-label]')].map(node => node.textContent.trim()),
                lifetimePurchaseCopy: document.querySelector('[data-lifetime-purchases]')?.textContent || '',
                lifetimePurchaseDeviceLabels: [...document.querySelectorAll('[data-lifetime-purchases] [data-device-label]')].map(node => node.textContent.trim()),
                hasSevenDayRange: Boolean(document.querySelector('[data-analytics-range="7d"]')),
                hasItemFilter: Boolean(document.querySelector('[data-analytics-item-filter]')),
                structuredFilterCount: document.querySelectorAll('[data-analytics-filter]').length
            };
        })()`);
        const analyticsOverflow = await inspectOverflow(session);
        invariant(!analyticsOverflow.horizontalOverflow, `${viewport.label}: Analytics shell overflows horizontally (${JSON.stringify(analyticsOverflow)}).`);
        invariant(analytics.charts.length >= 4, `${viewport.label}: expected 4 Analytics charts.`);
        invariant(analytics.hasPurchasesMetric && analytics.hasTopCategory && analytics.hasPopularItems && analytics.hasRecentActivity && analytics.hasLifetimeActivity && analytics.hasLifetimePurchases && analytics.lifetimeEvents >= 1, `${viewport.label}: detailed lifetime Analytics, purchases, or room activity sections are missing (${JSON.stringify(analytics)}).`);
        invariant(analytics.lifetimePurchases === 24 && analytics.lifetimePurchaseAvatars === 24, `${viewport.label}: the complete uncapped purchase history was not rendered with shopper profiles (${JSON.stringify(analytics)}).`);
        invariant(analytics.recentPurchaseRows >= 2 && analytics.recentPurchaseAvatars === analytics.recentPurchaseRows && /everyone in this room/i.test(analytics.recentPurchaseCopy) && /Bought by Alex/i.test(analytics.recentPurchaseCopy) && /Bought by Sam/i.test(analytics.recentPurchaseCopy), `${viewport.label}: Recent purchases is not presenting the shared room history with each shopper's profile (${JSON.stringify(analytics)}).`);
        invariant(analytics.lifetimeAvatars === analytics.lifetimeEvents, `${viewport.label}: lifetime activity is missing room-member profile pictures (${JSON.stringify(analytics)}).`);
        invariant(analytics.recentDeviceLabels.length === analytics.recentPurchaseRows && analytics.recentDeviceLabels.includes('Unknown device') && analytics.recentDeviceLabels.includes('Android phone') && analytics.recentDeviceLabels.includes('iPhone'), `${viewport.label}: Recent purchases is missing captured or legacy-fallback device labels (${JSON.stringify(analytics)}).`);
        invariant(analytics.lifetimeActivityDeviceLabels.length === analytics.lifetimeEvents && analytics.lifetimeActivityDeviceLabels.includes('Android phone'), `${viewport.label}: Lifetime room activity is missing device-identity labels (${JSON.stringify(analytics)}).`);
        invariant(analytics.lifetimePurchaseDeviceLabels.length === analytics.lifetimePurchases && analytics.lifetimePurchaseDeviceLabels.includes('Unknown device') && analytics.lifetimePurchaseDeviceLabels.includes('Android phone') && analytics.lifetimePurchaseDeviceLabels.includes('iPhone'), `${viewport.label}: Lifetime purchase history is missing captured or legacy-fallback device labels (${JSON.stringify(analytics)}).`);
        invariant(analytics.hasSevenDayRange, `${viewport.label}: Analytics is missing the 7-day date filter.`);
        invariant(analytics.hasItemFilter && analytics.structuredFilterCount === 2, `${viewport.label}: item, category, or shopper analytics filters are missing (${JSON.stringify(analytics)}).`);

        await session.evaluate(`document.querySelector('[data-analytics-range="7d"]')?.click()`);
        await waitFor(session, `document.querySelector('[data-analytics-range="7d"]')?.getAttribute('aria-pressed') === 'true'`, '7-day Analytics range');
        await session.evaluate(`document.querySelector('[data-analytics-range="30d"]')?.click()`);
        await waitFor(session, `document.querySelector('[data-analytics-range="30d"]')?.getAttribute('aria-pressed') === 'true'`, 'default 30-day Analytics range');

        await session.evaluate(`(() => {
            const input = document.querySelector('[data-analytics-item-filter]');
            input.value = 'Milk';
            input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await waitFor(session, `document.querySelector('[data-analytics-content] footer')?.textContent.includes('Showing 5 in this period from 24 recorded purchases')`, 'item-filtered analytics');

        await session.evaluate(`location.hash = '#network'`);
        await waitFor(session, `Boolean(document.querySelector('#join-pin'))`, 'Network view');
        const networkLayout = await session.evaluate(`(() => {
            const visibleButtons = [...document.querySelectorAll('#app-router-view button')]
                .filter(button => {
                    const rect = button.getBoundingClientRect();
                    return rect.width > 0 && rect.height > 0;
                });
            const install = document.querySelector('#network-install-pwa-btn');
            const installRect = install?.getBoundingClientRect();
            return {
                installVisible: Boolean(installRect && installRect.width > 0 && installRect.height >= 44),
                buttonsFit: visibleButtons.every(button => {
                    const rect = button.getBoundingClientRect();
                    return rect.left >= -1 && rect.right <= window.innerWidth + 1 && rect.height >= 43.5;
                }),
                invalidButtons: visibleButtons.map(button => {
                    const rect = button.getBoundingClientRect();
                    return { id: button.id, text: button.textContent.trim(), left: Math.round(rect.left), right: Math.round(rect.right), height: Math.round(rect.height) };
                }).filter(button => button.left < -1 || button.right > window.innerWidth + 1 || button.height < 44),
                actionCount: visibleButtons.length
            };
        })()`);
        const networkOverflow = await inspectOverflow(session);
        invariant(!networkOverflow.horizontalOverflow && networkLayout.buttonsFit, `${viewport.label}: Sharing controls overflow or miss the 44px touch target (${JSON.stringify({ networkOverflow, networkLayout })}).`);
        invariant(networkLayout.installVisible, `${viewport.label}: the PWA install button is not visible or touch-friendly.`);
        await session.evaluate(`document.querySelector('#app-router-view button[onclick*="showInviteModal"]')?.click()`);
        const inviteFocused = await waitFor(session, `!document.querySelector('#invite-modal')?.classList.contains('hidden') && document.activeElement?.id === 'invite-email-input'`, 'focused invite modal');
        invariant(inviteFocused, `${viewport.label}: invite modal did not open with keyboard focus.`);
        const inviteActions = await session.evaluate(`(() => {
            const modal = document.querySelector('#invite-modal');
            const content = document.querySelector('#invite-modal-content');
            const actions = modal?.querySelector('.invite-modal-actions');
            const cancel = modal?.querySelector('#invite-modal-cancel');
            const send = modal?.querySelector('#invite-modal-send');
            const contentRect = content?.getBoundingClientRect();
            const actionsRect = actions?.getBoundingClientRect();
            const measure = button => {
                if (!button) return null;
                const rect = button.getBoundingClientRect();
                const range = document.createRange();
                range.selectNodeContents(button);
                const textRect = range.getBoundingClientRect();
                const style = getComputedStyle(button);
                return {
                    text: button.textContent.trim(),
                    left: rect.left,
                    right: rect.right,
                    top: rect.top,
                    bottom: rect.bottom,
                    width: rect.width,
                    height: rect.height,
                    paddingLeft: parseFloat(style.paddingLeft) || 0,
                    paddingRight: parseFloat(style.paddingRight) || 0,
                    textLeftInset: textRect.left - rect.left,
                    textRightInset: rect.right - textRect.right,
                    textCenterDeltaX: Math.abs(((textRect.left + textRect.right) / 2) - ((rect.left + rect.right) / 2)),
                    textCenterDeltaY: Math.abs(((textRect.top + textRect.bottom) / 2) - ((rect.top + rect.bottom) / 2)),
                    clipped: button.scrollWidth > button.clientWidth + 1 || button.scrollHeight > button.clientHeight + 1
                };
            };
            return {
                content: contentRect ? {
                    left: contentRect.left,
                    right: contentRect.right,
                    width: contentRect.width
                } : null,
                actions: actionsRect ? {
                    left: actionsRect.left,
                    right: actionsRect.right,
                    width: actionsRect.width,
                    display: getComputedStyle(actions).display
                } : null,
                buttons: [measure(cancel), measure(send)]
            };
        })()`);
        invariant(
            inviteActions.buttons.every(Boolean)
                && inviteActions.buttons[0].text === 'Cancel'
                && inviteActions.buttons[1].text === 'Send invite'
                && inviteActions.actions?.display === 'grid',
            `${viewport.label}: invite modal actions are missing or mislabeled (${JSON.stringify(inviteActions)}).`
        );
        invariant(
            inviteActions.content.left >= -1
                && inviteActions.content.right <= viewport.width + 1
                && inviteActions.buttons.every(button => (
                    button.height >= 44
                    && button.left >= inviteActions.actions.left
                    && button.right <= inviteActions.actions.right
                    && button.paddingLeft >= 16
                    && button.paddingRight >= 16
                    && button.textLeftInset >= 15
                    && button.textRightInset >= 15
                    && button.textCenterDeltaX <= 1.5
                    && button.textCenterDeltaY <= 2
                    && !button.clipped
                ))
                && Math.abs(inviteActions.buttons[0].width - inviteActions.buttons[1].width) <= 1
                && inviteActions.buttons[1].left - inviteActions.buttons[0].right >= 8,
            `${viewport.label}: Cancel or Send invite lacks centered text padding or overflows the modal (${JSON.stringify(inviteActions)}).`
        );
        await session.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await waitFor(session, `document.querySelector('#invite-modal')?.classList.contains('hidden')`, 'invite modal dismissal');

        await session.send('Emulation.setUserAgentOverride', {
            userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
            platform: 'iPhone'
        });
        await session.evaluate(`window.dispatchEvent(new Event('pwa-install-state-changed'))`);
        const iphoneInstallAction = await waitFor(session, `(() => {
            const state = window.getPWAInstallState?.();
            const button = document.querySelector('#network-install-pwa-btn');
            const detail = document.querySelector('#network-install-detail')?.textContent || '';
            return state?.platform === 'ios' && state.deviceName === 'iPhone' && !button?.disabled && /iPhone step-by-step Home Screen guide/i.test(detail)
                ? { state, label: button.getAttribute('aria-label'), detail }
                : null;
        })()`, 'iPhone install action');
        invariant(/Install Geo Go/i.test(iphoneInstallAction.label), `${viewport.label}: the iPhone install action lost its install label (${JSON.stringify(iphoneInstallAction)}).`);

        await session.evaluate(`(() => {
            const button = document.querySelector('#network-install-pwa-btn');
            button.focus();
            button.click();
        })()`);
        const iphoneInstallGuide = await waitFor(session, `(() => {
            const modal = document.querySelector('#ios-pwa-modal');
            const steps = [...(modal?.querySelectorAll('ol > li') || [])];
            if (modal?.getAttribute('aria-hidden') !== 'false' || document.activeElement?.id !== 'ios-pwa-done') return null;
            return {
                title: document.querySelector('#ios-pwa-title')?.textContent.trim() || '',
                intro: document.querySelector('#ios-pwa-intro')?.textContent.trim() || '',
                numbers: steps.map(step => step.firstElementChild?.textContent.trim() || ''),
                headings: steps.map(step => step.querySelector('h3')?.textContent.trim() || ''),
                copy: modal.textContent.replace(/\\s+/g, ' ').trim(),
                shareCopy: document.querySelector('#ios-pwa-share-step')?.textContent.trim() || '',
                doneFocused: document.activeElement?.id === 'ios-pwa-done'
            };
        })()`, 'focused iPhone install guide');
        invariant(
            iphoneInstallGuide.title === 'Add Geo Go to your iPhone'
                && /three steps in Safari/i.test(iphoneInstallGuide.intro)
                && iphoneInstallGuide.numbers.join(',') === '1,2,3'
                && iphoneInstallGuide.headings.join('|') === 'Open Share|Choose Add to Home Screen|Confirm Add'
                && /Share button in the Safari toolbar/i.test(iphoneInstallGuide.shareCopy)
                && /Add to Home Screen/i.test(iphoneInstallGuide.copy)
                && /Open as Web App/i.test(iphoneInstallGuide.copy)
                && /Geo Go will appear on your Home Screen/i.test(iphoneInstallGuide.copy)
                && iphoneInstallGuide.doneFocused,
            `${viewport.label}: the iPhone guide is missing its three numbered steps, install copy, or initial Done focus (${JSON.stringify(iphoneInstallGuide)}).`
        );

        await session.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
        const iphoneEscapeDismissed = await waitFor(session, `document.querySelector('#ios-pwa-modal')?.getAttribute('aria-hidden') === 'true' && document.activeElement?.id === 'network-install-pwa-btn'`, 'Escape dismissal and iPhone install focus restoration');
        invariant(iphoneEscapeDismissed, `${viewport.label}: Escape did not dismiss the iPhone guide and restore focus to Install Geo Go.`);

        await session.evaluate(`(() => {
            const button = document.querySelector('#network-install-pwa-btn');
            button.focus();
            button.click();
        })()`);
        await waitFor(session, `document.querySelector('#ios-pwa-modal')?.getAttribute('aria-hidden') === 'false' && document.activeElement?.id === 'ios-pwa-done'`, 'reopened iPhone install guide');
        await session.evaluate(`document.querySelector('#ios-pwa-modal button[aria-label="Close iPhone installation guide"]')?.click()`);
        const iphoneCloseDismissed = await waitFor(session, `document.querySelector('#ios-pwa-modal')?.getAttribute('aria-hidden') === 'true' && document.activeElement?.id === 'network-install-pwa-btn'`, 'close-button dismissal and iPhone install focus restoration');
        invariant(iphoneCloseDismissed, `${viewport.label}: the close button did not dismiss the iPhone guide and restore focus to Install Geo Go.`);

        await session.send('Emulation.setUserAgentOverride', {
            userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
            platform: 'MacIntel'
        });
        await session.evaluate(`window.dispatchEvent(new Event('pwa-install-state-changed'))`);
        const ipadInstallAction = await waitFor(session, `(() => {
            const state = window.getPWAInstallState?.();
            const detail = document.querySelector('#network-install-detail')?.textContent || '';
            return state?.platform === 'ios' && state.deviceName === 'iPad' && /iPad step-by-step Home Screen guide/i.test(detail)
                ? { state, detail, touchPoints: navigator.maxTouchPoints }
                : null;
        })()`, 'desktop-style iPadOS install detection');
        invariant(ipadInstallAction.touchPoints > 1, `${viewport.label}: the desktop-style iPadOS fixture did not expose touch input (${JSON.stringify(ipadInstallAction)}).`);
        await session.evaluate(`(() => {
            const button = document.querySelector('#network-install-pwa-btn');
            button.focus();
            button.click();
        })()`);
        const ipadInstallGuide = await waitFor(session, `(() => {
            const modal = document.querySelector('#ios-pwa-modal');
            const title = document.querySelector('#ios-pwa-title')?.textContent.trim() || '';
            const intro = document.querySelector('#ios-pwa-intro')?.textContent.trim() || '';
            return modal?.getAttribute('aria-hidden') === 'false' && document.activeElement?.id === 'ios-pwa-done' && title === 'Add Geo Go to your iPad'
                ? { title, intro }
                : null;
        })()`, 'desktop-style iPadOS install guide');
        invariant(/three steps in Safari/i.test(ipadInstallGuide.intro), `${viewport.label}: desktop-style iPadOS did not open the iPad Safari guide (${JSON.stringify(ipadInstallGuide)}).`);
        await session.evaluate(`document.querySelector('#ios-pwa-done')?.click()`);
        await waitFor(session, `document.querySelector('#ios-pwa-modal')?.getAttribute('aria-hidden') === 'true' && document.activeElement?.id === 'network-install-pwa-btn'`, 'iPad install guide dismissal');

        await session.send('Emulation.setUserAgentOverride', {
            userAgent: 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36',
            platform: 'Android'
        });
        await session.evaluate(`(() => {
            window.__pwaInstallProbe = { promptCalls: 0, userChoiceReads: 0, defaultPrevented: false };
            let resolveUserChoice;
            const userChoice = new Promise(resolve => { resolveUserChoice = resolve; });
            const promptEvent = new Event('beforeinstallprompt', { cancelable: true });
            Object.defineProperties(promptEvent, {
                prompt: {
                    value: async () => {
                        window.__pwaInstallProbe.promptCalls += 1;
                        resolveUserChoice({ outcome: 'accepted', platform: 'web' });
                    }
                },
                userChoice: {
                    get() {
                        window.__pwaInstallProbe.userChoiceReads += 1;
                        return userChoice;
                    }
                }
            });
            window.dispatchEvent(promptEvent);
            window.__pwaInstallProbe.defaultPrevented = promptEvent.defaultPrevented;
        })()`);
        const androidInstallAction = await waitFor(session, `(() => {
            const state = window.getPWAInstallState?.();
            const button = document.querySelector('#network-install-pwa-btn');
            const detail = document.querySelector('#network-install-detail')?.textContent || '';
            return state?.platform === 'android' && state.ready && !button?.disabled && /open the Android app installer/i.test(detail)
                ? { state, detail, defaultPrevented: window.__pwaInstallProbe?.defaultPrevented }
                : null;
        })()`, 'ready Android install prompt');
        invariant(androidInstallAction.defaultPrevented, `${viewport.label}: the simulated beforeinstallprompt event was not captured (${JSON.stringify(androidInstallAction)}).`);
        await session.evaluate(`(() => {
            const button = document.querySelector('#network-install-pwa-btn');
            button.focus();
            button.click();
        })()`);
        const androidInstall = await waitFor(session, `(() => {
            const state = window.getPWAInstallState?.();
            const probe = window.__pwaInstallProbe;
            const button = document.querySelector('#network-install-pwa-btn');
            const label = document.querySelector('#network-install-label')?.textContent.trim() || '';
            const detail = document.querySelector('#network-install-detail')?.textContent.trim() || '';
            const toast = document.querySelector('#toast-message')?.textContent.trim() || '';
            return probe?.promptCalls === 1 && probe.userChoiceReads === 1 && state?.installed
                ? { probe, state, disabled: button?.disabled, label, detail, toast }
                : null;
        })()`, 'accepted Android PWA install state');
        invariant(
            androidInstall.disabled
                && androidInstall.label === 'Geo Go is installed'
                && /Open it from your home screen/i.test(androidInstall.detail)
                && /Adding Geo Go to your phone/i.test(androidInstall.toast),
            `${viewport.label}: pressing Install Geo Go did not invoke and accept the Android installer (${JSON.stringify(androidInstall)}).`
        );

        await session.evaluate(`document.querySelector('#global-search-btn')?.click()`);
        const searchFocused = await waitFor(session, `location.hash === '#cart' && document.activeElement?.id === 'item-input'`, 'global cart search');
        invariant(searchFocused, `${viewport.label}: global search did not open and focus the cart input.`);
        const preferredCart = await session.evaluate(`(() => ({
            ids: [...document.querySelectorAll('[data-cart-item-id]')].map(row => Number(row.dataset.cartItemId)),
            matches: [...document.querySelectorAll('[data-cart-item-id]')].map(row => row.dataset.preferredMatch),
            subtitle: document.querySelector('#cart-list-subtitle')?.textContent || '',
            groupLabel: document.querySelector('#grocery-list > li:first-child')?.textContent || ''
        }))()`);
        invariant(JSON.stringify(preferredCart.ids) === JSON.stringify([1, 2, 3, 4]), `${viewport.label}: preferred-store item order is incorrect (${JSON.stringify(preferredCart)}).`);
        invariant(preferredCart.matches.join(',') === 'true,true,true,false' && /Alpha Supermarket/i.test(preferredCart.subtitle) && /Available at Alpha Supermarket/i.test(preferredCart.groupLabel), `${viewport.label}: preferred-store grouping is not clearly shown (${JSON.stringify(preferredCart)}).`);

        const highPriorityPopup = await openDashboardHeroPopup(session, {
            view: 'high',
            ids: [1]
        }, 'High priority hero popup');
        invariant(
            highPriorityPopup.pendingIntent === null
                && highPriorityPopup.cardTag === 'BUTTON'
                && highPriorityPopup.cardHasPopup === 'dialog'
                && highPriorityPopup.role === 'dialog'
                && highPriorityPopup.closeFocused
                && /High priority/i.test(highPriorityPopup.title)
                && highPriorityPopup.itemText.length === 1
                && /Milk/i.test(highPriorityPopup.itemText[0]),
            `${viewport.label}: High priority card did not open only its dashboard items (${JSON.stringify(highPriorityPopup)}).`
        );
        invariant(
            highPriorityPopup.contentRect
                && highPriorityPopup.contentRect.left >= -1
                && highPriorityPopup.contentRect.right <= highPriorityPopup.viewport.width + 1
                && highPriorityPopup.contentRect.top >= -1
                && highPriorityPopup.contentRect.bottom <= highPriorityPopup.viewport.height + 1
                && highPriorityPopup.closeRect?.width >= 44
                && highPriorityPopup.closeRect?.height >= 44,
            `${viewport.label}: High priority popup is clipped or its close action is too small (${JSON.stringify(highPriorityPopup)}).`
        );
        const scrolledHighPopupList = await session.evaluate(`(() => {
            const list = document.querySelector('#dashboard-hero-popup-list');
            if (!list) return null;
            list.style.height = '2rem';
            list.style.flex = '0 0 2rem';
            list.scrollTop = list.scrollHeight;
            return {
                scrollTop: list.scrollTop,
                scrollHeight: list.scrollHeight,
                clientHeight: list.clientHeight
            };
        })()`);
        invariant(
            scrolledHighPopupList?.scrollHeight > scrolledHighPopupList?.clientHeight
                && scrolledHighPopupList.scrollTop > 0,
            `${viewport.label}: popup list fixture did not become scrollable (${JSON.stringify(scrolledHighPopupList)}).`
        );
        const closedHighPopup = await closeDashboardHeroPopup(session, 'high', 'closed High priority hero popup');
        invariant(closedHighPopup.hash === '#dashboard' && closedHighPopup.focusReturned, `${viewport.label}: closing the High priority popup did not stay on Home or restore card focus (${JSON.stringify(closedHighPopup)}).`);

        const mediumPriorityPopup = await openDashboardHeroPopup(session, {
            view: 'medium',
            ids: [2, 3]
        }, 'Medium priority hero popup');
        invariant(
            mediumPriorityPopup.pendingIntent === null
                && mediumPriorityPopup.cardTag === 'BUTTON'
                && mediumPriorityPopup.cardHasPopup === 'dialog'
                && /Medium priority/i.test(mediumPriorityPopup.title)
                && mediumPriorityPopup.itemText.length === 2
                && mediumPriorityPopup.itemText.some(text => /Bread/i.test(text))
                && mediumPriorityPopup.itemText.some(text => /Apples/i.test(text))
                && mediumPriorityPopup.listScrollTop === 0
                && mediumPriorityPopup.listRect
                && mediumPriorityPopup.firstRowRect
                && mediumPriorityPopup.firstRowRect.top >= mediumPriorityPopup.listRect.top - 1
                && mediumPriorityPopup.firstRowRect.top < mediumPriorityPopup.listRect.bottom,
            `${viewport.label}: Medium priority card did not open only its dashboard items (${JSON.stringify(mediumPriorityPopup)}).`
        );
        await session.evaluate(`(() => {
            const list = document.querySelector('#dashboard-hero-popup-list');
            list?.style.removeProperty('height');
            list?.style.removeProperty('flex');
            if (list) list.scrollTop = 0;
        })()`);
        const closedMediumPopup = await closeDashboardHeroPopup(session, 'medium', 'closed Medium priority hero popup');
        invariant(closedMediumPopup.hash === '#dashboard' && closedMediumPopup.focusReturned, `${viewport.label}: closing the Medium priority popup did not stay on Home or restore card focus (${JSON.stringify(closedMediumPopup)}).`);

        const completeCart = await openDashboardHeroCartView(session, {
            view: 'all',
            status: 'all',
            priority: 'all',
            ids: [1, 2, 3, 4]
        }, 'Open cart hero card');
        invariant(
            completeCart.pendingIntent === null
                && completeCart.heading === 'Items to buy'
                && completeCart.cardContract.tag === 'A'
                && completeCart.cardContract.href === '#cart'
                && completeCart.cardContract.hasPopup === '',
            `${viewport.label}: Open cart was not the sole card navigating to the complete cart (${JSON.stringify(completeCart)}).`
        );

        await session.evaluate(`document.querySelector('[data-cart-item-id="1"] .item-checkbox')?.click()`);
        const completionChoices = await waitFor(session, `(() => {
            const modal = document.querySelector('#confirm-modal');
            const alternate = document.querySelector('#confirm-modal-alternate');
            const confirm = document.querySelector('#confirm-modal-ok');
            if (modal?.classList.contains('pointer-events-none') || alternate?.classList.contains('hidden')) return null;
            const cancel = document.querySelector('#confirm-modal-cancel');
            const content = document.querySelector('#confirm-modal-content');
            const toRect = element => {
                const rect = element.getBoundingClientRect();
                return { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left, width: rect.width, height: rect.height };
            };
            return {
                alternate: alternate.textContent.trim(),
                confirm: confirm.textContent.trim(),
                cancel: cancel.textContent.trim(),
                buttons: [cancel, alternate, confirm].map(toRect),
                content: toRect(content)
            };
        })()`, 'Complete Item choices');
        invariant(completionChoices.cancel === 'Cancel' && completionChoices.alternate === 'Cannot find' && completionChoices.confirm === 'Bought', `${viewport.label}: Complete Item dialog is missing Cancel, Bought, or Cannot find (${JSON.stringify(completionChoices)}).`);
        invariant(completionChoices.buttons.every(button => button.height >= 48 && button.left >= completionChoices.content.left && button.right <= completionChoices.content.right), `${viewport.label}: Complete Item actions are too small or extend outside the dialog (${JSON.stringify(completionChoices)}).`);
        invariant(completionChoices.buttons.every((button, index, buttons) => index === 0 || button.top >= buttons[index - 1].bottom), `${viewport.label}: Complete Item actions overlap or wrap unevenly (${JSON.stringify(completionChoices)}).`);

        await session.send('Emulation.setDeviceMetricsOverride', {
            width: 640,
            height: 568,
            deviceScaleFactor: 2,
            mobile: true,
            screenWidth: 640,
            screenHeight: 568
        });
        // Inspect the final desktop-style row after the modal's opening transition settles.
        await delay(350);
        const landscapeChoices = await session.evaluate(`(() => {
            const content = document.querySelector('#confirm-modal-content').getBoundingClientRect();
            const buttons = ['#confirm-modal-cancel', '#confirm-modal-alternate', '#confirm-modal-ok'].map(selector => {
                const rect = document.querySelector(selector).getBoundingClientRect();
                return { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left, height: rect.height };
            });
            return { content: { left: content.left, right: content.right, width: content.width }, buttons };
        })()`);
        invariant(landscapeChoices.content.width >= 440 && landscapeChoices.buttons.every(button => button.height >= 48 && button.left >= landscapeChoices.content.left && button.right <= landscapeChoices.content.right), `${viewport.label}: Complete Item landscape actions do not fit their dialog (${JSON.stringify(landscapeChoices)}).`);
        invariant(landscapeChoices.buttons.every((button, index, buttons) => index === 0 || (Math.abs(button.top - buttons[0].top) < 1 && button.left >= buttons[index - 1].right)), `${viewport.label}: Complete Item landscape actions wrap or overlap (${JSON.stringify(landscapeChoices)}).`);
        await session.send('Emulation.setDeviceMetricsOverride', {
            width: 1280,
            height: 800,
            deviceScaleFactor: 1,
            mobile: false,
            screenWidth: 1280,
            screenHeight: 800
        });
        await delay(80);
        const desktopChoices = await session.evaluate(`(() => {
            const content = document.querySelector('#confirm-modal-content').getBoundingClientRect();
            const actions = document.querySelector('#confirm-modal-actions').getBoundingClientRect();
            const buttons = ['#confirm-modal-cancel', '#confirm-modal-alternate', '#confirm-modal-ok'].map(selector => {
                const element = document.querySelector(selector);
                const rect = element.getBoundingClientRect();
                const style = getComputedStyle(element);
                return {
                    top: rect.top,
                    right: rect.right,
                    bottom: rect.bottom,
                    left: rect.left,
                    width: rect.width,
                    height: rect.height,
                    radius: parseFloat(style.borderRadius) || 0,
                    backgroundImage: style.backgroundImage
                };
            });
            return {
                content: { left: content.left, right: content.right, width: content.width },
                actions: { left: actions.left, right: actions.right, width: actions.width },
                buttons
            };
        })()`);
        const [desktopCancel, desktopAlternate, desktopConfirm] = desktopChoices.buttons;
        invariant(desktopChoices.content.width >= 500 && desktopChoices.actions.width >= 450, `${viewport.label}: Complete Item desktop dialog is still cramped (${JSON.stringify(desktopChoices)}).`);
        invariant(desktopChoices.buttons.every(button => button.height >= 48 && button.radius < 16 && button.backgroundImage === 'none'), `${viewport.label}: Complete Item desktop actions retained the oversized phone treatment (${JSON.stringify(desktopChoices)}).`);
        invariant(desktopChoices.buttons.every(button => Math.abs(button.top - desktopCancel.top) < 1), `${viewport.label}: Complete Item desktop actions are not aligned (${JSON.stringify(desktopChoices)}).`);
        invariant(desktopAlternate.left - desktopCancel.right >= 32 && desktopConfirm.left - desktopAlternate.right >= 10, `${viewport.label}: Complete Item desktop outcomes are not clearly separated from Cancel (${JSON.stringify(desktopChoices)}).`);
        await session.send('Emulation.setDeviceMetricsOverride', {
            width: viewport.width,
            height: viewport.height,
            deviceScaleFactor: 2,
            mobile: true,
            screenWidth: viewport.width,
            screenHeight: viewport.height
        });
        await delay(80);
        await session.evaluate(`document.querySelector('#confirm-modal-alternate')?.click()`);
        const cannotFind = await waitFor(session, `(() => {
            const row = document.querySelector('[data-cart-item-id="1"]');
            const summary = document.querySelector('#cart-not-found-summary');
            if (!row?.textContent.includes('Cannot find') || summary?.classList.contains('hidden')) return null;
            return {
                rowText: row.textContent.replace(/\\s+/g, ' ').trim(),
                summaryText: summary.textContent.replace(/\\s+/g, ' ').trim(),
                statusCount: document.querySelector('#cart-not-found-count')?.textContent
            };
        })()`, 'shared cannot-find item status');
        invariant(/Family Member at Alpha Supermarket/i.test(cannotFind.rowText) && cannotFind.statusCount === '1', `${viewport.label}: Cannot find status omitted the reporting member or selected shop (${JSON.stringify(cannotFind)}).`);

        const cannotFindPopup = await openDashboardHeroPopup(session, {
            view: 'not_found',
            ids: [1]
        }, 'Cannot find hero popup');
        invariant(
            cannotFindPopup.pendingIntent === null
                && cannotFindPopup.cardTag === 'BUTTON'
                && cannotFindPopup.cardHasPopup === 'dialog'
                && /Cannot find/i.test(cannotFindPopup.title)
                && cannotFindPopup.itemText.length === 1
                && /Milk/i.test(cannotFindPopup.itemText[0])
                && /Cannot find|Alpha Supermarket|Family Member/i.test(cannotFindPopup.itemText[0]),
            `${viewport.label}: Cannot find card did not open only the shared missing item on Home (${JSON.stringify(cannotFindPopup)}).`
        );
        const closedCannotFindPopup = await closeDashboardHeroPopup(session, 'not_found', 'closed Cannot find hero popup');
        invariant(closedCannotFindPopup.hash === '#dashboard' && closedCannotFindPopup.focusReturned, `${viewport.label}: closing the Cannot find popup did not stay on Home or restore card focus (${JSON.stringify(closedCannotFindPopup)}).`);

        await session.evaluate(`window.location.hash = '#cart'`);
        await waitFor(session, `Boolean(document.querySelector('[data-cart-item-id="1"]'))`, 'cart after Cannot find hero popup');

        await session.evaluate(`(() => {
            const filter = document.querySelector('#cart-status-filter');
            filter.value = 'not_found';
            filter.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await session.evaluate(`document.querySelector('[data-cart-item-id="1"] .availability-btn')?.click()`);
        const restoredItem = await waitFor(session, `(() => {
            const row = document.querySelector('[data-cart-item-id="1"]');
            const filter = document.querySelector('#cart-status-filter');
            if (!row || filter?.value !== 'all' || row.textContent.includes('Cannot find') || !document.querySelector('#cart-not-found-summary')?.classList.contains('hidden')) return null;
            return { text: row.textContent.replace(/\\s+/g, ' ').trim(), filter: filter.value, highlighted: row.classList.contains('cart-item-restored') };
        })()`, 'clean Cannot find restore');
        invariant(restoredItem.filter === 'all' && restoredItem.highlighted && !/Marked by|Cannot find/i.test(restoredItem.text), `${viewport.label}: restored item kept stale status details or stayed hidden (${JSON.stringify(restoredItem)}).`);

        await session.evaluate(`location.hash = '#map'`);
        await waitFor(session, `document.querySelector('#start-btn')?.getAttribute('aria-pressed') === 'true'`, 'active radar before stopping');
        await session.evaluate(`document.querySelector('#start-btn')?.click()`);
        const stoppedRadar = await waitFor(session, `(() => {
            const button = document.querySelector('#start-btn');
            const count = document.querySelector('#shopping-presence-count')?.textContent || '';
            if (button?.getAttribute('aria-pressed') !== 'false' || !/No one shopping/i.test(count)) return null;
            return { label: button.textContent.trim(), count };
        })()`, 'ended live radar session');
        invariant(/Start live radar/i.test(stoppedRadar.label) && /No one shopping/i.test(stoppedRadar.count), `${viewport.label}: stopping radar left the room shopping state active (${JSON.stringify(stoppedRadar)}).`);

        await session.evaluate(`window.handleQuickAdd('Eggs')`);
        await session.evaluate(`location.hash = '#dashboard'`);
        const homeActivity = await waitFor(session, `(() => {
            const panel = document.querySelector('#dashboard-room-activity-list');
            const shopping = document.querySelector('#dashboard-shopping-count')?.textContent || '';
            const seeMore = document.querySelector('#dashboard-see-more-activity');
            if (!panel || panel.children.length !== 4 || seeMore?.classList.contains('hidden')) return null;
            return { text: panel.textContent.replace(/\\s+/g, ' ').trim(), shopping, actionCount: panel.children.length, seeMore: seeMore.textContent.trim() };
        })()`, 'Home Room activity');
        invariant(/could not find|restored/i.test(homeActivity.text) && /ended their shopping trip/i.test(homeActivity.text) && /0 active/i.test(homeActivity.shopping) && homeActivity.actionCount === 4, `${viewport.label}: Home Room activity did not show exactly four latest actions or end the radar session (${JSON.stringify(homeActivity)}).`);
        await session.evaluate(`document.querySelector('#dashboard-see-more-activity')?.click()`);
        const seeMoreAnalytics = await waitFor(session, `(() => {
            const panel = document.querySelector('[data-lifetime-activity]');
            return location.hash === '#analytics' && panel ? { events: panel.querySelectorAll('ol > li').length, flag: sessionStorage.getItem('geoGo_openLifetimeActivity') } : null;
        })()`, 'See more activity Analytics destination');
        invariant(seeMoreAnalytics.events >= 5 && seeMoreAnalytics.flag === null, `${viewport.label}: See more did not open the complete Analytics activity log (${JSON.stringify(seeMoreAnalytics)}).`);
        if (viewport.label === 'compact-320x568') {
            await waitFor(session, `Boolean(document.querySelector('[data-clear-lifetime-history]'))`, 'lifetime history clear control');
            const eventsBeforeDeniedClear = seeMoreAnalytics.events;
            await session.evaluate(`import('/src/core/stateStore.js').then(({ state }) => {
                state.syncMode = 'LOCAL';
                state.localSharingActive = true;
                state.isAdmin = false;
                document.querySelector('[data-clear-lifetime-history]')?.click();
            })`);
            const deniedClear = await waitFor(session, `(() => {
                const message = document.querySelector('#toast-message')?.textContent || '';
                const events = document.querySelectorAll('[data-lifetime-activity] ol > li').length;
                const confirmClosed = document.querySelector('#confirm-modal')?.getAttribute('aria-hidden') === 'true';
                return /Only the room host can clear/i.test(message) ? { message, events, confirmClosed } : null;
            })()`, 'non-host lifetime clear feedback');
            invariant(deniedClear.events === eventsBeforeDeniedClear && deniedClear.confirmClosed, `${viewport.label}: non-host clear changed history or opened destructive confirmation (${JSON.stringify(deniedClear)}).`);
            await session.evaluate(`import('/src/core/stateStore.js').then(({ state }) => { state.isAdmin = true; })`);
            await session.evaluate(`document.querySelector('[data-clear-lifetime-history]')?.click()`);
            await waitFor(session, `document.querySelector('#confirm-modal-ok')?.textContent.trim() === 'Clear forever' && !document.querySelector('#confirm-modal')?.classList.contains('pointer-events-none')`, 'lifetime clear confirmation');
            await session.evaluate(`document.querySelector('#confirm-modal-ok')?.click()`);
            const clearedHistory = await waitFor(session, `(() => {
                const copy = document.querySelector('[data-analytics-content]')?.textContent || '';
                const events = document.querySelectorAll('[data-lifetime-activity] ol > li').length;
                return /first insight is one purchase away/i.test(copy) && events === 0 ? { events, copy } : null;
            })()`, 'explicit lifetime history clear');
            invariant(clearedHistory.events === 0, `${viewport.label}: explicit lifetime history clear did not remove analytics and audit events.`);
        }

        // Exercise the explicit room-presence control independently of GPS.
        // This is the exact path behind the "I'm shopping" report.
        await session.evaluate(`new Promise(resolve => {
            const clickOnMount = () => {
                const action = document.querySelector('#shopping-presence-action');
                if (!action) return false;
                action.click();
                resolve(true);
                return true;
            };
            if (clickOnMount()) return;
            const observer = new MutationObserver(() => {
                if (!clickOnMount()) return;
                observer.disconnect();
            });
            observer.observe(document.getElementById('app-router-view'), { childList: true, subtree: true });
            window.location.hash = '#map';
        })`);
        const explicitShopping = await waitFor(session, `(() => {
            const action = document.querySelector('#shopping-presence-action');
            const count = document.querySelector('#shopping-presence-count')?.textContent || '';
            const members = [...document.querySelectorAll('#shopping-presence-list [data-shopping-member]')].map(row => row.textContent);
            return action?.getAttribute('aria-pressed') === 'true'
                ? { count, members, action: action.textContent.trim() }
                : null;
        })()`, 'immediate explicit I am shopping presence');
        invariant(
            /shopping now/i.test(explicitShopping.count)
                && explicitShopping.members.some(member => /Family Member \(You\)[\s\S]*Since /i.test(member)),
            `${viewport.label}: the explicit I'm shopping action did not render the shopper details (${JSON.stringify(explicitShopping)}).`
        );
        await session.evaluate(`document.querySelector('#shopping-presence-action').click()`);
        await waitFor(
            session,
            `/No one shopping/i.test(document.querySelector('#shopping-presence-count')?.textContent || '')`,
            'explicit shopping action cleanup'
        );

        // Reproduce the real navigation race: tap Start live radar in the first
        // mutation frame after #map mounts, before a delayed timer could bind it.
        await session.evaluate(`window.location.hash = '#dashboard'`);
        await waitFor(session, `Boolean(document.querySelector('#dashboard-shopping-count'))`, 'Home before immediate radar start');
        await session.evaluate(`new Promise(resolve => {
            const clickOnMount = () => {
                const button = document.querySelector('#start-btn');
                if (!button) return false;
                button.click();
                resolve(true);
                return true;
            };
            const observer = new MutationObserver(() => {
                if (!clickOnMount()) return;
                observer.disconnect();
            });
            observer.observe(document.getElementById('app-router-view'), { childList: true, subtree: true });
            window.location.hash = '#map';
        })`);
        const immediateRadarShopping = await waitFor(session, `(() => {
            const button = document.querySelector('#start-btn');
            const count = document.querySelector('#shopping-presence-count')?.textContent || '';
            const shopper = document.querySelector('#shopping-presence-list [data-shopping-member]')?.textContent || '';
            return button?.getAttribute('aria-pressed') === 'true' && /shopping now/i.test(count)
                ? { count, shopper, bound: button.dataset.radarControlBound }
                : null;
        })()`, 'first-frame live radar shopping presence');
        invariant(
            immediateRadarShopping.bound === 'true' && /Family Member \(You\)/i.test(immediateRadarShopping.shopper),
            `${viewport.label}: the first tap after opening Map was lost or omitted the shopper (${JSON.stringify(immediateRadarShopping)}).`
        );
        await session.evaluate(`window.location.hash = '#dashboard'`);
        const immediateHomeShopping = await waitFor(session, `(() => {
            const count = document.querySelector('#dashboard-shopping-count')?.textContent || '';
            const shoppers = [...document.querySelectorAll('#dashboard-shopping-members [data-shopping-member]')]
                .map(row => row.textContent);
            return document.querySelector('#dashboard-shopping-count') ? { count, shoppers } : null;
        })()`, 'first Home frame retaining the active shopper');
        invariant(
            /1 active/i.test(immediateHomeShopping.count)
                && immediateHomeShopping.shoppers.some(shopper => /Family Member \(You\)[\s\S]*Since /i.test(shopper)),
            `${viewport.label}: Home Shopping now omitted the active shopper details (${JSON.stringify(immediateHomeShopping)}).`
        );
        await session.evaluate(`window.location.hash = '#map'`);
        await waitFor(session, `document.querySelector('#start-btn')?.getAttribute('aria-pressed') === 'true'`, 'active radar cleanup view');
        await session.evaluate(`document.querySelector('#start-btn').click()`);
        await waitFor(session, `document.querySelector('#start-btn')?.getAttribute('aria-pressed') === 'false'`, 'immediate radar cleanup');

        // Browsers can block geolocation on non-HTTPS LAN origins. A failed
        // location start must still share the shopping trip with the room.
        await session.evaluate(`Object.defineProperty(navigator, 'geolocation', { configurable: true, value: undefined })`);
        await session.evaluate(`document.querySelector('#start-btn').click()`);
        const locationlessShopping = await waitFor(session, `(() => {
            const radar = document.querySelector('#start-btn');
            const action = document.querySelector('#shopping-presence-action');
            const count = document.querySelector('#shopping-presence-count')?.textContent || '';
            const shopper = document.querySelector('#shopping-presence-list [data-shopping-member]')?.textContent || '';
            const status = document.querySelector('#status-text')?.textContent || '';
            return action?.getAttribute('aria-pressed') === 'true'
                ? { radarPressed: radar?.getAttribute('aria-pressed'), count, shopper, status }
                : null;
        })()`, 'shopping presence without geolocation');
        invariant(
            locationlessShopping.radarPressed === 'false'
                && /shopping now/i.test(locationlessShopping.count)
                && /Family Member \(You\)/i.test(locationlessShopping.shopper)
                && /Shopping shared/i.test(locationlessShopping.status),
            `${viewport.label}: unavailable geolocation erased the shared shopper (${JSON.stringify(locationlessShopping)}).`
        );
        await session.evaluate(`document.querySelector('#shopping-presence-action').click()`);
        await waitFor(session, `/No one shopping/i.test(document.querySelector('#shopping-presence-count')?.textContent || '')`, 'locationless shopping cleanup');

        const hasAutomaticInstallModal = await session.evaluate(`Boolean(document.querySelector('#pwa-install-modal'))`);
        invariant(!hasAutomaticInstallModal, `${viewport.label}: automatic PWA install modal still exists.`);
        invariant(uncaught.length === 0, `${viewport.label}: uncaught browser errors: ${uncaught.join('\n')}`);

        return {
            viewport: `${viewport.width}x${viewport.height}`,
            mapOverflowBefore,
            mapOverflowAfter,
            discovery,
            selection,
            analytics: { ...analytics, overflow: analyticsOverflow },
            controls: { inviteFocused: true, searchFocused: true, iosInstallGuide: true, networkLayout, networkOverflow },
            uncaught
        };
    } finally {
        session.close();
        await fetch(`http://127.0.0.1:${browserPort}/json/close/${target.id}`).catch(() => {});
    }
}

async function main() {
    const chromePath = CHROME_CANDIDATES.find(candidate => existsSync(candidate));
    invariant(chromePath, 'Chrome or Edge was not found. Set CHROME_PATH to a Chromium executable.');

    const vitePort = await freePort();
    const browserPort = await freePort();
    const profilePath = await mkdtemp(path.join(os.tmpdir(), 'geo-go-mobile-smoke-'));
    const viteLogs = [];
    const vite = spawn(process.execPath, [
        path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'),
        '--host', '127.0.0.1',
        '--port', String(vitePort),
        '--strictPort'
    ], {
        cwd: ROOT,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
    });
    vite.stdout.on('data', chunk => viteLogs.push(String(chunk)));
    vite.stderr.on('data', chunk => viteLogs.push(String(chunk)));

    let chrome;
    try {
        const appUrl = `http://127.0.0.1:${vitePort}`;
        await waitForHttp(appUrl, vite, viteLogs);
        chrome = spawn(chromePath, [
            '--headless=new',
            `--remote-debugging-port=${browserPort}`,
            `--user-data-dir=${profilePath}`,
            '--disable-gpu',
            '--disable-background-networking',
            '--disable-default-apps',
            '--disable-extensions',
            '--disable-sync',
            '--hide-scrollbars',
            '--no-default-browser-check',
            '--no-first-run',
            '--mute-audio',
            'about:blank'
        ], {
            windowsHide: true,
            stdio: 'ignore'
        });
        await waitForJson(`http://127.0.0.1:${browserPort}/json/version`);

        const results = [];
        for (const viewport of VIEWPORTS) {
            results.push(await runViewport({ browserPort, appUrl, viewport }));
        }

        console.log('Geo Go mobile smoke test: PASS');
        console.log(JSON.stringify(results, null, 2));
    } finally {
        chrome?.kill();
        vite.kill();
        await delay(150);
        await rm(profilePath, { recursive: true, force: true }).catch(() => {});
    }
}

main().catch(error => {
    console.error('Geo Go mobile smoke test: FAIL');
    console.error(error.stack || error);
    process.exitCode = 1;
});
