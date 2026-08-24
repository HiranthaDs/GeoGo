// Session guards prevent a broken deployment from entering a reload loop.
const STATIC_RELOAD_KEY = 'geogo-static-sw-cleared-v11';
const PRODUCTION_RELOAD_KEY = 'geogo-production-assets-cleared-v1';
// Plain static servers load the verified Vite bundle from this directory.
const STATIC_DIST_BASE = new URL('dist/', document.baseURI);

class CompiledAssetError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CompiledAssetError';
    }
}

function finishBoot(mode) {
    // Remove the startup shell after the app entry or failure panel is ready.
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
    // Give deployment errors a useful message without hiding real app errors.
    const isViteRuntime = Boolean(import.meta.env?.DEV || import.meta.env?.PROD);
    if (!isViteRuntime) {
        message.textContent = 'The compiled application files are unavailable from this server.';
        hint.textContent = 'Run "npm run build" once, then refresh this page - or use "npm start" for development.';
    } else if (isRecoverableAssetError(error)) {
        message.textContent = 'A required application file could not be loaded.';
        hint.textContent = 'Refresh the page. If this continues, redeploy the latest dist build and clear the host cache.';
    } else {
        const errorCode = typeof error?.code === 'string' ? ` (${error.code})` : '';
        message.textContent = `Geo Go encountered a startup error${errorCode}.`;
        hint.textContent = 'Refresh the page. If this continues, check the deployment log and application configuration.';
    }
    panel.append(title, message, hint);
    document.body.replaceChildren(panel);
    finishBoot('error');
}

function isRecoverableAssetError(error) {
    if (error instanceof CompiledAssetError) return true;

    const details = `${error?.name || ''} ${error?.message || error || ''}`;
    return /Failed to fetch dynamically imported module|Importing a module script failed|Failed to load module script|Loading chunk|ChunkLoadError|MIME type|Unexpected token ['"]?</i.test(details)
        || /Unexpected token.+</i.test(details);
}

function buildAssetUrl(url) {
    // Compiled URLs are relative to dist when index.html is served from the repo root.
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

function requestOneTimeReload(storageKey) {
    // sessionStorage scopes the recovery attempt to the current browser tab.
    try {
        if (sessionStorage.getItem(storageKey)) return false;
        sessionStorage.setItem(storageKey, 'true');
        return true;
    } catch (error) {
        console.warn('Unable to guard the Geo Go service-worker refresh:', error);
        return false;
    }
}

function clearReloadGuard(storageKey) {
    try {
        sessionStorage.removeItem(storageKey);
    } catch {
        // Storage can be unavailable in strict privacy modes; startup still succeeds.
    }
}

async function clearGeoGoBrowserCaches() {
    // Recovery targets same-origin service-worker.js registrations and Geo Go caches.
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
        console.warn('Unable to clear an older Geo Go browser cache:', error);
    }

    return hadGeoGoController;
}

async function reloadWithoutStaleAssets(storageKey) {
    if (!requestOneTimeReload(storageKey)) return false;

    await clearGeoGoBrowserCaches();
    location.reload();
    await new Promise(() => {});
    return true;
}

async function clearStaticServerCaches() {
    window.__GEO_GO_STATIC_FALLBACK__ = true;
    const hadGeoGoController = await clearGeoGoBrowserCaches();

    if (hadGeoGoController && requestOneTimeReload(STATIC_RELOAD_KEY)) {
        location.reload();
        await new Promise(() => {});
    }
}

async function recoverProductionAssets(error) {
    if (!isRecoverableAssetError(error)) return false;

    console.warn('Geo Go detected stale deployment assets and will refresh once.', error);
    return reloadWithoutStaleAssets(PRODUCTION_RELOAD_KEY);
}

async function bootCompiledFallback() {
    // Read dist/index.html so hashed CSS and JavaScript names never need hard-coding.
    await clearStaticServerCaches();
    const compiledIndexUrl = new URL(`index.html?boot=${Date.now()}`, STATIC_DIST_BASE);
    const response = await fetch(compiledIndexUrl, { cache: 'no-store' });
    if (!response.ok) throw new CompiledAssetError(`Compiled index returned ${response.status}`);

    const contentType = response.headers.get('content-type') || '';
    const compiledHtml = await response.text();
    if ((contentType && !contentType.includes('text/html')) || !/<(?:!doctype|html)\b/i.test(compiledHtml)) {
        throw new CompiledAssetError('Compiled index did not return HTML');
    }

    const compiledDocument = new DOMParser().parseFromString(compiledHtml, 'text/html');
    const stylesheetUrls = [...compiledDocument.querySelectorAll('link[rel="stylesheet"][href]')]
        .map(link => buildAssetUrl(link.getAttribute('href')));
    const moduleUrl = compiledDocument.querySelector('script[type="module"][src]')?.getAttribute('src');

    if (!moduleUrl || /(?:^|\/)src\/bootstrap\.js(?:$|[?#])/i.test(moduleUrl)) {
        throw new CompiledAssetError('Compiled JavaScript entry is missing');
    }

    await Promise.all(stylesheetUrls.map(attachStylesheet));
    await import(buildAssetUrl(moduleUrl));
    clearReloadGuard(STATIC_RELOAD_KEY);
    finishBoot('compiled-static-fallback');
}

async function boot() {
    // Vite imports source directly; basic static servers use the compiled fallback.
    const isViteRuntime = Boolean(import.meta.env?.DEV || import.meta.env?.PROD);
    if (isViteRuntime) {
        try {
            await import('./main.js');
        } catch (error) {
            if (import.meta.env.PROD && await recoverProductionAssets(error)) return;
            throw error;
        }
        clearReloadGuard(PRODUCTION_RELOAD_KEY);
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
