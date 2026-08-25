const REQUIRED_FIREBASE_KEYS = Object.freeze([
    'apiKey',
    'authDomain',
    'projectId',
    'storageBucket',
    'messagingSenderId',
    'appId'
]);

// Firebase web configuration identifies the client project; it is not a
// server credential. Environment values can replace this complete config when
// deploying a fork to a different Firebase project.
export const DEFAULT_FIREBASE_CONFIG = Object.freeze({
    apiKey: 'AIzaSyBM9Q2JzjLYBaM3wv4xOO3MRft0BOsh4Zg',
    authDomain: 'geo-fencing-cb789.firebaseapp.com',
    projectId: 'geo-fencing-cb789',
    storageBucket: 'geo-fencing-cb789.firebasestorage.app',
    messagingSenderId: '556019220920',
    appId: '1:556019220920:web:0ac5335a2be322fbbe8f4d',
    measurementId: 'G-FY2MGMHT6Z'
});

function normalizeConfig(config = {}) {
    return Object.fromEntries(Object.entries(config).map(([key, value]) => [
        key,
        typeof value === 'string' ? value.trim() : ''
    ]));
}

export function resolveFirebaseConfig(environmentConfig = {}) {
    const overrides = normalizeConfig(environmentConfig);
    const suppliedRequiredKeys = REQUIRED_FIREBASE_KEYS.filter(key => overrides[key]);

    // Never combine two Firebase projects accidentally. Overrides are accepted
    // only as a complete set; one stray deployment variable fails startup clearly.
    if (suppliedRequiredKeys.length > 0 && suppliedRequiredKeys.length !== REQUIRED_FIREBASE_KEYS.length) {
        const missingKeys = REQUIRED_FIREBASE_KEYS.filter(key => !overrides[key]);
        const error = new Error(`Incomplete Firebase configuration. Missing: ${missingKeys.join(', ')}`);
        error.code = 'firebase/config-incomplete';
        throw error;
    }

    if (suppliedRequiredKeys.length === 0) {
        return DEFAULT_FIREBASE_CONFIG;
    }

    const resolved = Object.fromEntries(REQUIRED_FIREBASE_KEYS.map(key => [key, overrides[key]]));
    if (overrides.measurementId) resolved.measurementId = overrides.measurementId;
    return Object.freeze(resolved);
}
