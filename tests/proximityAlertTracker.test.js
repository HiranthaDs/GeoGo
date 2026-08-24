import test from 'node:test';
import assert from 'node:assert/strict';
import {
    ProximityAlertTracker,
    isProximityAlertConfident
} from '../src/core/proximityAlertTracker.js';

const FIVE_MINUTES = 5 * 60 * 1000;

function shop(distance, overrides = {}) {
    return {
        name: 'Central Market',
        lat: 6.9271,
        lon: 79.8612,
        distance,
        ...overrides
    };
}

test('first confident entry alerts immediately at the 500 metre boundary', () => {
    const tracker = new ProximityAlertTracker({ now: () => 1_000 });
    const store = shop(500);

    assert.deepEqual(
        tracker.update([store], { alertsEnabled: true, accuracy: 20 }),
        [store]
    );
});

test('repeated fixes inside the entry radius do not repeat an alert', () => {
    const tracker = new ProximityAlertTracker({ now: () => 1_000 });

    assert.equal(tracker.update([shop(480)], { alertsEnabled: true, accuracy: 10 }).length, 1);
    assert.deepEqual(tracker.update([shop(470)], { alertsEnabled: true, accuracy: 10 }), []);
    assert.deepEqual(tracker.update([shop(500)], { alertsEnabled: true, accuracy: 10 }), []);
});

test('550 metre exit hysteresis prevents boundary jitter from becoming a new entry', () => {
    let now = 0;
    const tracker = new ProximityAlertTracker({ now: () => now });

    assert.equal(tracker.update([shop(490)], { alertsEnabled: true, accuracy: 10 }).length, 1);
    now = FIVE_MINUTES;
    assert.deepEqual(tracker.update([shop(540)], { alertsEnabled: true, accuracy: 10 }), []);
    assert.deepEqual(tracker.update([shop(495)], { alertsEnabled: true, accuracy: 10 }), []);

    assert.deepEqual(tracker.update([shop(551)], { alertsEnabled: true, accuracy: 10 }), []);
    assert.deepEqual(tracker.update([shop(525)], { alertsEnabled: true, accuracy: 10 }), []);
    assert.equal(tracker.update([shop(500)], { alertsEnabled: true, accuracy: 10 }).length, 1);
});

test('re-entry is suppressed during cooldown and allowed at five minutes', () => {
    let now = 10_000;
    const tracker = new ProximityAlertTracker({ now: () => now });

    assert.equal(tracker.update([shop(100)], { alertsEnabled: true, accuracy: 10 }).length, 1);
    tracker.update([shop(551)], { alertsEnabled: true, accuracy: 10 });

    now += FIVE_MINUTES - 1;
    assert.deepEqual(tracker.update([shop(100)], { alertsEnabled: true, accuracy: 10 }), []);
    tracker.update([shop(551)], { alertsEnabled: true, accuracy: 10 });

    now += 1;
    assert.equal(tracker.update([shop(100)], { alertsEnabled: true, accuracy: 10 }).length, 1);
});

test('coarse accuracy requires the full uncertainty range to fit inside 500 metres', () => {
    assert.equal(isProximityAlertConfident(500, 200), true);
    assert.equal(isProximityAlertConfident(299, 201), true);
    assert.equal(isProximityAlertConfident(300, 201), false);
    assert.equal(isProximityAlertConfident(100, null), true);

    const confidentTracker = new ProximityAlertTracker();
    assert.equal(
        confidentTracker.update([shop(150)], { alertsEnabled: true, accuracy: 300 }).length,
        1
    );

    const uncertainTracker = new ProximityAlertTracker();
    assert.deepEqual(
        uncertainTracker.update([shop(201)], { alertsEnabled: true, accuracy: 300 }),
        []
    );
});

test('disabled alerts suppress entry and reset inside state while preserving cooldown', () => {
    let now = 0;
    const tracker = new ProximityAlertTracker({ now: () => now });

    assert.deepEqual(tracker.update([shop(100)], { alertsEnabled: false, accuracy: null }), []);
    assert.equal(tracker.update([shop(100)], { alertsEnabled: true, accuracy: null }).length, 1);

    tracker.update([shop(100)], { alertsEnabled: false, accuracy: null });
    now = FIVE_MINUTES - 1;
    assert.deepEqual(tracker.update([shop(100)], { alertsEnabled: true, accuracy: null }), []);

    tracker.reset();
    assert.deepEqual(tracker.update([shop(100)], { alertsEnabled: true, accuracy: 10 }), []);
    tracker.reset({ clearCooldown: true });
    assert.equal(tracker.update([shop(100)], { alertsEnabled: true, accuracy: 10 }).length, 1);
});
