import { getSharingMode, state } from '../../core/stateStore.js';
import {
    activateVoiceNotifications,
    getAvailableNotificationVoices,
    getVoiceNotificationPreferences,
    getVoiceNotificationState,
    isVoiceNotificationSupported,
    previewVoiceNotification,
    setPreferredNotificationVoice,
    setVoiceNotificationsEnabled
} from '../../services/voiceNotificationService.js';
import { showToast } from '../notificationsUI.js';
import { renderCloudInvites } from '../lobbyUI.js';

function isSignedIn() {
    // Anonymous/default identity is not considered a signed-in account.
    return Boolean(
        state.globalUserContext?.uid
        && state.globalUserContext?.name
        && state.globalUserContext.name !== 'Family Member'
    );
}

export function renderNetwork() {
    const container = document.createElement('div');
    container.className = 'app-page fade-in';

    const currentMode = getSharingMode();
    const currentPin = state.localSharingActive ? (state.localPin || '----') : '----';
    const signedInClass = isSignedIn() ? 'hidden' : '';

    container.innerHTML = `
        <header class="page-header">
            <div class="min-w-0">
                <p class="eyebrow"><span class="status-dot"></span>Family workspace</p>
                <h2 class="page-title mt-2">Sharing &amp; Sync</h2>
                <p class="page-subtitle mt-2">Keep one shopping list across your devices, or invite family members to update it with you.</p>
            </div>

            <button id="network-primary-action" type="button" class="btn-primary hidden sm:inline-flex sm:w-auto" aria-label="Set up list sharing">
                <span id="network-primary-icon" class="material-symbols-outlined text-[19px]">cloud_sync</span>
                <span id="network-primary-label">Set up sharing</span>
            </button>
        </header>

        <section class="brand-panel network-hero relative overflow-hidden rounded-[22px] sm:rounded-[26px] p-4 sm:p-7 lg:p-8" aria-labelledby="network-sync-heading">
            <div class="relative z-10 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-4 sm:gap-6 lg:gap-10 items-center">
                <div class="min-w-0">
                    <div class="flex flex-wrap items-center gap-2 mb-3 sm:mb-4">
                        <span id="network-mode-badge" class="status-pill !border-white/15 !bg-white/10 !text-white">${currentMode}</span>
                        <span id="network-mode-role" class="status-pill !border-white/15 !bg-white/10 !text-white/80">Private list</span>
                    </div>
                    <h3 id="network-sync-heading" class="text-[21px] sm:text-[30px] leading-tight font-extrabold tracking-[-0.03em] text-white">Your list is ready on this device</h3>
                    <p id="network-sync-message" class="mt-1.5 max-w-xl text-[12px] sm:text-[15px] leading-relaxed text-white/75">Saved safely on this device.</p>

                    <div class="mt-4 sm:mt-5 flex flex-wrap gap-1.5 sm:gap-2" aria-label="Available sync modes">
                        <span id="network-mode-device" class="inline-flex items-center gap-2 rounded-xl border border-white/25 bg-white/20 px-3 py-2 text-[12px] font-bold text-white">
                            <span class="material-symbols-outlined text-[16px]">person</span>Device
                        </span>
                        <span id="network-mode-local" class="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-[12px] font-bold text-white/55">
                            <span class="material-symbols-outlined text-[16px]">wifi_tethering</span>Local Wi-Fi
                        </span>
                        <span id="network-mode-cloud" class="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-[12px] font-bold text-white/55">
                            <span class="material-symbols-outlined text-[16px]">cloud_sync</span>Family cloud
                        </span>
                    </div>
                </div>

                <div class="rounded-2xl border border-white/15 bg-[#1f1b62]/35 p-3 sm:p-5 backdrop-blur-sm">
                    <div id="network-pin-row" class="hidden items-center justify-between gap-4 border-b border-white/15 pb-4 mb-4">
                        <div>
                            <p class="text-[11px] font-extrabold uppercase tracking-[0.12em] text-white/55">Local network PIN</p>
                            <p id="network-current-pin" class="mt-1 text-[25px] font-extrabold tracking-[0.2em] text-white">${currentPin}</p>
                        </div>
                        <button id="network-copy-pin" type="button" class="min-h-11 rounded-xl bg-white/10 px-3 text-[12px] font-bold text-white hover:bg-white/20 transition" aria-label="Copy local network PIN">Copy PIN</button>
                    </div>

                    <div class="network-action-grid grid grid-cols-2 lg:grid-cols-1 gap-2">
                        <button id="network-upgrade-action" type="button" class="col-span-2 lg:col-span-1 min-h-11 rounded-xl bg-white px-3 text-[12px] sm:text-[13px] font-extrabold text-primary hover:bg-primary-fixed transition flex justify-center items-center gap-1.5"><span class="material-symbols-outlined text-[17px]">cloud_sync</span><span>Use family cloud</span></button>
                        <button id="network-invite-action-top" type="button" onclick="window.showInviteModal()" class="hidden min-h-11 rounded-xl bg-white px-3 text-[12px] sm:text-[13px] font-extrabold text-primary hover:bg-primary-fixed transition justify-center items-center gap-1.5"><span class="material-symbols-outlined text-[17px]">person_add</span><span>Add members</span></button>
                        <button id="network-leave-action" type="button" onclick="window.leaveCloudRoomPrompt()" class="hidden min-h-11 rounded-xl border border-white/15 bg-white/10 px-3 text-[12px] sm:text-[13px] font-bold text-white hover:bg-white/20 transition justify-center items-center gap-1.5"><span class="material-symbols-outlined text-[17px]">help_outline</span><span id="network-leave-label">Leave cloud</span></button>
                        <button id="network-leave-local-action" type="button" onclick="window.leaveLocalRoomPrompt()" class="hidden min-h-11 rounded-xl border border-white/15 bg-white/10 px-3 text-[12px] sm:text-[13px] font-bold text-white hover:bg-white/20 transition justify-center items-center gap-1.5"><span class="material-symbols-outlined text-[17px]">wifi_off</span><span id="network-leave-local-label">Leave nearby</span></button>
                        <button id="network-logout-btn" type="button" class="hidden col-span-2 lg:col-span-1 min-h-11 rounded-xl border border-white/15 bg-white/10 px-3 text-[12px] sm:text-[13px] font-bold text-white hover:bg-white/20 transition justify-center items-center gap-1.5"><span class="material-symbols-outlined text-[17px]">logout</span><span>Log out</span></button>
                        <button id="network-login-btn" type="button" class="${signedInClass} col-span-2 lg:col-span-1 btn-on-brand min-h-11 rounded-xl px-4 text-[13px] font-bold transition flex justify-center items-center gap-2">
                            <svg width="18" height="18" viewBox="0 0 48 48" class="shrink-0"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
                            Sign in with Google
                        </button>
                    </div>
                </div>
            </div>
        </section>

        <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-start">
            <div class="lg:col-span-7 flex flex-col gap-5 min-w-0">
                <section class="ui-panel p-5 sm:p-6" aria-labelledby="network-people-heading">
                    <div class="flex flex-row items-center justify-between gap-3 mb-4 sm:mb-5">
                        <div>
                            <p class="eyebrow">People</p>
                            <h3 id="network-people-heading" class="mt-1 text-[21px] font-extrabold tracking-[-0.02em] text-on-surface">Your network</h3>
                        </div>
                        <button id="network-add-member-inline" type="button" onclick="window.showInviteModal()" class="hidden btn-secondary !min-h-11 !px-3 text-[12px]"><span class="material-symbols-outlined text-[17px]">person_add</span><span class="hidden min-[360px]:inline">Add</span></button>
                    </div>

                    <div id="network-members-list" class="flex flex-col gap-3">
                        <div class="ui-panel-soft p-4 sm:p-5 flex items-center gap-4">
                            <div class="w-12 h-12 rounded-2xl bg-primary-fixed flex items-center justify-center text-primary shrink-0">
                                <span class="material-symbols-outlined text-[22px]">person</span>
                            </div>
                            <div class="min-w-0">
                                <h4 class="text-[15px] font-bold text-on-surface">No active network</h4>
                                <p class="mt-1 text-[13px] leading-relaxed text-slate-text">Start a cloud room, host nearby, or join with a four-digit PIN.</p>
                            </div>
                        </div>
                    </div>

                    <div id="invites-container" class="flex flex-col gap-2 mt-4" aria-live="polite"></div>
                </section>

                <section class="ui-panel p-5 sm:p-6" aria-labelledby="network-local-heading">
                    <div class="flex items-start gap-3 mb-5">
                        <div class="w-10 h-10 rounded-xl bg-secondary-container flex items-center justify-center text-secondary shrink-0">
                            <span class="material-symbols-outlined text-[20px]">wifi_tethering</span>
                        </div>
                        <div>
                            <h3 id="network-local-heading" class="text-[18px] font-extrabold text-on-surface">Nearby Wi-Fi sharing</h3>
                            <p class="mt-1 text-[13px] leading-relaxed text-slate-text">Best when everyone is in the same place. One phone hosts and the others join.</p>
                        </div>
                    </div>

                    <div class="network-local-controls grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <button id="network-host-local" type="button" onclick="window.startLocalAdmin()" class="btn-secondary min-h-[52px] w-full disabled:opacity-50 disabled:cursor-not-allowed">
                            <span class="material-symbols-outlined text-[19px]">wifi_tethering</span><span id="network-host-local-label">Host a local list</span>
                        </button>
                        <div class="network-local-join flex min-w-0 gap-2">
                            <input type="text" id="join-pin" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="one-time-code" aria-label="Four digit local network PIN" placeholder="4-digit PIN" class="min-w-0 flex-1 rounded-xl border border-outline-variant bg-white px-3 py-3 text-center text-[16px] font-extrabold tracking-[0.15em] text-on-surface placeholder:tracking-normal placeholder:font-semibold placeholder:text-outline">
                            <button id="network-join-local" type="button" onclick="window.joinLocalMember()" class="btn-primary shrink-0 !px-4 disabled:opacity-50 disabled:cursor-not-allowed">Join</button>
                        </div>
                    </div>
                    <p id="lobby-status" class="hidden mt-3 rounded-xl bg-error-container px-3 py-2 text-center text-[12px] font-bold text-on-error-container" role="status">Error connecting.</p>
                    <details class="group mt-4 rounded-xl bg-surface-container-low px-3 py-2.5">
                        <summary class="flex min-h-10 cursor-pointer list-none items-center justify-between gap-3 text-[12px] font-bold text-on-surface">
                            <span class="flex items-center gap-2"><span class="material-symbols-outlined text-[17px] text-primary">info</span>How cloud + nearby sharing works</span>
                            <span class="material-symbols-outlined text-[17px] text-outline transition-transform group-open:rotate-90">chevron_right</span>
                        </summary>
                        <div class="space-y-2 pb-1 text-[12px] leading-relaxed text-slate-text">
                            <p><strong class="text-on-surface">Family cloud:</strong> signed-in room members can update the durable cart and invite another Google account.</p>
                            <p><strong class="text-on-surface">Nearby relay:</strong> any room member can create a PIN. Nearby guests send changes through that device into the same cloud cart.</p>
                            <p><strong class="text-on-surface">Stays connected:</strong> both memberships are restored on this device until you use the separate Leave cloud or Leave nearby button.</p>
                        </div>
                    </details>
                </section>
            </div>

            <aside class="lg:col-span-5 flex flex-col gap-5 min-w-0">
                <section class="ui-panel p-5 sm:p-6" aria-labelledby="network-alert-heading">
                    <div class="mb-5">
                        <p class="eyebrow">Attention</p>
                        <h3 id="network-alert-heading" class="mt-1 text-[21px] font-extrabold tracking-[-0.02em] text-on-surface">Voice alerts</h3>
                    </div>

                    <div class="ui-panel-soft p-4 flex items-center justify-between gap-3">
                        <div class="flex items-center gap-3 min-w-0">
                            <div id="voice-notification-icon-wrap" class="w-11 h-11 rounded-2xl bg-primary-fixed flex items-center justify-center text-primary transition-colors shrink-0">
                                <span id="voice-notification-icon" class="material-symbols-outlined text-[21px]">record_voice_over</span>
                            </div>
                            <div class="min-w-0">
                                <span class="block text-[14px] font-extrabold text-on-surface">Nearby shop announcements</span>
                                <span id="voice-notification-status" class="block mt-0.5 truncate text-[12px] text-slate-text">On &middot; Loading voice&hellip;</span>
                            </div>
                        </div>

                        <button id="voice-notification-toggle" type="button" role="switch" aria-checked="true" aria-label="Toggle voice shopping reminders" class="relative inline-flex h-11 w-12 shrink-0 cursor-pointer rounded-full bg-transparent focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50">
                            <span id="voice-notification-toggle-track" class="pointer-events-none absolute inset-x-0 top-2 h-7 rounded-full bg-primary transition-colors"></span>
                            <span id="voice-notification-toggle-knob" class="pointer-events-none relative z-10 mt-3 inline-block h-5 w-5 translate-x-6 rounded-full bg-white shadow-md transition-transform"></span>
                        </button>
                    </div>

                    <p id="voice-notification-description" class="mt-3 text-[13px] leading-relaxed text-slate-text">Geo Go prioritizes an installed female voice and announces a nearby shop with matching list items.</p>

                    <details class="group mt-4 border-t border-outline-variant/70 pt-4">
                        <summary class="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-1 text-[13px] font-bold text-on-surface focus:outline-none">
                            <span class="flex items-center gap-2"><span class="material-symbols-outlined text-[18px] text-primary">settings</span>Voice and language</span>
                            <span class="material-symbols-outlined text-[17px] text-outline transition-transform group-open:rotate-90">chevron_right</span>
                        </summary>
                        <div class="mt-3 flex flex-col gap-3 rounded-2xl bg-surface-container-low p-4">
                            <label for="voice-notification-voice" class="text-[12px] font-bold text-on-surface-variant">Device voice</label>
                            <select id="voice-notification-voice" class="w-full rounded-xl border border-outline-variant bg-white px-3 py-2.5 text-[13px] text-on-surface" aria-label="Select shopping reminder voice"></select>
                            <button id="voice-notification-preview" type="button" class="btn-quiet self-start !min-h-11 !px-3 disabled:cursor-not-allowed disabled:opacity-50">
                                <span class="material-symbols-outlined text-[17px]">play_circle</span>Preview reminder
                            </button>
                        </div>
                    </details>
                </section>

                <section class="ui-panel p-3 sm:p-4" aria-labelledby="network-device-heading">
                    <h3 id="network-device-heading" class="sr-only">Device settings</h3>
                    <button id="network-install-pwa-btn" type="button" onclick="window.triggerPWAInstall()" class="group flex min-h-[58px] w-full items-center justify-between gap-3 rounded-2xl px-3 text-left hover:bg-surface-container-low transition disabled:cursor-default">
                        <span class="flex items-center gap-3 min-w-0">
                            <span class="w-10 h-10 rounded-xl bg-primary-fixed flex items-center justify-center text-primary shrink-0"><span id="network-install-icon" class="material-symbols-outlined text-[19px]">download</span></span>
                            <span class="min-w-0">
                                <span id="network-install-label" class="block text-[14px] font-bold text-on-surface">Install Geo Go</span>
                                <span id="network-install-detail" class="block mt-0.5 text-[12px] text-slate-text">Add the full PWA to your home screen</span>
                            </span>
                        </span>
                        <span class="material-symbols-outlined text-[18px] text-outline group-hover:text-primary">chevron_right</span>
                    </button>

                    <div data-install-divider class="my-1 border-t border-outline-variant/60"></div>

                    <div class="flex min-h-[58px] items-center justify-between gap-3 rounded-2xl px-3">
                        <span class="flex items-center gap-3 min-w-0">
                            <span class="w-10 h-10 rounded-xl bg-secondary-container flex items-center justify-center text-secondary shrink-0"><span class="material-symbols-outlined text-[19px]">location_on</span></span>
                            <span>
                                <span class="block text-[14px] font-bold text-on-surface">Shop detection</span>
                                <span class="block mt-0.5 text-[12px] text-slate-text">Matches stores within 500 m</span>
                            </span>
                        </span>
                        <span class="status-pill !min-h-7 !px-2.5 text-secondary"><span class="status-dot !w-1.5 !h-1.5"></span>Active</span>
                    </div>
                </section>
            </aside>
        </div>
    `;

    const voiceToggle = container.querySelector('#voice-notification-toggle');
    const voiceToggleKnob = container.querySelector('#voice-notification-toggle-knob');
    const voiceToggleTrack = container.querySelector('#voice-notification-toggle-track');
    const voiceStatus = container.querySelector('#voice-notification-status');
    const voiceDescription = container.querySelector('#voice-notification-description');
    const voicePreview = container.querySelector('#voice-notification-preview');
    const voiceSelect = container.querySelector('#voice-notification-voice');
    const voiceIcon = container.querySelector('#voice-notification-icon');
    const voiceIconWrap = container.querySelector('#voice-notification-icon-wrap');
    const joinPin = container.querySelector('#join-pin');
    const primaryAction = container.querySelector('#network-primary-action');
    const copyPinButton = container.querySelector('#network-copy-pin');
    const cloudAction = container.querySelector('#network-upgrade-action');
    const loginButton = container.querySelector('#network-login-btn');
    const logoutButton = container.querySelector('#network-logout-btn');
    const leaveLabel = container.querySelector('#network-leave-label');
    const leaveLocalLabel = container.querySelector('#network-leave-local-label');
    const leaveLocalButton = container.querySelector('#network-leave-local-action');
    const inlineAddButton = container.querySelector('#network-add-member-inline');
    const installButton = container.querySelector('#network-install-pwa-btn');
    const hostLocalButton = container.querySelector('#network-host-local');
    const hostLocalLabel = container.querySelector('#network-host-local-label');
    const joinLocalButton = container.querySelector('#network-join-local');

    joinPin?.addEventListener('input', () => {
        // Normalize paste and mobile-keyboard input before it reaches peer setup.
        joinPin.value = joinPin.value.replace(/\D/g, '').slice(0, 4);
    });

    joinPin?.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
            event.preventDefault();
            window.joinLocalMember?.();
        }
    });

    const copyLocalPin = async () => {
        const pin = container.querySelector('#network-current-pin')?.textContent?.trim();
        if (!pin || pin === '----') {
            showToast('Start a local list to create a PIN.');
            return;
        }

        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(pin);
            } else {
                const fallback = document.createElement('textarea');
                fallback.value = pin;
                fallback.setAttribute('readonly', '');
                fallback.style.position = 'fixed';
                fallback.style.opacity = '0';
                document.body.appendChild(fallback);
                fallback.select();
                document.execCommand('copy');
                fallback.remove();
            }
            showToast(`Network PIN ${pin} copied.`);
        } catch {
            showToast(`Your local network PIN is ${pin}.`);
        }
    };

    const getMode = () => getSharingMode();

    // One primary action adapts to the current authority and sharing transport.
    const updatePrimaryAction = (mode = getMode()) => {
        const icon = container.querySelector('#network-primary-icon');
        const label = container.querySelector('#network-primary-label');
        if (!icon || !label || !primaryAction) return;

        primaryAction.disabled = false;
        primaryAction.classList.remove('opacity-60', 'cursor-default');

        if (mode === 'CLOUD' || mode === 'HYBRID') {
            icon.innerText = 'person_add';
            label.innerText = 'Invite a family member';
            primaryAction.setAttribute('aria-label', 'Invite a family member');
        } else if (mode === 'LOCAL' && state.localRole === 'host') {
            icon.innerText = 'wifi_tethering';
            label.innerText = 'Copy sharing PIN';
            primaryAction.setAttribute('aria-label', 'Copy the local sharing PIN');
        } else if (mode === 'LOCAL') {
            icon.innerText = 'shopping_cart';
            label.innerText = 'Open shared list';
            primaryAction.setAttribute('aria-label', 'Open the shared shopping list');
        } else if (isSignedIn()) {
            icon.innerText = 'cloud_sync';
            label.innerText = 'Start cloud sharing';
            primaryAction.setAttribute('aria-label', 'Start cloud sharing');
        } else {
            icon.innerText = 'person';
            label.innerText = 'Sign in to share';
            primaryAction.setAttribute('aria-label', 'Sign in to set up sharing');
        }
    };

    const refreshSignedInActions = () => {
        const mode = getMode();
        const signedIn = isSignedIn();
        updatePrimaryAction(mode);
        loginButton?.classList.toggle('hidden', signedIn);
        logoutButton?.classList.toggle('hidden', !signedIn);
        logoutButton?.classList.toggle('flex', signedIn);
        cloudAction?.classList.toggle('hidden', !signedIn || mode === 'CLOUD' || mode === 'HYBRID');
        if (cloudAction) {
            cloudAction.innerText = 'Use family cloud';
        }
        
        const inviteTop = document.getElementById('network-invite-action-top');
        const leaveTop = document.getElementById('network-leave-action');
        const inCloud = mode === 'CLOUD' || mode === 'HYBRID';
        const inLocal = mode === 'LOCAL' || mode === 'HYBRID';
        if (inviteTop) {
            inviteTop.classList.toggle('hidden', !inCloud);
            inviteTop.classList.toggle('flex', inCloud);
        }
        inlineAddButton?.classList.toggle('hidden', !inCloud);
        if (leaveTop) {
            leaveTop.classList.toggle('hidden', !inCloud);
            leaveTop.classList.toggle('flex', inCloud);
            if (leaveLabel) leaveLabel.innerText = state.isAdmin ? 'Close cloud' : 'Leave cloud';
        }
        if (leaveLocalButton) {
            leaveLocalButton.classList.toggle('hidden', !inLocal);
            leaveLocalButton.classList.toggle('flex', inLocal);
            if (leaveLocalLabel) leaveLocalLabel.innerText = state.localRole === 'host' ? 'Stop nearby' : 'Leave nearby';
        }
    };

    primaryAction?.addEventListener('click', async () => {
        const mode = getMode();
        if (mode === 'CLOUD' || mode === 'HYBRID') {
            window.showInviteModal?.();
        } else if (mode === 'LOCAL' && state.localRole === 'host') {
            await copyLocalPin();
        } else if (mode === 'CLOUD' || mode === 'LOCAL') {
            window.location.hash = '#cart';
        } else if (isSignedIn()) {
            await window.upgradeToCloudAndInvite?.();
        } else {
            await window.loginWithGoogle?.();
            refreshSignedInActions();
        }
    });

    copyPinButton?.addEventListener('click', copyLocalPin);

    cloudAction?.addEventListener('click', async () => {
        if (isSignedIn()) {
            await window.upgradeToCloudAndInvite?.();
        } else {
            await window.loginWithGoogle?.();
            refreshSignedInActions();
        }
    });

    loginButton?.addEventListener('click', async () => {
        await window.loginWithGoogle?.();
        refreshSignedInActions();
    });

    logoutButton?.addEventListener('click', async () => {
        await window.logoutGoogle?.();
        refreshSignedInActions();
    });

    const refreshInstallAction = () => {
        const installState = window.getPWAInstallState?.() || {
            platform: 'other',
            deviceName: null,
            installed: window.matchMedia?.('(display-mode: standalone)').matches
                || window.navigator.standalone === true,
            installing: false,
            ready: false
        };
        const label = container.querySelector('#network-install-label');
        const detail = container.querySelector('#network-install-detail');
        const icon = container.querySelector('#network-install-icon');
        let labelText = 'Install Geo Go';
        let detailText = 'Add the full PWA to your home screen';

        if (installState.installed) {
            labelText = 'Geo Go is installed';
            detailText = 'Open it from your home screen';
        } else if (installState.installing) {
            labelText = 'Opening phone installer…';
            detailText = 'Complete the confirmation shown by Android';
        } else if (installState.platform === 'ios') {
            detailText = `See the ${installState.deviceName || 'iPhone'} step-by-step Home Screen guide`;
        } else if (installState.platform === 'android') {
            detailText = installState.ready
                ? 'Tap to open the Android app installer'
                : 'Tap to install on this Android phone';
        }

        if (installButton) {
            installButton.disabled = installState.installed || installState.installing;
            installButton.setAttribute('aria-busy', String(installState.installing));
            installButton.setAttribute('aria-label', `${labelText}. ${detailText}`);
        }
        if (label) label.innerText = labelText;
        if (detail) detail.innerText = detailText;
        if (icon) icon.innerText = installState.installed ? 'check_circle' : 'download';
    };
    if (window._geoGoInstallAvailabilityListener) {
        // Route remounts replace callbacks that close over the previous container.
        window.removeEventListener('pwa-install-available', window._geoGoInstallAvailabilityListener);
        window.removeEventListener('appinstalled', window._geoGoInstallAvailabilityListener);
        window.removeEventListener('pwa-install-state-changed', window._geoGoInstallAvailabilityListener);
    }
    window._geoGoInstallAvailabilityListener = refreshInstallAction;
    window.addEventListener('pwa-install-available', refreshInstallAction);
    window.addEventListener('appinstalled', refreshInstallAction);
    window.addEventListener('pwa-install-state-changed', refreshInstallAction);
    refreshInstallAction();

    if (window._geoGoNetworkAuthObserver) {
        window._geoGoNetworkAuthObserver.disconnect();
    }
    // Auth UI owns the login button; observe its visibility to refresh sibling actions.
    window._geoGoNetworkAuthObserver = new MutationObserver(refreshSignedInActions);
    if (loginButton) {
        window._geoGoNetworkAuthObserver.observe(loginButton, { attributes: true, attributeFilter: ['class'] });
    }

    const refreshVoiceControls = () => {
        const isSupported = isVoiceNotificationSupported();
        const { enabled } = getVoiceNotificationPreferences();
        const currentState = getVoiceNotificationState();
        const isActive = isSupported && enabled;

        voiceToggle.disabled = !isSupported;
        voiceToggle.setAttribute('aria-checked', String(isActive));
        voiceToggleTrack.classList.toggle('bg-primary', isActive);
        voiceToggleTrack.classList.toggle('bg-outline-variant', !isActive);
        voiceToggleKnob.classList.toggle('translate-x-6', isActive);
        voiceToggleKnob.classList.toggle('translate-x-1', !isActive);
        voicePreview.disabled = !isActive;
        voiceSelect.disabled = !isActive;
        voiceIcon.innerText = isActive ? 'record_voice_over' : 'voice_over_off';
        voiceIconWrap.classList.toggle('bg-primary-fixed', isActive);
        voiceIconWrap.classList.toggle('text-primary', isActive);
        voiceIconWrap.classList.toggle('bg-surface-container-high', !isActive);
        voiceIconWrap.classList.toggle('text-slate-text', !isActive);

        if (!isSupported) {
            voiceStatus.innerText = 'Not supported on this browser';
            voiceDescription.innerText = 'Visual, vibration, and system alerts remain available when speech playback is not supported.';
        } else {
            const voiceName = currentState.voiceName || 'Device default';
            voiceStatus.innerText = enabled
                ? `On · ${voiceName}${currentState.preferredFemaleVoice ? ' · Female voice' : ''}`
                : 'Off';
            voiceDescription.innerText = enabled
                ? 'When a matching shop is found, Geo Go announces its name and useful items from your list.'
                : 'Voice is muted. Visual, vibration, and system alerts will still work.';
        }

        const voices = getAvailableNotificationVoices();
        const selectedURI = getVoiceNotificationPreferences().voiceURI;
        const optionsSignature = voices.map(voice => voice.voiceURI).join('|');
        // Browser voices arrive asynchronously; rebuild only when that inventory changes.
        if (voiceSelect.dataset.signature !== optionsSignature) {
            voiceSelect.replaceChildren();
            voices.forEach(voice => {
                const option = document.createElement('option');
                option.value = voice.voiceURI;
                option.textContent = `${voice.name} (${voice.lang})${voice.recommended ? ' · Recommended female voice' : ''}`;
                option.selected = voice.voiceURI === selectedURI
                    || (!selectedURI && voice.name === currentState.voiceName);
                voiceSelect.appendChild(option);
            });
            if (!voices.length) {
                const option = document.createElement('option');
                option.textContent = 'Loading device voices…';
                voiceSelect.appendChild(option);
            }
            voiceSelect.dataset.signature = optionsSignature;
        }
    };

    voiceToggle.addEventListener('click', () => {
        if (!isVoiceNotificationSupported()) return;

        const { enabled } = getVoiceNotificationPreferences();
        const nextEnabled = setVoiceNotificationsEnabled(!enabled);
        if (nextEnabled) activateVoiceNotifications();
        refreshVoiceControls();
        showToast(nextEnabled ? 'Voice shopping reminders turned on.' : 'Voice shopping reminders turned off.');
    });

    voicePreview.addEventListener('click', () => {
        const result = previewVoiceNotification();
        if (!result.accepted) {
            showToast(result.reason === 'disabled'
                ? 'Turn on voice shopping reminders first.'
                : 'Voice playback is not available on this browser.');
        }
    });

    voiceSelect.addEventListener('change', () => {
        const voiceName = setPreferredNotificationVoice(voiceSelect.value);
        showToast(voiceName ? `Voice changed to ${voiceName}.` : 'Using the device default voice.');
        previewVoiceNotification();
        refreshVoiceControls();
    });

    if (window._geoGoNetworkVoiceListener) {
        // Keep a single live listener across Network route remounts.
        window.removeEventListener('voice-notification-status-changed', window._geoGoNetworkVoiceListener);
    }
    window._geoGoNetworkVoiceListener = refreshVoiceControls;
    window.addEventListener('voice-notification-status-changed', refreshVoiceControls);

    refreshVoiceControls();

    const setActiveModeChip = (mode) => {
        ['device', 'local', 'cloud'].forEach(modeName => {
            const chip = container.querySelector(`#network-mode-${modeName}`);
            const active = mode === 'HYBRID'
                ? modeName === 'local' || modeName === 'cloud'
                : modeName.toUpperCase() === mode;
            chip?.classList.toggle('border-white/25', active);
            chip?.classList.toggle('bg-white/20', active);
            chip?.classList.toggle('text-white', active);
            chip?.classList.toggle('border-white/10', !active);
            chip?.classList.toggle('bg-white/5', !active);
            chip?.classList.toggle('text-white/55', !active);
        });
    };

    // Services publish through one bridge; each route mount replaces its DOM-owning closure.
    window.updateNetworkUI = (mode, pin, message) => {
        const modeBadge = container.querySelector('#network-mode-badge');
        const roleBadge = container.querySelector('#network-mode-role');
        const heading = container.querySelector('#network-sync-heading');
        const pinDisplay = container.querySelector('#network-current-pin');
        const pinRow = container.querySelector('#network-pin-row');
        const syncMessage = container.querySelector('#network-sync-message');
        const upgradeAction = container.querySelector('#network-upgrade-action');
        const inviteAction = container.querySelector('#network-invite-action');

        const modeLabel = mode === 'HYBRID' ? 'HYBRID' : (mode === 'CLOUD' ? 'CLOUD' : (mode === 'LOCAL' ? 'LOCAL' : 'DEVICE'));
        const inCloud = modeLabel === 'CLOUD' || modeLabel === 'HYBRID';
        const inLocal = modeLabel === 'LOCAL' || modeLabel === 'HYBRID';
        const friendlyMessage = modeLabel === 'HYBRID'
            ? 'One durable cloud cart is also available to nearby devices through this relay.'
            : (modeLabel === 'CLOUD'
            ? 'Changes are synchronized securely across your family devices.'
            : (modeLabel === 'LOCAL'
                ? 'Nearby devices can update this list while connected.'
                : 'Your list is private and saved on this device.'));
        const headingText = modeLabel === 'HYBRID'
            ? 'Cloud + nearby sharing is active'
            : (modeLabel === 'CLOUD'
            ? 'Family cloud sharing is active'
            : (modeLabel === 'LOCAL' ? 'Nearby sharing is active' : 'Your list is ready on this device'));
        const localRoleText = state.localRole === 'host' ? 'local host' : 'local member';
        const roleText = modeLabel === 'HYBRID'
            ? `${state.isAdmin ? 'Cloud host' : 'Cloud member'} + ${localRoleText}`
            : (modeLabel === 'CLOUD'
            ? (state.isAdmin ? 'Cloud host' : 'Cloud member')
            : (modeLabel === 'LOCAL' ? (state.localRole === 'host' ? 'Local host' : 'Local member') : 'Private list'));

        if (modeBadge) modeBadge.innerText = modeLabel;
        if (roleBadge) roleBadge.innerText = roleText;
        if (heading) heading.innerText = headingText;
        if (pinDisplay) pinDisplay.innerText = pin || '----';
        if (pinRow) {
            pinRow.classList.toggle('hidden', !inLocal);
            pinRow.classList.toggle('flex', inLocal);
        }
        if (copyPinButton) copyPinButton.classList.toggle('hidden', !inLocal || state.localRole !== 'host');
        const canStartLocal = !state.localSharingActive;
        if (hostLocalButton) hostLocalButton.disabled = !canStartLocal;
        if (joinLocalButton) joinLocalButton.disabled = !canStartLocal;
        if (joinPin) joinPin.disabled = !canStartLocal;
        if (hostLocalLabel) hostLocalLabel.innerText = inCloud ? 'Host a nearby relay' : 'Host a local list';
        if (syncMessage) syncMessage.innerText = message || friendlyMessage;
        if (upgradeAction) {
            upgradeAction.classList.toggle('hidden', inCloud || !isSignedIn());
            upgradeAction.innerText = modeLabel === 'LOCAL'
                ? 'Add family cloud'
                : 'Use family cloud';
        }
        loginButton?.classList.toggle('hidden', isSignedIn());
        logoutButton?.classList.toggle('hidden', !isSignedIn());
        logoutButton?.classList.toggle('flex', isSignedIn());
        
        const inviteTop = document.getElementById('network-invite-action-top');
        const leaveTop = document.getElementById('network-leave-action');
        if (inviteTop) {
            inviteTop.classList.toggle('hidden', !inCloud);
            inviteTop.classList.toggle('flex', inCloud);
        }
        inlineAddButton?.classList.toggle('hidden', !inCloud);
        if (leaveTop) {
            leaveTop.classList.toggle('hidden', !inCloud);
            leaveTop.classList.toggle('flex', inCloud);
            if (leaveLabel) leaveLabel.innerText = state.isAdmin ? 'Close cloud' : 'Leave cloud';
        }
        if (leaveLocalButton) {
            leaveLocalButton.classList.toggle('hidden', !inLocal);
            leaveLocalButton.classList.toggle('flex', inLocal);
            if (leaveLocalLabel) leaveLocalLabel.innerText = state.localRole === 'host' ? 'Stop nearby' : 'Leave nearby';
        }
        
        if (inviteAction) {
            const canInvite = inCloud;
            inviteAction.classList.toggle('hidden', !canInvite);
        }

        setActiveModeChip(modeLabel);
        updatePrimaryAction(modeLabel);

        const dashSync = document.getElementById('dashboard-sync-status');
        if (dashSync) dashSync.innerText = modeLabel === 'HYBRID'
            ? 'Cloud + Nearby Active'
            : (modeLabel === 'CLOUD' ? 'Cloud Sync Active' : (modeLabel === 'LOCAL' ? 'Local Sync Active' : 'Offline'));
    };

    window.updateNetworkUI(currentMode, currentPin);

    setTimeout(() => {
        // Invite updates can precede this route, so replay the last pending snapshot.
        if (window._pendingCloudInvites) {
            renderCloudInvites(window._pendingCloudInvites);
        }
    }, 50);

    return container;
}
