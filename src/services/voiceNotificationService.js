const STORAGE_KEY = 'geoGo_voiceNotifications';
const DEFAULT_PREFERENCES = Object.freeze({
    enabled: true,
    rate: 0.95,
    pitch: 1,
    volume: 1,
    voiceURI: null
});

// SpeechSynthesisVoice has no gender field. These hints let us prefer common
// female voices while still falling back to a compatible local voice.
const FEMALE_VOICE_NAME_HINTS = [
    'female', 'samantha', 'victoria', 'karen', 'moira', 'tessa', 'fiona',
    'veena', 'zira', 'susan', 'hazel', 'aria', 'jenny', 'sonia', 'natasha',
    'ava', 'serena', 'salli', 'joanna', 'kendra', 'kimberly', 'amy', 'emma',
    'olivia', 'libby'
];

let preferences = loadPreferences();
let availableVoices = [];
let activeUtterances = new Set();
let pendingReminder = null;
let reminderSequence = 0;
let activationPending = false;
let activationConfirmed = false;
let voiceState = {
    status: preferences.enabled ? 'idle' : 'disabled',
    message: preferences.enabled ? 'Voice is ready to initialize.' : 'Voice reminders are off.',
    voiceName: null,
    error: null
};

function loadPreferences() {
    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
        return {
            ...DEFAULT_PREFERENCES,
            ...(saved && typeof saved === 'object' ? saved : {}),
            enabled: saved?.enabled === undefined ? DEFAULT_PREFERENCES.enabled : Boolean(saved.enabled)
        };
    } catch (error) {
        console.warn('Unable to load voice notification preferences:', error);
        return { ...DEFAULT_PREFERENCES };
    }
}

function savePreferences() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
    } catch (error) {
        console.warn('Unable to save voice notification preferences:', error);
    }
}

function normalizeText(value, fallback = '') {
    const normalized = String(value ?? '').replace(/\s+/g, ' ').trim();
    return normalized || fallback;
}

function formatSpokenList(items) {
    if (items.length === 1) return items[0];
    if (items.length === 2) return `${items[0]} and ${items[1]}`;
    return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

function dispatchVoiceState() {
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;

    window.dispatchEvent(new CustomEvent('voice-notification-status-changed', {
        detail: getVoiceNotificationState()
    }));
}

function updateVoiceState(status, message, details = {}) {
    voiceState = {
        ...voiceState,
        status,
        message,
        error: details.error ?? null,
        voiceName: details.voiceName ?? voiceState.voiceName
    };
    dispatchVoiceState();
}

function isLikelyFemaleVoice(voice) {
    const name = normalizeText(voice?.name).toLowerCase();
    return FEMALE_VOICE_NAME_HINTS.some(hint => name.includes(hint));
}

function refreshAvailableVoices() {
    if (!isVoiceNotificationSupported()) return [];

    availableVoices = window.speechSynthesis.getVoices() || [];
    dispatchVoiceState();
    return availableVoices;
}

function getCompatibleVoices() {
    const voices = availableVoices.length
        ? availableVoices
        : (isVoiceNotificationSupported() ? (window.speechSynthesis.getVoices() || []) : []);
    if (!availableVoices.length && voices.length) availableVoices = voices;
    if (!voices.length) return [];

    const browserLanguage = normalizeText(navigator.language, 'en-US').toLowerCase();
    const browserBaseLanguage = browserLanguage.split('-')[0];
    const englishVoices = voices.filter(voice => normalizeText(voice.lang).toLowerCase().startsWith('en'));
    const browserVoices = voices.filter(voice => normalizeText(voice.lang).toLowerCase().startsWith(browserBaseLanguage));

    // Announcements are written in English, so prefer English when available.
    return englishVoices.length ? englishVoices : (browserVoices.length ? browserVoices : voices);
}

function getPreferredVoice() {
    const compatibleVoices = getCompatibleVoices();
    if (!compatibleVoices.length) return null;

    const savedVoice = compatibleVoices.find(voice => voice.voiceURI === preferences.voiceURI);
    if (savedVoice) return savedVoice;

    return compatibleVoices.find(voice => voice.localService && isLikelyFemaleVoice(voice))
        || compatibleVoices.find(voice => isLikelyFemaleVoice(voice))
        || compatibleVoices.find(voice => voice.localService && voice.default)
        || compatibleVoices.find(voice => voice.localService)
        || compatibleVoices.find(voice => voice.default)
        || compatibleVoices[0];
}

function createUtterance(message) {
    const utterance = new window.SpeechSynthesisUtterance(message);
    const voice = getPreferredVoice();

    if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
    } else {
        utterance.lang = normalizeText(navigator.language, 'en-US');
    }

    utterance.rate = Number(preferences.rate) || DEFAULT_PREFERENCES.rate;
    utterance.pitch = voice && isLikelyFemaleVoice(voice)
        ? Number(preferences.pitch) || DEFAULT_PREFERENCES.pitch
        : Math.max(Number(preferences.pitch) || DEFAULT_PREFERENCES.pitch, 1.08);
    utterance.volume = Number(preferences.volume) || DEFAULT_PREFERENCES.volume;

    return { utterance, voice };
}

