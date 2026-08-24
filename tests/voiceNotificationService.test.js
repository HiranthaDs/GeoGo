import test from 'node:test';
import assert from 'node:assert/strict';

function installBrowserSpeechMocks() {
    const storage = new Map();
    const spoken = [];
    let cancelCount = 0;
    class MockUtterance {
        constructor(text) {
            this.text = text;
        }
    }
    class MockCustomEvent {
        constructor(type, options) {
            this.type = type;
            this.detail = options?.detail;
        }
    }
    const voices = [
        { name: 'Microsoft Mark', lang: 'en-US', localService: true, default: true, voiceURI: 'mark' },
        { name: 'Microsoft Zira', lang: 'en-US', localService: true, default: false, voiceURI: 'zira' }
    ];
    const speechSynthesis = {
        getVoices: () => voices,
        speak: utterance => spoken.push(utterance),
        cancel: () => { cancelCount += 1; },
        resume: () => {},
        addEventListener: () => {}
    };

    globalThis.CustomEvent = MockCustomEvent;
    Object.defineProperty(globalThis, 'navigator', {
        value: { language: 'en-US' },
        configurable: true,
        writable: true
    });
    globalThis.localStorage = {
        getItem: key => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value)
    };
    globalThis.window = {
        speechSynthesis,
        SpeechSynthesisUtterance: MockUtterance,
        dispatchEvent: () => true
    };
    return {
        spoken,
        getCancelCount: () => cancelCount
    };
}

test('female voice is preferred and activation is confirmed on speech start', async () => {
    const { spoken } = installBrowserSpeechMocks();
    const voice = await import(`../src/services/voiceNotificationService.js?test=${Date.now()}`);
    const result = voice.activateVoiceNotifications();

    assert.equal(result.accepted, true);
    assert.equal(spoken.length, 1);
    assert.equal(spoken[0].text, 'Voice alerts ready.');
    assert.equal(spoken[0].voice.name, 'Microsoft Zira');
    assert.equal(voice.getVoiceNotificationState().status, 'queued');

    spoken[0].onstart();
    assert.equal(voice.getVoiceNotificationState().status, 'speaking');
    spoken[0].onend();
    assert.equal(voice.getVoiceNotificationState().status, 'ready');
});

test('store announcement contains a capped natural-language item list', async () => {
    const { spoken } = installBrowserSpeechMocks();
    const voice = await import(`../src/services/voiceNotificationService.js?test=${Date.now()}-items`);
    const result = voice.announceNearbyStore('Central Market', [
        { name: 'Milk' }, { name: 'Bread' }, { name: 'Eggs' },
        { name: 'Tea' }, { name: 'Rice' }, { name: 'Soap' }
    ]);

    assert.equal(result.accepted, true);
    assert.equal(
        spoken[0].text,
        'You are near Central Market. Remember to buy Milk, Bread, Eggs, Tea, and Rice. You also have 1 more item on your list.'
    );
    spoken[0].onstart();
    spoken[0].onend();
});

test('shop discovery immediately names the shop, distance, and matching items', async () => {
    const { spoken } = installBrowserSpeechMocks();
    const voice = await import(`../src/services/voiceNotificationService.js?test=${Date.now()}-discovery`);
    const result = voice.announceShopFound({
        name: 'Green Market',
        distance: 126.4,
        buyableItems: [
            { name: 'Milk' },
            { name: 'Bread' },
            { name: 'Eggs' },
            { name: 'Rice' },
            { name: 'Tea' }
        ]
    }, 2);

    assert.equal(result.accepted, true);
    assert.equal(
        spoken[0].text,
        'Shop found. Green Market is 126 meters away. You can buy Milk, Bread, Eggs, and Rice there. There is 1 more matching item. 2 more matching shops are also nearby.'
    );
    assert.equal(spoken[0].voice.name, 'Microsoft Zira');
    spoken[0].onstart();
    spoken[0].onend();
});

test('disabled voice preferences prevent automatic store announcements', async () => {
    const { spoken } = installBrowserSpeechMocks();
    const voice = await import(`../src/services/voiceNotificationService.js?test=${Date.now()}-disabled`);

    voice.setVoiceNotificationsEnabled(false);
    const result = voice.announceShopFound({
        name: 'Silent Market',
        distance: 75,
        buyableItems: [{ name: 'Milk' }]
    });

    assert.equal(result.accepted, false);
    assert.equal(result.reason, 'disabled');
    assert.equal(spoken.length, 0);
    assert.equal(voice.getVoiceNotificationState().hasPendingReminder, false);
});

test('shop discovery preempts activation and ignores stale activation callbacks', async () => {
    const { spoken, getCancelCount } = installBrowserSpeechMocks();
    const voice = await import(`../src/services/voiceNotificationService.js?test=${Date.now()}-preempt`);

    const activation = voice.activateVoiceNotifications();
    assert.equal(activation.accepted, true);
    assert.equal(spoken.length, 1);
    const activationUtterance = spoken[0];

    const discovery = voice.announceShopFound({
        name: 'Priority Market',
        distance: 42,
        buyableItems: [{ name: 'Bread' }]
    });

    assert.equal(discovery.accepted, true);
    assert.equal(getCancelCount(), 1);
    assert.equal(spoken.length, 2);
    assert.equal(voice.getVoiceNotificationState().status, 'queued');
    assert.equal(voice.getVoiceNotificationState().hasPendingReminder, true);

    activationUtterance.onstart();
    activationUtterance.onerror({ error: 'interrupted' });
    assert.equal(voice.getVoiceNotificationState().status, 'queued');
    assert.equal(voice.getVoiceNotificationState().hasPendingReminder, true);

    const discoveryUtterance = spoken[1];
    discoveryUtterance.onstart();
    assert.equal(voice.getVoiceNotificationState().status, 'speaking');
    assert.equal(voice.getVoiceNotificationState().hasPendingReminder, false);

    activationUtterance.onend();
    assert.equal(voice.getVoiceNotificationState().status, 'speaking');

    discoveryUtterance.onend();
    assert.equal(voice.getVoiceNotificationState().status, 'ready');

    const reactivation = voice.activateVoiceNotifications();
    assert.equal(reactivation.reason, 'already-active');
    assert.equal(spoken.length, 2);
});
