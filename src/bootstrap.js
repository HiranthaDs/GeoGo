const STATIC_RELOAD_KEY = 'geogo-static-sw-cleared-v10';
const STATIC_DIST_BASE = new URL('dist/', document.baseURI);

function finishBoot(mode) {
    window.clearTimeout(window.__geoGoBootTimeout);
    document.documentElement.dataset.geoGoBootMode = mode;
    document.documentElement.classList.remove('geo-go-booting');
    document.getElementById('geo-go-boot-loader')?.remove();
}

function showBootFailure(error) {
    console.error('Geo Go could not start:', error);

    const panel = document.createElement('main');
    const title = document.createElement('h1');
    const message = document.createElement('p');
    const hint = document.createElement('p');

    panel.setAttribute('role', 'alert');
    panel.style.cssText = 'max-width:560px;margin:12vh auto;padding:28px;border-radius:24px;background:#fff;box-shadow:0 18px 50px rgba(22,26,38,.12);font-family:system-ui,sans-serif;color:#161a26';
    title.style.cssText = 'margin:0 0 10px;font-size:28px;line-height:1.15';
    message.style.cssText = 'margin:0;color:#58637a;line-height:1.6';
    hint.style.cssText = 'margin:16px 0 0;padding:12px 14px;border-radius:14px;background:#eeecff;color:#29216f;font-weight:700;line-height:1.5';
    title.textContent = 'Geo Go could not load its interface';
    message.textContent = 'The compiled application files are unavailable from this server.';
    hint.textContent = 'Run "npm run build" once, then refresh this page - or use "npm start" for development.';
    panel.append(title, message, hint);
    document.body.replaceChildren(panel);
    finishBoot('error');
}

function buildAssetUrl(url) {
    const normalized = String(url || '').replace(/^\.\//, '').replace(/^\//, '');
    return new URL(normalized, STATIC_DIST_BASE).href;
}

function attachStylesheet(url) {
    return new Promise((resolve, reject) => {
        const existing = [...document.styleSheets].some(sheet => sheet.href === new URL(url, location.href).href);
        if (existing) {
            resolve();
            return;
        }

        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = url;
        link.onload = resolve;
        link.onerror = () => reject(new Error(`Unable to load ${url}`));
        document.head.appendChild(link);
    });
}

function isGeoGoServiceWorker(worker) {
    if (!worker?.scriptURL) return false;

    try {
        const scriptUrl = new URL(worker.scriptURL, location.href);
        return scriptUrl.origin === location.origin && scriptUrl.pathname.endsWith('/service-worker.js');
    } catch {
        return false;
    }
}

function isGeoGoRegistration(registration) {
    return [registration.active, registration.waiting, registration.installing].some(isGeoGoServiceWorker);
}

function requestOneTimeStaticReload() {
    try {
        if (sessionStorage.getItem(STATIC_RELOAD_KEY)) return false;
        sessionStorage.setItem(STATIC_RELOAD_KEY, 'true');
        return true;
    } catch (error) {
        console.warn('Unable to guard the Geo Go service-worker refresh:', error);
        return false;
    }
}

function clearStaticReloadGuard() {
    try {
        sessionStorage.removeItem(STATIC_RELOAD_KEY);
    } catch {
        // Storage can be unavailable in strict privacy modes; startup still succeeds.
    }
}

async function clearStaticServerCaches() {
    window.__GEO_GO_STATIC_FALLBACK__ = true;
    const hadGeoGoController = 'serviceWorker' in navigator
        && isGeoGoServiceWorker(navigator.serviceWorker.controller);

    try {
        if ('serviceWorker' in navigator) {
            const registrations = await navigator.serviceWorker.getRegistrations();
            await Promise.all(registrations
                .filter(isGeoGoRegistration)
                .map(registration => registration.unregister()));
        }

        if ('caches' in window) {
            const cacheNames = await caches.keys();
            await Promise.all(cacheNames
                .filter(name => name.startsWith('geogo-'))
                .map(name => caches.delete(name)));
        }
    } catch (error) {
        console.warn('Unable to clear an older Geo Go static-server cache:', error);
    }

    if (hadGeoGoController && requestOneTimeStaticReload()) {
        location.reload();
        await new Promise(() => {});
    }
}

async function bootCompiledFallback() {
    await clearStaticServerCaches();
    const compiledIndexUrl = new URL(`index.html?boot=${Date.now()}`, STATIC_DIST_BASE);
    const response = await fetch(compiledIndexUrl, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Compiled index returned ${response.status}`);

    const compiledDocument = new DOMParser().parseFromString(await response.text(), 'text/html');
    const stylesheetUrls = [...compiledDocument.querySelectorAll('link[rel="stylesheet"][href]')]
        .map(link => buildAssetUrl(link.getAttribute('href')));
    const moduleUrl = compiledDocument.querySelector('script[type="module"][src]')?.getAttribute('src');

    if (!moduleUrl) throw new Error('Compiled JavaScript entry is missing');

    await Promise.all(stylesheetUrls.map(attachStylesheet));
    await import(buildAssetUrl(moduleUrl));
    clearStaticReloadGuard();
    finishBoot('compiled-static-fallback');
}

async function boot() {
    const isViteRuntime = Boolean(import.meta.env?.DEV || import.meta.env?.PROD);
    if (isViteRuntime) {
        await import('./main.js');
        finishBoot(import.meta.env.DEV ? 'vite-development' : 'vite-production');
        return;
    }

    await bootCompiledFallback();
}

try {
    await boot();
} catch (error) {
    showBootFailure(error);
}
