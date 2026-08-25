import { createReadStream, existsSync } from 'node:fs';
import { access, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import os from 'node:os';
import process from 'node:process';
import { spawn } from 'node:child_process';

// Browser-level deployment smoke test. Default mode serves the repository root
// to exercise the compiled fallback; --dist-root serves the production output.
const ROOT = resolve(import.meta.dirname, '..');
const DIST = join(ROOT, 'dist');
const DIST_ROOT_MODE = process.argv.includes('--dist-root');
const SERVE_ROOT = DIST_ROOT_MODE ? DIST : ROOT;
const EXPECTED_BOOT_MODE = DIST_ROOT_MODE ? 'vite-production' : 'compiled-static-fallback';
const ASSET_PATH_PREFIX = DIST_ROOT_MODE ? '/assets/' : '/dist/assets/';
const HERO_CARD_VIEWS = ['high', 'medium', 'not_found', 'all'];
const HERO_IMAGE_FILES = ['highpriority.png', 'midpriority.png', 'cannotfind.png', 'gotocart.png'];
const MIME_TYPES = new Map([
    ['.css', 'text/css; charset=utf-8'],
    ['.html', 'text/html; charset=utf-8'],
    ['.js', 'text/javascript; charset=utf-8'],
    ['.mjs', 'text/javascript; charset=utf-8'],
    ['.json', 'application/json; charset=utf-8'],
    ['.png', 'image/png'],
    ['.svg', 'image/svg+xml'],
    ['.webmanifest', 'application/manifest+json; charset=utf-8'],
    ['.woff', 'font/woff'],
    ['.woff2', 'font/woff2']
]);
const CHROME_CANDIDATES = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium'
].filter(Boolean);

function invariant(condition, message) {
    if (!condition) throw new Error(message);
}

function delay(milliseconds) {
    return new Promise(resolveDelay => setTimeout(resolveDelay, milliseconds));
}

function isInsideRoot(filePath) {
    const child = relative(SERVE_ROOT, filePath);
    return child === '' || (!child.startsWith(`..${sep}`) && child !== '..' && !isAbsolute(child));
}

function requestPath(requestUrl) {
    const url = new URL(requestUrl || '/', 'http://127.0.0.1');
    let pathname;
    try {
        pathname = decodeURIComponent(url.pathname);
    } catch {
        return null;
    }

    if (pathname.endsWith('/')) pathname += 'index.html';
    const filePath = resolve(SERVE_ROOT, normalize(pathname).replace(/^[/\\]+/, ''));
    return isInsideRoot(filePath) ? filePath : null;
}

async function startStaticServer() {
    // This intentionally has no SPA rewrite: missing code must remain a 404 so
    // the test catches the HTML-as-JavaScript failure seen on static hosts.
    const servedRequests = [];
    const server = createServer(async (request, response) => {
        const method = request.method || 'GET';
        const url = new URL(request.url || '/', 'http://127.0.0.1');
        servedRequests.push(`${method} ${url.pathname}`);

        if (method !== 'GET' && method !== 'HEAD') {
            response.writeHead(405, { Allow: 'GET, HEAD' });
            response.end();
            return;
        }

        const filePath = requestPath(request.url);
        if (!filePath) {
            response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
            response.end('Forbidden');
            return;
        }

        try {
            const fileStats = await stat(filePath);
            if (!fileStats.isFile()) throw new Error('Not a file');

            response.writeHead(200, {
                'Cache-Control': 'no-store',
                'Content-Length': fileStats.size,
                'Content-Type': MIME_TYPES.get(extname(filePath).toLowerCase()) || 'application/octet-stream'
            });
            if (method === 'HEAD') {
                response.end();
                return;
            }
            createReadStream(filePath).pipe(response);
        } catch {
            response.writeHead(404, {
                'Cache-Control': 'no-store',
                'Content-Type': 'text/plain; charset=utf-8'
            });
            response.end('Not found');
        }
    });

    await new Promise((resolveListen, rejectListen) => {
        server.once('error', rejectListen);
        server.listen(0, '127.0.0.1', resolveListen);
    });
    const address = server.address();
    invariant(address && typeof address !== 'string', 'The static test server did not expose a TCP port.');

    return {
        origin: `http://127.0.0.1:${address.port}`,
        servedRequests,
        close: () => new Promise((resolveClose, rejectClose) => {
            server.close(error => error ? rejectClose(error) : resolveClose());
            server.closeAllConnections?.();
        })
    };
}