export function isVoiceNotificationSupported() {
    return typeof window !== 'undefined'
        && 'speechSynthesis' in window
        && 'SpeechSynthesisUtterance' in window;
}

export function getVoiceNotificationPreferences() {
    return { ...preferences };
}

export function getVoiceNotificationState() {
    const preferredVoice = isVoiceNotificationSupported() ? getPreferredVoice() : null;
    return {
        ...voiceState,
        supported: isVoiceNotificationSupported(),
        enabled: preferences.enabled,
        voiceReady: availableVoices.length > 0,
        voiceName: preferredVoice?.name || voiceState.voiceName,
        preferredFemaleVoice: Boolean(preferredVoice && isLikelyFemaleVoice(preferredVoice)),
        hasPendingReminder: Boolean(pendingReminder)
    };
}

export function getAvailableNotificationVoices() {
    return getCompatibleVoices().map(voice => ({
        name: voice.name,
        lang: voice.lang,
        voiceURI: voice.voiceURI,
        localService: voice.localService,
        recommended: isLikelyFemaleVoice(voice)
    }));
}

export function setPreferredNotificationVoice(voiceURI) {
    preferences = { ...preferences, voiceURI: voiceURI || null };
    savePreferences();
    const voice = getPreferredVoice();
    updateVoiceState('ready', 'Preferred voice updated.', { voiceName: voice?.name || null });
    return voice?.name || null;
}

export function setVoiceNotificationsEnabled(enabled) {
    preferences = { ...preferences, enabled: Boolean(enabled) };
    savePreferences();

    if (!preferences.enabled && isVoiceNotificationSupported()) {
        window.speechSynthesis.cancel();
        activeUtterances.clear();
        activationPending = false;
        activationConfirmed = false;
        updateVoiceState('disabled', 'Voice reminders are off.');
    } else if (preferences.enabled) {
        updateVoiceState('idle', pendingReminder
            ? 'A shopping reminder is ready to play.'
            : 'Voice is ready to initialize.');
    }

    window.dispatchEvent(new CustomEvent('voice-notification-preferences-changed', {
        detail: getVoiceNotificationPreferences()
    }));

    return preferences.enabled;
}

export function buildProximityAnnouncement(storeName, buyableItems = []) {
    const safeStoreName = normalizeText(storeName, 'a nearby store');
    const uniqueItemNames = [...new Set(
        buyableItems.map(item => normalizeText(item?.name)).filter(Boolean)
    )];

    if (uniqueItemNames.length === 0) {
        return `You are near ${safeStoreName}. Check Geo Go for your shopping list.`;
    }

    const maxSpokenItems = 5;
    const spokenItems = uniqueItemNames.slice(0, maxSpokenItems);
    const remainingCount = uniqueItemNames.length - spokenItems.length;
    let announcement = `You are near ${safeStoreName}. Remember to buy ${formatSpokenList(spokenItems)}.`;

    if (remainingCount > 0) {
        announcement += ` You also have ${remainingCount} more ${remainingCount === 1 ? 'item' : 'items'} on your list.`;
    }

    return announcement;
}

