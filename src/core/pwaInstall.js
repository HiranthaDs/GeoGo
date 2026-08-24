const IOS_DEVICE_PATTERN = /iPad|iPhone|iPod/i;
const ANDROID_DEVICE_PATTERN = /Android/i;

function readNavigatorValue(navigatorLike, key) {
    return navigatorLike?.[key] ?? '';
}

export function isIOSDevice(navigatorLike = globalThis.navigator) {
    const userAgent = String(readNavigatorValue(navigatorLike, 'userAgent'));
    const platform = String(readNavigatorValue(navigatorLike, 'platform'));
    const touchPoints = Number(readNavigatorValue(navigatorLike, 'maxTouchPoints')) || 0;

    // iPadOS can identify itself as macOS, but its touch-point count exposes the
    // tablet case needed for the iOS installation instructions.
    return IOS_DEVICE_PATTERN.test(userAgent)
        || (/^Mac/i.test(platform) && touchPoints > 1);
}

export function isAndroidDevice(navigatorLike = globalThis.navigator) {
    return ANDROID_DEVICE_PATTERN.test(String(readNavigatorValue(navigatorLike, 'userAgent')));
}

export function getInstallPlatform(navigatorLike = globalThis.navigator) {
    if (isIOSDevice(navigatorLike)) return 'ios';
    if (isAndroidDevice(navigatorLike)) return 'android';
    return 'other';
}

export function getIOSDeviceName(navigatorLike = globalThis.navigator) {
    if (!isIOSDevice(navigatorLike)) return null;

    const userAgent = String(readNavigatorValue(navigatorLike, 'userAgent'));
    const platform = String(readNavigatorValue(navigatorLike, 'platform'));
    const touchPoints = Number(readNavigatorValue(navigatorLike, 'maxTouchPoints')) || 0;
    const isIPad = /iPad/i.test(userAgent) || (/^Mac/i.test(platform) && touchPoints > 1);
    return isIPad ? 'iPad' : 'iPhone';
}

export function getIOSBrowserName(navigatorLike = globalThis.navigator) {
    if (!isIOSDevice(navigatorLike)) return null;

    const userAgent = String(readNavigatorValue(navigatorLike, 'userAgent'));
    if (/CriOS/i.test(userAgent)) return 'Chrome';
    if (/EdgiOS/i.test(userAgent)) return 'Edge';
    if (/FxiOS/i.test(userAgent)) return 'Firefox';
    if (/OPiOS/i.test(userAgent)) return 'Opera';
    return /Safari/i.test(userAgent) ? 'Safari' : 'your browser';
}

export function isPWAStandalone(windowLike = globalThis) {
    const displayModes = ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay'];
    const matchesInstalledDisplayMode = displayModes.some(mode => {
        try {
            return windowLike.matchMedia?.(`(display-mode: ${mode})`)?.matches === true;
        } catch {
            return false;
        }
    });

    if (matchesInstalledDisplayMode || windowLike.navigator?.standalone === true) return true;

    try {
        // Trusted Web Activities expose installation through their referrer
        // rather than a browser display-mode media query.
        return String(windowLike.document?.referrer || '').startsWith('android-app://');
    } catch {
        return false;
    }
}