async function freePort() {
    const probe = createServer();
    await new Promise((resolveListen, rejectListen) => {
        probe.once('error', rejectListen);
        probe.listen(0, '127.0.0.1', resolveListen);
    });
    const address = probe.address();
    invariant(address && typeof address !== 'string', 'Could not reserve a browser debugging port.');
    const port = address.port;
    await new Promise((resolveClose, rejectClose) => probe.close(error => error ? rejectClose(error) : resolveClose()));
    return port;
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
        if (this.webSocket.readyState !== WebSocket.OPEN) {
            await new Promise((resolveOpen, rejectOpen) => {
                this.webSocket.addEventListener('open', resolveOpen, { once: true });
                this.webSocket.addEventListener('error', rejectOpen, { once: true });
            });
        }
        this.webSocket.addEventListener('message', event => {
            const message = JSON.parse(String(event.data));
            if (message.id) {
                const pendingRequest = this.pending.get(message.id);
                if (!pendingRequest) return;
                this.pending.delete(message.id);
                if (message.error) pendingRequest.reject(new Error(`${pendingRequest.method}: ${message.error.message}`));
                else pendingRequest.resolve(message.result);
                return;
            }
            for (const listener of this.listeners.get(message.method) || []) listener(message.params || {});
        });
        this.webSocket.addEventListener('close', () => {
            for (const pendingRequest of this.pending.values()) {
                pendingRequest.reject(new Error('Chrome DevTools connection closed.'));
            }
            this.pending.clear();
        });
        return this;
    }

    send(method, params = {}) {
        const id = ++this.nextId;
        return new Promise((resolveRequest, rejectRequest) => {
            this.pending.set(id, { method, resolve: resolveRequest, reject: rejectRequest });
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

async function waitFor(session, expression, description, timeout = 20_000) {
    const deadline = Date.now() + timeout;
    let lastValue;
    let lastError;
    while (Date.now() < deadline) {
        try {
            lastValue = await session.evaluate(expression);
            if (lastValue) return lastValue;
        } catch (error) {
            lastError = error;
        }
        await delay(80);
    }
    const detail = lastError ? lastError.message : JSON.stringify(lastValue);
    throw new Error(`Timed out waiting for ${description}. Last result: ${detail}`);
}

function isLocalCodeRequest(request, origin) {
    if (!request?.url) return false;
    try {
        const url = new URL(request.url);
        return url.origin === origin
            && (request.type === 'Script'
                || request.type === 'Stylesheet'
                || /\.(?:css|m?js)(?:$|\?)/i.test(url.pathname));
    } catch {
        return false;
    }
}

async function inspectStaticFallback({ browserPort, origin }) {
    const target = await fetch(`http://127.0.0.1:${browserPort}/json/new?about:blank`, { method: 'PUT' })
        .then(response => response.json());
    const session = await new CdpSession(target.webSocketDebuggerUrl).connect();
    const requests = new Map();
    const failedCodeRequests = [];
    const uncaught = [];

    session.on('Runtime.exceptionThrown', event => {
        uncaught.push(event.exceptionDetails?.exception?.description || event.exceptionDetails?.text || 'Unknown exception');
    });
    session.on('Network.requestWillBeSent', event => {
        requests.set(event.requestId, { type: event.type, url: event.request?.url });
    });
    session.on('Network.responseReceived', event => {
        const request = requests.get(event.requestId) || { type: event.type, url: event.response?.url };
        if (isLocalCodeRequest(request, origin) && event.response?.status >= 400) {
            failedCodeRequests.push(`${Math.round(event.response.status)} ${request.url}`);
        }
    });
    session.on('Network.loadingFailed', event => {
        const request = requests.get(event.requestId);
        if (isLocalCodeRequest(request, origin)) {
            failedCodeRequests.push(`${event.errorText || 'loading failed'} ${request.url}`);
        }
    });

    try {
        await Promise.all([
            session.send('Page.enable'),
            session.send('Runtime.enable'),
            session.send('Network.enable')
        ]);
        await session.send('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true,
            screenWidth: 390,
            screenHeight: 844
        });
        await session.send('Page.navigate', { url: `${origin}/?static-smoke=${Date.now()}` });

        await waitFor(session, `(() => {
            const mode = document.documentElement.dataset.geoGoBootMode;
            const router = document.querySelector('#app-router-view');
            const primary = document.querySelector('.btn-primary');
            return mode === '${EXPECTED_BOOT_MODE}'
                && router?.querySelector('.app-page')
                && router.innerText.trim().length > 0
                && primary
                ? true
                : false;
        })()`, 'the compiled static fallback and router content');
        await delay(500);

        await waitFor(session, `(() => {
            const cards = [...document.querySelectorAll('[data-hero-cart-view]')];
            const images = cards.map(card => card.querySelector('img'));
            return cards.length === 4
                && JSON.stringify(cards.map(card => card.dataset.heroCartView)) === ${JSON.stringify(JSON.stringify(HERO_CARD_VIEWS))}
                && (!${DIST_ROOT_MODE} || images.every(image => image?.complete && image.naturalWidth > 0 && image.naturalHeight > 0));
        })()`, 'the four compiled dashboard hero cards');

        const builtHeroAssets = await Promise.all(HERO_IMAGE_FILES.map(async file => {
            const url = new URL(`${ASSET_PATH_PREFIX}hero%20images/${file}`, origin);
            const response = await fetch(url);
            const bytes = new Uint8Array(await response.arrayBuffer());
            return {
                file,
                pathname: decodeURIComponent(new URL(response.url).pathname),
                status: response.status,
                contentType: response.headers.get('content-type') || '',
                png: bytes.length >= 8
                    && bytes[0] === 0x89
                    && bytes[1] === 0x50
                    && bytes[2] === 0x4e
                    && bytes[3] === 0x47
            };
        }));

        const serviceWorkerState = DIST_ROOT_MODE
            ? await waitFor(session, `(async () => {
                const registration = await navigator.serviceWorker.getRegistration();
                const cacheNames = 'caches' in window ? await caches.keys() : [];
                return registration?.active && cacheNames.some(name => /^geogo-[a-f0-9]{12}$/.test(name))
                    ? { active: true, scriptUrl: registration.active.scriptURL, cacheNames }
                    : null;
            })()`, 'the production service worker and build cache')
            : await session.evaluate(`(async () => ({
                active: Boolean((await navigator.serviceWorker.getRegistration())?.active),
                cacheNames: 'caches' in window ? (await caches.keys()).filter(name => name.startsWith('geogo-')) : []
            }))()`);

        if (!DIST_ROOT_MODE) {
            invariant(!serviceWorkerState.active && serviceWorkerState.cacheNames.length === 0, 'Static fallback left a production service worker or cache active.');
        }

        const result = await session.evaluate(`(() => {
            const root = document.documentElement;
            const body = document.body;
            const router = document.querySelector('#app-router-view');
            const primary = [...document.querySelectorAll('.btn-primary')]
                .find(button => button.getBoundingClientRect().width > 0 && button.getBoundingClientRect().height > 0);
            const buttonStyle = primary ? getComputedStyle(primary) : null;
            const buttonRect = primary?.getBoundingClientRect();
            const bodyText = body?.innerText || '';
            const cssResources = performance.getEntriesByType('resource')
                .map(entry => entry.name)
                .filter(url => url.includes('${ASSET_PATH_PREFIX}') && url.split('?')[0].endsWith('.css'));
            const linkedCss = [...document.styleSheets]
                .map(sheet => sheet.href)
                .filter(url => url && url.includes('${ASSET_PATH_PREFIX}') && url.split('?')[0].endsWith('.css'));
            const hero = document.querySelector('.dashboard-hero');
            const heroCards = [...document.querySelectorAll('[data-hero-cart-view]')];
            const heroPopup = document.querySelector('#dashboard-hero-popup');
            return {
                mode: root.dataset.geoGoBootMode || '',
                booting: root.classList.contains('geo-go-booting'),
                routerHasContent: Boolean(router?.querySelector('.app-page') && router.innerText.trim()),
                bodyFont: getComputedStyle(body).fontFamily,
                button: primary ? {
                    height: buttonRect.height,
                    minHeight: parseFloat(buttonStyle.minHeight) || 0,
                    backgroundColor: buttonStyle.backgroundColor,
                    borderRadius: parseFloat(buttonStyle.borderRadius) || 0,
                    display: buttonStyle.display,
                    text: primary.textContent.trim()
                } : null,
                horizontalOverflow: root.scrollWidth > window.innerWidth + 1
                    || (body?.scrollWidth || 0) > window.innerWidth + 1
                    || (router?.scrollWidth || 0) > (router?.clientWidth || window.innerWidth) + 1,
                rawTailwindVisible: ['@tailwind base', '@tailwind components', '@tailwind utilities']
                    .some(directive => bodyText.toLowerCase().includes(directive)),
                bootFailureVisible: /Geo Go could not load its interface/i.test(bodyText),
                hero: {
                    views: heroCards.map(card => card.dataset.heroCartView),
                    tags: heroCards.map(card => card.tagName),
                    hrefs: heroCards.map(card => card.getAttribute('href') || ''),
                    hasPopups: heroCards.map(card => card.getAttribute('aria-haspopup') || ''),
                    controls: heroCards.map(card => card.getAttribute('aria-controls') || ''),
                    accessibleNames: heroCards.map(card => card.getAttribute('aria-label') || ''),
                    sources: heroCards.map(card => card.querySelector('img')?.getAttribute('src') || ''),
                    images: heroCards.map(card => {
                        const image = card.querySelector('img');
                        const source = image?.currentSrc || image?.src || '';
                        return {
                            pathname: source ? decodeURIComponent(new URL(source).pathname) : '',
                            complete: Boolean(image?.complete),
                            naturalWidth: image?.naturalWidth || 0,
                            naturalHeight: image?.naturalHeight || 0
                        };
                    }),
                    popup: {
                        tag: heroPopup?.tagName || '',
                        role: heroPopup?.getAttribute('role') || '',
                        open: Boolean(heroPopup?.open),
                        ariaHidden: heroPopup?.getAttribute('aria-hidden') || '',
                        hasTitle: Boolean(document.querySelector('#dashboard-hero-popup-title')),
                        hasList: Boolean(document.querySelector('#dashboard-hero-popup-list')),
                        hasClose: Boolean(document.querySelector('#dashboard-hero-popup-close'))
                    },
                    hasOpenRadarButton: [...(hero?.querySelectorAll('a, button') || [])]
                        .some(control => control.textContent.trim() === 'Open radar')
                },
                cssResources,
                linkedCss
            };
        })()`);

        invariant(result.mode === EXPECTED_BOOT_MODE, `Unexpected boot mode: ${result.mode || 'missing'}.`);
        invariant(!result.booting && result.routerHasContent, 'The static fallback did not finish rendering the router.');
        invariant(/Manrope/i.test(result.bodyFont), `The compiled font CSS did not load (${result.bodyFont}).`);
        invariant(result.button, 'No visible primary action button was rendered.');
        invariant(result.button.height >= 43.5 && result.button.minHeight >= 43.5, `Primary button is below the 44px touch target (${JSON.stringify(result.button)}).`);
        invariant(!/rgba?\(0(?:,|\s)\s*0(?:,|\s)\s*0(?:,|\s)\s*(?:0|0\.0+)\)/i.test(result.button.backgroundColor)
            && result.button.backgroundColor !== 'transparent', `Primary button background is transparent (${result.button.backgroundColor}).`);
        invariant(result.button.borderRadius >= 10, `Primary button is not sufficiently rounded (${result.button.borderRadius}px).`);
        invariant(result.button.display === 'inline-flex' || result.button.display === 'flex', `Primary button layout CSS is missing (${result.button.display}).`);
        invariant(!result.horizontalOverflow, 'The repository-root static view overflows horizontally at 390px.');
        invariant(!result.rawTailwindVisible, 'Raw @tailwind directives are visible in the rendered application.');
        invariant(!result.bootFailureVisible, 'The bootstrap runtime failure panel is visible.');
        invariant(JSON.stringify(result.hero.views) === JSON.stringify(HERO_CARD_VIEWS), `The compiled dashboard hero card order changed (${JSON.stringify(result.hero)}).`);
        invariant(
            JSON.stringify(result.hero.tags) === JSON.stringify(['BUTTON', 'BUTTON', 'BUTTON', 'A'])
                && JSON.stringify(result.hero.hrefs) === JSON.stringify(['', '', '', '#cart'])
                && JSON.stringify(result.hero.hasPopups) === JSON.stringify(['dialog', 'dialog', 'dialog', ''])
                && JSON.stringify(result.hero.controls) === JSON.stringify(['dashboard-hero-popup', 'dashboard-hero-popup', 'dashboard-hero-popup', ''])
                && result.hero.accessibleNames.slice(0, 3).every(name => /preview/i.test(name) && !/cart/i.test(name))
                && /open .*cart/i.test(result.hero.accessibleNames[3]),
            `The compiled dashboard hero card interaction contracts changed (${JSON.stringify(result.hero)}).`
        );
        invariant(JSON.stringify(result.hero.sources) === JSON.stringify(HERO_IMAGE_FILES.map(file => `./assets/hero%20images/${file}`)), `The compiled dashboard hero uses incorrect image paths (${JSON.stringify(result.hero.sources)}).`);
        invariant(
            result.hero.popup.tag === 'DIALOG'
                && result.hero.popup.role === 'dialog'
                && !result.hero.popup.open
                && result.hero.popup.ariaHidden === 'true'
                && result.hero.popup.hasTitle
                && result.hero.popup.hasList
                && result.hero.popup.hasClose,
            `The compiled dashboard hero popup contract is incomplete (${JSON.stringify(result.hero.popup)}).`
        );
        invariant(!result.hero.hasOpenRadarButton, 'The removed Open radar button is still present in the compiled dashboard hero.');
        invariant(builtHeroAssets.every(asset => asset.status === 200 && asset.contentType === 'image/png' && asset.png && asset.pathname.includes('/assets/hero images/')), `A built dashboard hero image is missing or invalid (${JSON.stringify(builtHeroAssets)}).`);
        if (DIST_ROOT_MODE) {
            invariant(result.hero.images.every(image => image.complete && image.naturalWidth > 0 && image.naturalHeight > 0 && image.pathname.includes('/assets/hero images/')), `A production dashboard hero image failed to render (${JSON.stringify(result.hero.images)}).`);
        }
        invariant(result.cssResources.length > 0 || result.linkedCss.length > 0, 'No compiled CSS asset was loaded from dist/assets.');
        invariant(uncaught.length === 0, `Uncaught browser errors:\n${uncaught.join('\n')}`);
        invariant(failedCodeRequests.length === 0, `Failed local CSS/JavaScript requests:\n${[...new Set(failedCodeRequests)].join('\n')}`);

        return {
            ...result,
            serviceWorker: serviceWorkerState,
            heroAssets: builtHeroAssets,
            failedCodeRequests: [...new Set(failedCodeRequests)],
            uncaught
        };
    } finally {
        session.close();
        await fetch(`http://127.0.0.1:${browserPort}/json/close/${target.id}`).catch(() => {});
    }
}

async function requireBuild() {
    try {
        await access(join(DIST, 'index.html'));
        const assets = await readdir(join(DIST, 'assets'));
        invariant(assets.some(file => file.endsWith('.css')), 'dist/assets does not contain compiled CSS.');
        invariant(assets.some(file => file.endsWith('.js')), 'dist/assets does not contain compiled JavaScript.');
    } catch (error) {
        throw new Error(`A compiled dist build is required. Run "npm run build" first.\n${error.message}`);
    }
}

async function main() {
    await requireBuild();
    invariant(typeof WebSocket !== 'undefined', 'This smoke test requires a Node version with the WebSocket API.');
    const chromePath = CHROME_CANDIDATES.find(candidate => existsSync(candidate));
    invariant(chromePath, 'Chrome, Chromium, or Edge was not found. Set CHROME_PATH to its executable.');

    const staticServer = await startStaticServer();
    const browserPort = await freePort();
    const profilePath = await mkdtemp(join(os.tmpdir(), 'geo-go-static-smoke-'));
    const browserArguments = [
        '--headless=new',
        `--remote-debugging-port=${browserPort}`,
        `--user-data-dir=${profilePath}`,
        '--disable-background-networking',
        '--disable-default-apps',
        '--disable-dev-shm-usage',
        '--disable-extensions',
        '--disable-gpu',
        '--disable-sync',
        '--hide-scrollbars',
        '--no-default-browser-check',
        '--no-first-run',
        '--window-size=390,844',
        'about:blank'
    ];
    if (typeof process.getuid === 'function' && process.getuid() === 0) browserArguments.unshift('--no-sandbox');

    const chrome = spawn(chromePath, browserArguments, {
        windowsHide: true,
        stdio: 'ignore'
    });

    try {
        await waitForJson(`http://127.0.0.1:${browserPort}/json/version`);
        const result = await inspectStaticFallback({ browserPort, origin: staticServer.origin });
        const assetRequestPattern = DIST_ROOT_MODE
            ? /\/assets\/[^?\s]+\.(?:css|js)$/i
            : /\/dist\/assets\/[^?\s]+\.(?:css|js)$/i;
        const servedCompiledCss = staticServer.servedRequests.some(request => assetRequestPattern.test(request) && /\.css$/i.test(request));
        const servedCompiledJs = staticServer.servedRequests.some(request => assetRequestPattern.test(request) && /\.js$/i.test(request));
        invariant(servedCompiledCss && servedCompiledJs, `The fallback did not request both compiled CSS and JavaScript (${staticServer.servedRequests.join(', ')}).`);

        const missingAsset = await fetch(`${staticServer.origin}/assets/geo-go-missing-build.js`);
        invariant(missingAsset.status === 404, `A missing JavaScript asset returned ${missingAsset.status} instead of 404.`);
        invariant(!String(missingAsset.headers.get('content-type')).includes('text/html'), 'A missing JavaScript asset was replaced with HTML.');

        console.log(`Geo Go ${DIST_ROOT_MODE ? 'production dist-root' : 'repository-root static'} smoke test: PASS`);
        console.log(JSON.stringify({
            origin: staticServer.origin,
            mode: result.mode,
            bodyFont: result.bodyFont,
            button: result.button,
            cssAssets: [...new Set([...result.cssResources, ...result.linkedCss])],
            heroAssets: result.heroAssets,
            serviceWorker: result.serviceWorker,
            horizontalOverflow: result.horizontalOverflow,
            uncaught: result.uncaught,
            failedCodeRequests: result.failedCodeRequests
        }, null, 2));
    } finally {
        chrome.kill();
        await staticServer.close().catch(() => {});
        await rm(profilePath, { recursive: true, force: true }).catch(() => {});
    }
}

main().catch(error => {
    console.error(`Geo Go ${DIST_ROOT_MODE ? 'production dist-root' : 'repository-root static'} smoke test: FAIL`);
    console.error(error.stack || error);
    process.exitCode = 1;
});