export function buildShopDiscoveryAnnouncement(storeName, buyableItems = [], {
    distance = null,
    additionalShopCount = 0
} = {}) {
    const safeStoreName = normalizeText(storeName, 'A nearby shop');
    const uniqueItemNames = [...new Set(
        buyableItems.map(item => normalizeText(item?.name)).filter(Boolean)
    )];
    const roundedDistance = Number.isFinite(Number(distance)) ? Math.max(0, Math.round(Number(distance))) : null;
    const spokenItems = uniqueItemNames.slice(0, 4);
    const remainingItems = Math.max(0, uniqueItemNames.length - spokenItems.length);
    const moreShops = Math.max(0, Number(additionalShopCount) || 0);

    let announcement = `Shop found. ${safeStoreName}`;
    announcement += roundedDistance === null
        ? ' is nearby.'
        : ` is ${roundedDistance} meters away.`;

    if (spokenItems.length) {
        announcement += ` You can buy ${formatSpokenList(spokenItems)} there.`;
        if (remainingItems > 0) {
            announcement += ` There ${remainingItems === 1 ? 'is' : 'are'} ${remainingItems} more matching ${remainingItems === 1 ? 'item' : 'items'}.`;
        }
    } else {
        announcement += ' Check your Geo Go shopping list for matching items.';
    }

    if (moreShops > 0) {
        announcement += ` ${moreShops} more matching ${moreShops === 1 ? 'shop is' : 'shops are'} also nearby.`;
    }

    return announcement;
}

export function speakVoiceNotification(message, {
    force = false,
    kind = 'notification',
    rememberOnFailure = false
} = {}) {
    const safeMessage = normalizeText(message);
    if (!safeMessage) return { accepted: false, reason: 'empty' };

    const reminderId = rememberOnFailure ? ++reminderSequence : null;
    if (rememberOnFailure) pendingReminder = { id: reminderId, message: safeMessage, kind, queued: false };
    if (!isVoiceNotificationSupported()) {
        updateVoiceState('unsupported', 'This browser does not support voice synthesis.');
        return { accepted: false, reason: 'unsupported' };
    }
    if (!preferences.enabled && !force) {
        updateVoiceState('disabled', 'Voice reminders are off.');
        return { accepted: false, reason: 'disabled' };
    }

    try {
        const { utterance, voice } = createUtterance(safeMessage);
        const voiceName = voice?.name || 'device default voice';
        let started = false;
        let startWatchdog = null;

        activeUtterances.add(utterance);
        updateVoiceState('queued', 'Voice reminder queued.', { voiceName });

        utterance.onstart = () => {
            started = true;
            clearTimeout(startWatchdog);
            if (kind === 'activation') {
                activationPending = false;
                activationConfirmed = true;
            }
            if (rememberOnFailure && pendingReminder?.id === reminderId) pendingReminder = null;
            updateVoiceState('speaking', 'Speaking now.', { voiceName });
        };

        utterance.onend = () => {
            clearTimeout(startWatchdog);
            activeUtterances.delete(utterance);
            if (kind === 'activation') activationPending = false;
            if (activeUtterances.size === 0) {
                updateVoiceState('ready', 'Voice reminders are ready.', { voiceName });
            }
        };

        utterance.onerror = event => {
            clearTimeout(startWatchdog);
            activeUtterances.delete(utterance);
            if ((event.error === 'canceled' || event.error === 'interrupted') && !preferences.enabled) {
                if (kind === 'activation') activationPending = false;
                updateVoiceState('disabled', 'Voice reminders are off.');
                return;
            }
            if (kind === 'activation') {
                activationPending = false;
                activationConfirmed = false;
            }
            if (rememberOnFailure && pendingReminder?.id === reminderId) {
                pendingReminder.queued = false;
            }
            updateVoiceState('error', `Voice could not start: ${event.error}.`, {
                error: event.error,
                voiceName
            });
        };

        startWatchdog = setTimeout(() => {
            if (started) return;
            activeUtterances.delete(utterance);
            if (kind === 'activation') {
                activationPending = false;
                activationConfirmed = false;
            }
            if (rememberOnFailure && pendingReminder?.id === reminderId) {
                pendingReminder.queued = false;
            }
            if (activeUtterances.size === 0 && typeof window.speechSynthesis.cancel === 'function') {
                window.speechSynthesis.cancel();
            }
            updateVoiceState('error', 'Voice did not start. Tap the screen to retry.', {
                error: 'start-timeout',
                voiceName
            });
        }, 8000);

        if (typeof window.speechSynthesis.resume === 'function') {
            window.speechSynthesis.resume();
        }
        // speak() already queues utterances. Avoid cancel/timer races that lose
        // mobile browser user activation.
        window.speechSynthesis.speak(utterance);
        if (rememberOnFailure && pendingReminder?.id === reminderId) {
            pendingReminder.queued = true;
        }

        return { accepted: true, reason: null, voiceName };
    } catch (error) {
        if (rememberOnFailure) pendingReminder = { message: safeMessage, kind };
        updateVoiceState('error', 'Voice synthesis failed to initialize.', {
            error: error.message
        });
        console.warn('Unable to queue voice notification:', error);
        return { accepted: false, reason: 'error' };
    }
}

