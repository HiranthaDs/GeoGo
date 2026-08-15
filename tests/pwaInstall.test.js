import assert from 'node:assert/strict';
import test from 'node:test';

import {
    getIOSBrowserName,
    getIOSDeviceName,
    getInstallPlatform,
    isAndroidDevice,
    isIOSDevice,
    isPWAStandalone
} from '../src/core/pwaInstall.js';

const IPHONE_SAFARI = {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Version/18.0 Safari/604.1',
    platform: 'iPhone',
    maxTouchPoints: 5
};

test('detects iPhone and its browser for the Home Screen guide', () => {
    assert.equal(isIOSDevice(IPHONE_SAFARI), true);
    assert.equal(getInstallPlatform(IPHONE_SAFARI), 'ios');
    assert.equal(getIOSDeviceName(IPHONE_SAFARI), 'iPhone');
    assert.equal(getIOSBrowserName(IPHONE_SAFARI), 'Safari');

    assert.equal(getIOSBrowserName({
        ...IPHONE_SAFARI,
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) CriOS/140.0 Mobile/15E148 Safari/604.1'
    }), 'Chrome');
});

test('detects modern iPadOS when it uses a desktop-style Mac identity', () => {
    const desktopModeIPad = {
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 5
    };

    assert.equal(isIOSDevice(desktopModeIPad), true);
    assert.equal(getInstallPlatform(desktopModeIPad), 'ios');
    assert.equal(getIOSDeviceName(desktopModeIPad), 'iPad');

    assert.equal(isIOSDevice({ ...desktopModeIPad, maxTouchPoints: 0 }), false);
});

test('detects Android independently from Apple mobile devices', () => {
    const android = {
        userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36',
        platform: 'Linux armv8l',
        maxTouchPoints: 5
    };

    assert.equal(isAndroidDevice(android), true);
    assert.equal(isIOSDevice(android), false);
    assert.equal(getInstallPlatform(android), 'android');
});

test('recognizes installed display modes and Android app referrers', () => {
    assert.equal(isPWAStandalone({
        navigator: { standalone: false },
        document: { referrer: '' },
        matchMedia: query => ({ matches: query === '(display-mode: standalone)' })
    }), true);

    assert.equal(isPWAStandalone({
        navigator: { standalone: true },
        document: { referrer: '' },
        matchMedia: () => ({ matches: false })
    }), true);

    assert.equal(isPWAStandalone({
        navigator: { standalone: false },
        document: { referrer: 'android-app://com.android.chrome/' },
        matchMedia: () => ({ matches: false })
    }), true);

    assert.equal(isPWAStandalone({
        navigator: { standalone: false },
        document: { referrer: 'https://example.com/' },
        matchMedia: () => ({ matches: false })
    }), false);
});
