import test from 'node:test';
import assert from 'node:assert/strict';

const PRIMARY_ENDPOINT = 'https://overpass-api.de/api/interpreter';
const SECONDARY_ENDPOINT = 'https://overpass.kumi.systems/api/interpreter';
const TERTIARY_ENDPOINT = 'https://maps.mail.ru/osm/tools/overpass/api/interpreter';

function createStorageMock() {
    const records = new Map();
    return {
        getItem: key => records.get(key) ?? null,
        setItem: (key, value) => records.set(key, value),
        removeItem: key => records.delete(key)
    };
}

async function withBrowserMocks(fetchMock, run) {
    const originalFetch = globalThis.fetch;
    const originalLocalStorage = globalThis.localStorage;
    globalThis.fetch = fetchMock;
    globalThis.localStorage = createStorageMock();

    try {
        await run();
    } finally {
        if (originalFetch === undefined) delete globalThis.fetch;
        else globalThis.fetch = originalFetch;
        if (originalLocalStorage === undefined) delete globalThis.localStorage;
        else globalThis.localStorage = originalLocalStorage;
    }
}

test('a valid empty Overpass response remains fresh and avoids another fetch', async () => {
    let fetchCalls = 0;
    await withBrowserMocks(async () => {
        fetchCalls += 1;
        return {
            ok: true,
            json: async () => ({ elements: [] })
        };
    }, async () => {
        const cache = await import(`../src/services/mapCacheService.js?test=empty-${Date.now()}`);

        assert.equal(await cache.ensureLargeAreaCache(6.9271, 79.8612), true);
        assert.equal(cache.getLocalMapCache().length, 0);
        assert.equal(cache.isMapCacheFresh(6.9271, 79.8612), true);

        assert.equal(await cache.ensureLargeAreaCache(6.9271, 79.8612), true);
        assert.equal(fetchCalls, 1);
    });
});

test('a hedged endpoint can win while the primary request is still pending', async () => {
    const requestedEndpoints = [];
    let primaryAborted = false;
    let markSecondaryStarted;
    const secondaryStarted = new Promise(resolve => {
        markSecondaryStarted = resolve;
    });

    await withBrowserMocks((url, { signal }) => {
        const endpoint = [PRIMARY_ENDPOINT, SECONDARY_ENDPOINT, TERTIARY_ENDPOINT]
            .find(candidate => url.startsWith(candidate));
        requestedEndpoints.push(endpoint);

        if (endpoint === PRIMARY_ENDPOINT) {
            return new Promise((_, reject) => {
                signal.addEventListener('abort', () => {
                    primaryAborted = true;
                    reject(new Error('primary aborted'));
                }, { once: true });
            });
        }

        if (endpoint === SECONDARY_ENDPOINT) {
            markSecondaryStarted();
            return Promise.resolve({
                ok: true,
                json: async () => ({ elements: [] })
            });
        }

        return Promise.resolve({
            ok: true,
            json: async () => ({ elements: [] })
        });
    }, async () => {
        const cache = await import(`../src/services/mapCacheService.js?test=hedge-${Date.now()}`);
        const refresh = cache.ensureLargeAreaCache(6.9271, 79.8612);
        let waitTimeout;

        try {
            await Promise.race([
                secondaryStarted,
                new Promise((_, reject) => {
                    waitTimeout = setTimeout(() => reject(new Error('secondary endpoint did not start')), 3000);
                })
            ]);
        } finally {
            clearTimeout(waitTimeout);
        }

        assert.equal(await refresh, true);
        assert.equal(primaryAborted, true);
        assert.deepEqual(requestedEndpoints, [PRIMARY_ENDPOINT, SECONDARY_ENDPOINT]);
    });
});

test('a successful refresh remains usable when persistent storage is unavailable', async () => {
    await withBrowserMocks(async () => ({
        ok: true,
        json: async () => ({
            elements: [{
                type: 'node',
                id: 1,
                lat: 6.9272,
                lon: 79.8613,
                tags: { shop: 'supermarket', name: 'Memory Market' }
            }]
        })
    }), async () => {
        const cache = await import(`../src/services/mapCacheService.js?test=storage-${Date.now()}`);
        globalThis.localStorage.setItem = () => {
            throw new Error('storage blocked');
        };

        const originalWarn = console.warn;
        console.warn = () => {};
        try {
            assert.equal(await cache.ensureLargeAreaCache(6.9271, 79.8612), true);
            assert.equal(cache.isMapCacheFresh(6.9271, 79.8612), true);
            assert.equal(cache.getLocalMapCache()[0]?.name, 'Memory Market');
        } finally {
            console.warn = originalWarn;
        }
    });
});
