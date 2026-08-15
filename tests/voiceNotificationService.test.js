import test from 'node:test';
import assert from 'node:assert/strict';

function installBrowserSpeechMocks() {
    const storage = new Map();
    const spoken = [];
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
        cancel: () => {},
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
    return { spoken };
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
