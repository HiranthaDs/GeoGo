import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

// Opens two isolated browser profiles against Auth and Firestore emulators to
// verify that shopping presence propagates through the real UI and cloud code.
const ROOT = path.resolve(import.meta.dirname, '..');
const CHROME_CANDIDATES = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
].filter(Boolean);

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
            if ((await fetch(url)).ok) return;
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
            for (const listener of this.listeners.get(message.method) || []) listener(message.params || {});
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
            throw new Error(response.exceptionDetails.exception?.description
                || response.exceptionDetails.text
                || 'Evaluation failed');
        }
        return response.result.value;
    }

    close() {
        this.webSocket.close();
    }
}

function parseEmulatorAddress(value, fallbackPort) {
    const address = String(value || `127.0.0.1:${fallbackPort}`);
    const separator = address.lastIndexOf(':');
    return {
        host: address.slice(0, separator).replace(/^\[|\]$/g, '') || '127.0.0.1',
        port: Number(address.slice(separator + 1)) || fallbackPort
    };
}

function browserSetup({ firestore, auth }) {
    // This hook must run before Firebase modules evaluate; production builds
    // cannot observe it because firebase.js accepts it only in Vite development.
    return String.raw`
        (() => {
            window.__GEO_GO_FIREBASE_EMULATORS__ = ${JSON.stringify({
                host: firestore.host,
                firestorePort: firestore.port,
                authPort: auth.port
            })};
            try { localStorage.setItem('pwa_prompt_shown', 'true'); } catch {}

            let watchId = 0;
            Object.defineProperty(navigator, 'geolocation', {
                configurable: true,
                value: {
                    watchPosition(success) {
                        const id = ++watchId;
                        setTimeout(() => success({
                            coords: { latitude: 6.9271, longitude: 79.8612, accuracy: 8 },
                            timestamp: Date.now()
                        }), 20);
                        return id;
                    },
                    clearWatch() {}
                }
            });
            Object.defineProperty(navigator, 'wakeLock', {
                configurable: true,
                value: { request: async () => ({ release: async () => {} }) }
            });
            Object.defineProperty(navigator, 'vibrate', {
                configurable: true,
                value: () => true
            });
            class FakeNotification {
                static permission = 'denied';
                static requestPermission = async () => 'denied';
            }
            Object.defineProperty(window, 'Notification', { configurable: true, value: FakeNotification });

            const realFetch = window.fetch.bind(window);
            window.fetch = async (input, init) => {
                const url = String(input?.url || input);
                if (url.includes('overpass-api.de')) {
                    return new Response(JSON.stringify({ elements: [] }), {
                        status: 200,
                        headers: { 'content-type': 'application/json' }
                    });
                }
                return realFetch(input, init);
            };
        })();
    `;
}

async function waitFor(session, expression, description, timeout = 20_000) {
    const deadline = Date.now() + timeout;
    let lastValue;
    while (Date.now() < deadline) {
        lastValue = await session.evaluate(expression);
        if (lastValue) return lastValue;
        await delay(100);
    }
    throw new Error(`Timed out waiting for ${description}. Last value: ${JSON.stringify(lastValue)}`);
}