export function flushPendingVoiceNotification() {
    if (!pendingReminder) return { accepted: false, reason: 'nothing-pending' };
    if (pendingReminder.queued) return { accepted: false, reason: 'already-queued' };
    const reminder = { ...pendingReminder };
    return speakVoiceNotification(reminder.message, {
        kind: reminder.kind,
        rememberOnFailure: true
    });
}

export function activateVoiceNotifications() {
    if (!isVoiceNotificationSupported()) {
        updateVoiceState('unsupported', 'This browser does not support voice synthesis.');
        return { accepted: false, reason: 'unsupported' };
    }
    if (!preferences.enabled) return { accepted: false, reason: 'disabled' };
    refreshAvailableVoices();

    if (pendingReminder) return flushPendingVoiceNotification();
    if (activationConfirmed) return { accepted: false, reason: 'already-active' };
    if (activationPending) return { accepted: false, reason: 'activation-pending' };

    activationPending = true;
    return speakVoiceNotification('Voice alerts ready.', { kind: 'activation' });
}

export function announceNearbyStore(storeName, buyableItems = []) {
    return speakVoiceNotification(buildProximityAnnouncement(storeName, buyableItems), {
        kind: 'store-reminder',
        rememberOnFailure: true
    });
}

export function announceShopFound(store, additionalShopCount = 0) {
    return speakVoiceNotification(buildShopDiscoveryAnnouncement(
        store?.name,
        store?.buyableItems || [],
        { distance: store?.distance, additionalShopCount }
    ), {
        kind: 'shop-discovery',
        rememberOnFailure: true
    });
}

export function previewVoiceNotification() {
    return speakVoiceNotification(
        'This is your Geo Go shopping voice. Nearby store and shopping reminders are working.',
        { kind: 'preview' }
    );
}

if (isVoiceNotificationSupported()) {
    refreshAvailableVoices();
    if (typeof window.speechSynthesis.addEventListener === 'function') {
        window.speechSynthesis.addEventListener('voiceschanged', refreshAvailableVoices);
    } else {
        window.speechSynthesis.onvoiceschanged = refreshAvailableVoices;
    }
}

if (typeof document !== 'undefined') {
    const retryPendingSpeech = () => {
        if (!pendingReminder || pendingReminder.queued || !preferences.enabled || activeUtterances.size > 0) return;
        flushPendingVoiceNotification();
    };
    document.addEventListener('pointerdown', retryPendingSpeech, { capture: true });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') retryPendingSpeech();
    });
}
