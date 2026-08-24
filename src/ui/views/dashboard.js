import { state } from '../../core/stateStore.js';

const QUICK_ITEMS = [
    { name: 'Eggs', emoji: '🥚', tone: '#fff7df' },
    { name: 'Oat Milk', emoji: '🥛', tone: '#edf8ff' },
    { name: 'Sourdough', emoji: '🥖', tone: '#fff2df' },
    { name: 'Milk Powder', emoji: '🥛', tone: '#f4f0ff' },
    { name: 'Meat Chicken', label: 'Chicken', emoji: '🍗', tone: '#fff0ed' },
    { name: 'Rice', emoji: '🍚', tone: '#f7f4ed' }
];

export function renderDashboard() {
    const container = document.createElement('div');
    container.className = 'app-page fade-in';
    // Seed the first frame from state; the router's dynamic refresh fills live details.
    const modeSummary = state.syncMode === 'CLOUD'
        ? 'Cloud collaboration is active.'
        : (state.syncMode === 'LOCAL' ? 'Home sharing is active.' : 'Your list is safely stored on this device.');
    const networkMessage = state.syncMode === 'CLOUD'
        ? 'Your family list is syncing through the cloud.'
        : (state.syncMode === 'LOCAL' ? 'Your family list is syncing over local Wi-Fi.' : 'Turn on sharing whenever your family is ready.');
    const syncStatus = state.syncMode === 'CLOUD'
        ? 'Cloud connected'
        : (state.syncMode === 'LOCAL' ? 'Home network connected' : 'Private on this device');

    container.innerHTML = `
        <section class="brand-panel relative overflow-hidden rounded-[28px] px-5 py-6 sm:px-7 sm:py-8 lg:px-10 lg:py-9">
            <div class="relative z-10 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_300px] items-center gap-7">
                <div class="min-w-0">
                    <p class="eyebrow !text-white/75"><span class="w-2 h-2 rounded-full bg-secondary-fixed"></span>Smart shopping companion</p>
                    <h2 id="dashboard-greeting" class="mt-3 text-[32px] sm:text-[40px] leading-[1.08] tracking-[-0.04em] font-extrabold text-white">Good afternoon.</h2>
                    <p class="mt-3 max-w-xl text-[15px] sm:text-[16px] leading-relaxed text-white/75">
                        <span id="dashboard-mode-summary">${modeSummary}</span>
                        <span class="block sm:inline"><strong id="dashboard-items-count" class="text-white">0</strong> <span id="dashboard-items-label">items</span> ready for your next trip.</span>
                    </p>
                    <div class="mt-6 flex flex-col sm:flex-row gap-3">
                        <a id="dashboard-primary-action" href="#cart" class="btn-primary !bg-white !text-[#3730a3] !shadow-none sm:min-w-[160px]">
                            <span id="dashboard-primary-icon" class="material-symbols-outlined text-[19px]">add</span>
                            <span id="dashboard-primary-label">Add first item</span>
                        </a>
                        <a href="#map" class="btn-secondary btn-on-brand">
                            <span class="material-symbols-outlined text-[19px]">radar</span>
                            Open radar
                        </a>
                    </div>
                    <div class="mt-6 flex flex-wrap gap-2">
                        <span class="status-pill !border-white/15 !bg-white/10 !text-white/85"><span class="material-symbols-outlined text-[15px]">location_on</span>500 m matching</span>
                        <span class="status-pill !border-white/15 !bg-white/10 !text-white/85"><span class="material-symbols-outlined text-[15px]">record_voice_over</span>Voice reminders</span>
                        <span class="status-pill !border-white/15 !bg-white/10 !text-white/85"><span class="material-symbols-outlined text-[15px]">route</span>One-tap route</span>
                    </div>
                </div>

                <div class="dashboard-radar-visual hidden lg:flex" aria-hidden="true">
                    <div class="dashboard-radar-ring ring-one"></div>
                    <div class="dashboard-radar-ring ring-two"></div>
                    <div class="dashboard-radar-ring ring-three"></div>
                    <div class="dashboard-radar-core"><span class="material-symbols-outlined text-[30px]">shopping_basket</span></div>
                    <div class="dashboard-radar-store store-one"><span class="material-symbols-outlined">storefront</span></div>
                    <div class="dashboard-radar-store store-two"><span class="material-symbols-outlined">storefront</span></div>
                    <div class="dashboard-radar-caption"><span class="status-dot"></span><span>Radar ready</span></div>
                </div>
            </div>
        </section>

        <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6">
            <section class="ui-panel p-5 sm:p-6 lg:col-span-8">
                <div class="flex items-center justify-between gap-3 mb-5">
                    <div>
                        <p class="eyebrow">Everyday essentials</p>
                        <h3 class="mt-1 text-[21px] font-extrabold tracking-[-0.02em] text-on-surface">Quick add</h3>
                    </div>
                    <a href="#cart" class="btn-quiet !min-h-11 !px-3">Open cart <span class="material-symbols-outlined text-[16px]">chevron_right</span></a>
                </div>
                <div class="grid grid-cols-3 sm:grid-cols-6 gap-2.5 sm:gap-3">
                    ${QUICK_ITEMS.map(item => `
                        <button type="button" class="quick-add-btn group min-w-0 min-h-[96px] rounded-2xl bg-surface-container-low p-2.5 flex flex-col items-center justify-center gap-2 hover:-translate-y-0.5 hover:bg-primary-fixed/60 hover:shadow-sm transition" data-item="${item.name}" aria-label="Add ${item.name}">
                            <span class="w-10 h-10 rounded-xl flex items-center justify-center text-[23px] group-hover:scale-105 transition-transform" style="background:${item.tone}" aria-hidden="true">${item.emoji}</span>
                            <span class="w-full truncate text-[12px] sm:text-[13px] font-bold text-on-surface">${item.label || item.name}</span>
                        </button>
                    `).join('')}
                </div>
            </section>

            <section class="ui-panel p-5 sm:p-6 lg:col-span-4 flex flex-col min-w-0">
                <div class="flex items-center justify-between gap-3 mb-4">
                    <div>
                        <p class="eyebrow">Next trip</p>
                        <h3 class="mt-1 text-[21px] font-extrabold tracking-[-0.02em] text-on-surface">Your list</h3>
                    </div>
                    <span id="dashboard-preview-count" class="status-pill">0 items</span>
                </div>
                <ul id="dashboard-list-preview" class="flex flex-col gap-2 flex-1" aria-live="polite">
                    <li class="ui-panel-soft px-4 py-5 text-center text-[13px] text-slate-text">Add an item and Geo Go will match it to nearby shops.</li>
                </ul>
                <a href="#cart" class="btn-secondary w-full mt-4">Manage shopping list</a>
            </section>
        </div>

        <section class="ui-panel p-5 sm:p-6" aria-labelledby="dashboard-room-activity-heading">
            <div class="flex items-center justify-between gap-3 mb-4">
                <div class="min-w-0">
                    <p class="eyebrow">Live household</p>
                    <h3 id="dashboard-room-activity-heading" class="mt-1 text-[21px] font-extrabold tracking-[-0.02em] text-on-surface">Room activity</h3>
                    <p class="mt-0.5 text-[12px] text-slate-text">See who is shopping and the latest shared cart actions.</p>
                </div>
                <a href="#analytics" class="btn-quiet !min-h-11 !px-3 shrink-0">Full history <span class="material-symbols-outlined text-[16px]">chevron_right</span></a>
            </div>
            <div class="grid grid-cols-1 lg:grid-cols-[minmax(0,.8fr)_minmax(0,1.2fr)] gap-4">
                <div class="ui-panel-soft p-4 min-w-0">
                    <div class="flex items-center justify-between gap-2 mb-3">
                        <p class="text-[12px] font-extrabold text-on-surface">Shopping now</p>
                        <span id="dashboard-shopping-count" class="status-pill !min-h-7 !px-2 text-[10px]">0 active</span>
                    </div>
                    <ul id="dashboard-shopping-members" class="flex gap-2 overflow-x-auto no-scrollbar" aria-label="Room members shopping now" aria-live="polite"></ul>
                    <p id="dashboard-shopping-empty" class="text-[12px] leading-relaxed text-slate-text">No one is shopping right now. Starting the live radar updates this automatically.</p>
                </div>
                <div class="ui-panel-soft p-4 min-w-0">
                    <div class="flex items-center justify-between gap-2 mb-2">
                        <p class="text-[12px] font-extrabold text-on-surface">Latest actions</p>
                        <span class="text-[10px] font-bold text-slate-text">Saved until cleared</span>
                    </div>
                    <ol id="dashboard-room-activity-list" class="divide-y divide-outline-variant/30"></ol>
                    <p id="dashboard-room-activity-empty" class="text-[12px] leading-relaxed text-slate-text py-2">Room actions will appear here with the member and time.</p>
                    <a id="dashboard-see-more-activity" href="#analytics" class="hidden mt-3 min-h-11 items-center justify-center gap-1.5 rounded-xl bg-white text-primary text-[12px] font-extrabold border border-outline-variant/40 hover:bg-primary-fixed transition-colors">
                        See more activity
                        <span class="material-symbols-outlined text-[16px]">chevron_right</span>
                    </a>
                </div>
            </div>
        </section>

        <section class="ui-panel p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-5">
            <div class="flex items-center gap-4 min-w-0">
                <div class="flex -space-x-2 shrink-0" id="dashboard-network-avatars">
                    <div class="w-10 h-10 rounded-xl border-2 border-white bg-primary-fixed flex items-center justify-center text-primary"><span class="material-symbols-outlined">person</span></div>
                </div>
                <div class="min-w-0">
                    <p class="eyebrow">Family sharing</p>
                    <h3 id="dashboard-network-message" class="mt-1 text-[16px] font-bold text-on-surface">${networkMessage}</h3>
                    <p id="dashboard-sync-status" class="mt-0.5 text-[13px] text-slate-text">${syncStatus}</p>
                </div>
            </div>
            <div class="flex gap-2 w-full md:w-auto">
                <button id="dashboard-sharing-primary" type="button" class="btn-secondary flex-1 md:flex-none" aria-label="Set up family sharing"><span id="dashboard-sharing-icon" class="material-symbols-outlined text-[18px]">group</span><span id="dashboard-sharing-label">Set up sharing</span></button>
                <a href="#network" class="btn-quiet flex-1 md:flex-none">Sharing settings</a>
            </div>
        </section>
    `;

    container.querySelectorAll('.quick-add-btn').forEach(button => {
        // Shopping mutations stay in main.js; this view only forwards user intent.
        button.addEventListener('click', () => window.handleQuickAdd?.(button.dataset.item));
    });
    container.querySelector('#dashboard-see-more-activity')?.addEventListener('click', () => {
        // Carry scroll intent across the hash-route remount.
        sessionStorage.setItem('geoGo_openLifetimeActivity', 'true');
    });

    return container;
}
