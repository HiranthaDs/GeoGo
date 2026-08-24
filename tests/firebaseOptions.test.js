import test from 'node:test';
import assert from 'node:assert/strict';
import {
    DEFAULT_FIREBASE_CONFIG,
    resolveFirebaseConfig
} from '../src/config/firebaseOptions.js';

test('Firebase config has complete deployment defaults when build variables are absent', () => {
    const config = resolveFirebaseConfig();

    assert.equal(config, DEFAULT_FIREBASE_CONFIG);
    assert.ok(config.apiKey);
    assert.ok(config.authDomain);
    assert.ok(config.projectId);
    assert.ok(config.storageBucket);
    assert.ok(config.messagingSenderId);
    assert.ok(config.appId);
    assert.ok(Object.isFrozen(config));
});

test('a complete environment config replaces the deployment defaults', () => {
    const environmentConfig = {
        apiKey: 'test-api-key',
        authDomain: 'test.example.com',
        projectId: 'test-project',
        storageBucket: 'test-project.example.com',
        messagingSenderId: '123456',
        appId: 'test-app-id',
        measurementId: 'test-measurement-id'
    };

    assert.deepEqual(resolveFirebaseConfig(environmentConfig), environmentConfig);
});

test('a partial environment config fails before Firebase initializes', () => {
    assert.throws(
        () => resolveFirebaseConfig({ apiKey: 'different-project-key' }),
        error => error.code === 'firebase/config-incomplete'
            && /authDomain/.test(error.message)
            && /projectId/.test(error.message)
    );
});

test('a fork without Analytics does not inherit the default project measurement id', () => {
    const config = resolveFirebaseConfig({
        apiKey: 'test-api-key',
        authDomain: 'test.example.com',
        projectId: 'test-project',
        storageBucket: 'test-project.example.com',
        messagingSenderId: '123456',
        appId: 'test-app-id'
    });

    assert.equal(config.measurementId, undefined);
});