async function startBrowser(chromePath, setupScript, appUrl, label) {
    const port = await freePort();
    const profilePath = await mkdtemp(path.join(os.tmpdir(), `geo-go-${label}-`));
    const processHandle = spawn(chromePath, [
        '--headless=new',
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profilePath}`,
        '--disable-gpu',
        '--disable-background-networking',
        '--disable-default-apps',
        '--disable-extensions',
        '--disable-sync',
        '--no-default-browser-check',
        '--no-first-run',
        '--mute-audio',
        'about:blank'
    ], { windowsHide: true, stdio: 'ignore' });
    await waitForJson(`http://127.0.0.1:${port}/json/version`);
    const target = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' }).then(response => response.json());
    const session = await new CdpSession(target.webSocketDebuggerUrl).connect();
    const errors = [];
    session.on('Runtime.exceptionThrown', event => {
        errors.push(event.exceptionDetails?.exception?.description || event.exceptionDetails?.text || 'Unknown exception');
    });
    await Promise.all([
        session.send('Page.enable'),
        session.send('Runtime.enable'),
        session.send('Network.enable')
    ]);
    await session.send('Page.addScriptToEvaluateOnNewDocument', { source: setupScript });
    await session.send('Page.navigate', { url: `${appUrl}/#map` });
    await waitFor(session, `Boolean(document.querySelector('#start-btn'))`, `${label} Map UI`);
    return {
        session,
        errors,
        processHandle,
        profilePath,
        targetId: target.id,
        port,
        async close() {
            session.close();
            await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`).catch(() => {});
            processHandle.kill();
            await rm(profilePath, { recursive: true, force: true }).catch(() => {});
        }
    };
}

async function createUser(client, account) {
    return client.session.evaluate(`import('/tests/browser/emulatorClient.js').then(module => (
        module.createBrowserTestUser(${JSON.stringify(account)})
    ))`);
}

async function main() {
    const chromePath = CHROME_CANDIDATES.find(candidate => existsSync(candidate));
    invariant(chromePath, 'Chrome or Edge was not found. Set CHROME_PATH to a Chromium executable.');
    invariant(process.env.FIRESTORE_EMULATOR_HOST, 'Run with `npm run test:ui-sync` so Firestore is isolated.');
    invariant(process.env.FIREBASE_AUTH_EMULATOR_HOST, 'Run with `npm run test:ui-sync` so Auth is isolated.');

    const firestore = parseEmulatorAddress(process.env.FIRESTORE_EMULATOR_HOST, 8080);
    const auth = parseEmulatorAddress(process.env.FIREBASE_AUTH_EMULATOR_HOST, 9099);
    const vitePort = await freePort();
    const appUrl = `http://127.0.0.1:${vitePort}`;
    const viteLogs = [];
    const vite = spawn(process.execPath, [
        path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'),
        '--host', '127.0.0.1',
        '--port', String(vitePort),
        '--strictPort'
    ], { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    vite.stdout.on('data', chunk => viteLogs.push(String(chunk)));
    vite.stderr.on('data', chunk => viteLogs.push(String(chunk)));

    let shopper;
    let observer;
    try {
        await waitForHttp(appUrl, vite, viteLogs);
        const setupScript = browserSetup({ firestore, auth });
        [shopper, observer] = await Promise.all([
            startBrowser(chromePath, setupScript, appUrl, 'shopper'),
            startBrowser(chromePath, setupScript, appUrl, 'observer')
        ]);

        const password = 'GeoGo-test-2026!';
        const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const shopperAccount = {
            email: `shopper-${unique}@example.test`,
            password,
            name: 'Nina Shopper',
            photo: `${appUrl}/assets/app-icon.png`
        };
        const observerAccount = {
            email: `observer-${unique}@example.test`,
            password,
            name: 'Owen Observer',
            photo: `${appUrl}/assets/app-icon.png`
        };

        await Promise.all([
            createUser(shopper, shopperAccount),
            createUser(observer, observerAccount)
        ]);
        const roomId = await shopper.session.evaluate(`import('/tests/browser/emulatorClient.js').then(module => (
            module.createRoomAndInvite(${JSON.stringify(observerAccount.email)})
        ))`);
        invariant(roomId, 'The host did not receive a cloud room ID.');
        const joined = await observer.session.evaluate(`import('/tests/browser/emulatorClient.js').then(module => (
            module.joinTestRoom(${JSON.stringify(roomId)})
        ))`);
        invariant(joined?.roomId === roomId, `Observer joined the wrong room: ${JSON.stringify(joined)}`);

        await waitFor(shopper.session, `(() => {
            const action = document.querySelector('#shopping-presence-action');
            return action && /I'm shopping/i.test(action.textContent);
        })()`, 'shopper presence action');
        await shopper.session.evaluate(`document.querySelector('#start-btn').click()`);

        const shopperLocal = await waitFor(shopper.session, `(() => {
            const count = document.querySelector('#shopping-presence-count')?.textContent || '';
            const row = [...document.querySelectorAll('#shopping-presence-list [data-shopping-member]')]
                .find(candidate => /Nina Shopper/i.test(candidate.textContent));
            return /1 shopping now/i.test(count) && row
                ? { count, text: row.textContent, hasPhoto: Boolean(row.querySelector('img')) }
                : null;
        })()`, 'shopper to render their own active trip');

        let observerMap;
        try {
            observerMap = await waitFor(observer.session, `(() => {
                const count = document.querySelector('#shopping-presence-count')?.textContent || '';
                const row = [...document.querySelectorAll('#shopping-presence-list [data-shopping-member]')]
                    .find(candidate => /Nina Shopper/i.test(candidate.textContent));
                if (!/1 shopping now/i.test(count) || !row) return null;
                return {
                    count,
                    text: row.textContent,
                    hasPhoto: Boolean(row.querySelector('img')),
                    emptyHidden: document.querySelector('#shopping-presence-empty')?.classList.contains('hidden')
                };
            })()`, 'observer Map Room activity to show the shopper', 30_000);
        } catch (error) {
            const [shopperState, observerState, observerUi] = await Promise.all([
                shopper.session.evaluate(`import('/tests/browser/emulatorClient.js').then(module => module.browserTestState())`),
                observer.session.evaluate(`import('/tests/browser/emulatorClient.js').then(module => module.browserTestState())`),
                observer.session.evaluate(`({
                    count: document.querySelector('#shopping-presence-count')?.textContent || '',
                    empty: document.querySelector('#shopping-presence-empty')?.textContent || '',
                    members: [...document.querySelectorAll('#shopping-presence-list [data-shopping-member]')].map(row => row.textContent),
                    syncStatus: document.querySelector('#shopping-presence-sync-status')?.textContent || ''
                })`)
            ]);
            throw new Error(`${error.message}\nTwo-browser state: ${JSON.stringify({
                shopperState,
                observerState,
                observerUi,
                shopperErrors: shopper.errors,
                observerErrors: observer.errors
            }, null, 2)}`);
        }
        invariant(observerMap.hasPhoto, `Observer Map omitted the shopper profile picture: ${JSON.stringify(observerMap)}`);
        invariant(observerMap.emptyHidden, `Observer Map still displayed its empty state: ${JSON.stringify(observerMap)}`);
        invariant(/Since /i.test(observerMap.text), `Observer Map omitted the shopping start time: ${JSON.stringify(observerMap)}`);

        await observer.session.evaluate(`window.location.hash = '#dashboard'`);
        const observerHome = await waitFor(observer.session, `(() => {
            const count = document.querySelector('#dashboard-shopping-count')?.textContent || '';
            const row = [...document.querySelectorAll('#dashboard-shopping-members [data-shopping-member]')]
                .find(candidate => /Nina Shopper/i.test(candidate.textContent));
            if (!/1 active/i.test(count) || !row) return null;
            return {
                count,
                text: row.textContent,
                hasPhoto: Boolean(row.querySelector('img')),
                emptyHidden: document.querySelector('#dashboard-shopping-empty')?.classList.contains('hidden')
            };
        })()`, 'observer Home Shopping now to show the shopper', 20_000);
        invariant(observerHome.hasPhoto, `Observer Home omitted the shopper profile picture: ${JSON.stringify(observerHome)}`);
        invariant(observerHome.emptyHidden, `Observer Home still displayed its empty state: ${JSON.stringify(observerHome)}`);
        invariant(/Since /i.test(observerHome.text), `Observer Home omitted the shopping start time: ${JSON.stringify(observerHome)}`);

        invariant(shopper.errors.length === 0, `Shopper browser errors:\n${shopper.errors.join('\n')}`);
        invariant(observer.errors.length === 0, `Observer browser errors:\n${observer.errors.join('\n')}`);

        console.log('Geo Go two-account room presence UI test: PASS');
        console.log(JSON.stringify({ roomId, shopperLocal, observerMap, observerHome }, null, 2));
    } finally {
        await Promise.allSettled([shopper?.close(), observer?.close()]);
        vite.kill();
        await delay(150);
    }
}

main().catch(error => {
    console.error('Geo Go two-account room presence UI test: FAIL');
    console.error(error.stack || error);
    process.exitCode = 1;
});
