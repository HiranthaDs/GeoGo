import {
    getCartFiltersForView,
    matchesCartFilters,
    normalizeCartPriority,
    saveCartViewIntent
} from '../../core/cartFilters.js';
import { state } from '../../core/stateStore.js';
import { CATEGORIES } from '../../config/constants.js';

const QUICK_ITEMS = [
    { name: 'Eggs', emoji: '🥚', tone: '#fff7df' },
    { name: 'Oat Milk', emoji: '🥛', tone: '#edf8ff' },
    { name: 'Sourdough', emoji: '🥖', tone: '#fff2df' },
    { name: 'Milk Powder', emoji: '🥛', tone: '#f4f0ff' },
    { name: 'Meat Chicken', label: 'Chicken', emoji: '🍗', tone: '#fff0ed' },
    { name: 'Rice', emoji: '🍚', tone: '#f7f4ed' }
];

const HERO_CART_CARDS = [
    {
        view: 'high',
        label: 'High priority',
        image: './assets/hero%20images/highpriority.png',
        width: 1080,
        height: 1313
    },
    {
        view: 'medium',
        label: 'Medium priority',
        image: './assets/hero%20images/midpriority.png',
        width: 638,
        height: 775
    },
    {
        view: 'not_found',
        label: 'Cannot find',
        image: './assets/hero%20images/cannotfind.png',
        width: 883,
        height: 1076
    },
    {
        view: 'all',
        label: 'Open cart',
        image: './assets/hero%20images/gotocart.png',
        width: 1080,
        height: 1313
    }
];

const HERO_POPUP_COPY = Object.freeze({
    high: Object.freeze({
        title: 'High priority items',
        description: 'The most important items on your current shopping list.',
        emptyTitle: 'No high priority items',
        emptyDescription: 'Set an item to High priority and it will appear here.',
        icon: 'local_fire_department'
    }),
    medium: Object.freeze({
        title: 'Medium priority items',
        description: 'Items planned for this shopping trip, including items without a saved priority.',
        emptyTitle: 'No medium priority items',
        emptyDescription: 'Set an item to Medium priority and it will appear here.',
        icon: 'shopping_basket'
    }),
    not_found: Object.freeze({
        title: 'Cannot find items',
        description: 'Items your household could not find and still needs.',
        emptyTitle: 'Nothing marked Cannot find',
        emptyDescription: 'Items marked Cannot find will appear here for everyone in your room.',
        icon: 'search_off'
    })
});

function getHeroPopupItems(view) {
    const filters = getCartFiltersForView(view);
    if (!filters) return [];
    return (Array.isArray(state.groceryItems) ? state.groceryItems : []).filter(item => (
        !item.completed && matchesCartFilters(item, filters)
    ));
}

function renderHeroPopupItems(popup, view) {
    const copy = HERO_POPUP_COPY[view];
    const list = popup?.querySelector('#dashboard-hero-popup-list');
    const emptyState = popup?.querySelector('#dashboard-hero-popup-empty');
    const title = popup?.querySelector('#dashboard-hero-popup-title');
    const description = popup?.querySelector('#dashboard-hero-popup-description');
    const count = popup?.querySelector('#dashboard-hero-popup-count');
    const icon = popup?.querySelector('#dashboard-hero-popup-icon');
    const emptyTitle = popup?.querySelector('#dashboard-hero-popup-empty-title');
    const emptyDescription = popup?.querySelector('#dashboard-hero-popup-empty-description');
    if (!copy || !list || !emptyState) return false;

    const items = getHeroPopupItems(view);
    popup.dataset.dashboardPopupView = view;
    if (title) title.textContent = copy.title;
    if (description) description.textContent = copy.description;
    if (icon) icon.textContent = copy.icon;
    if (count) count.textContent = `${items.length} ${items.length === 1 ? 'item' : 'items'}`;
    if (emptyTitle) emptyTitle.textContent = copy.emptyTitle;
    if (emptyDescription) emptyDescription.textContent = copy.emptyDescription;

    list.replaceChildren();
    items.forEach(item => {
        const category = CATEGORIES.find(entry => entry.id === item.categoryId)
            || { name: 'Shopping item', emoji: '\u{1F6D2}' };
        const priority = normalizeCartPriority(item.priority);
        const notFound = item.availability === 'not_found';
        const row = document.createElement('li');
        const categoryIcon = document.createElement('span');
        const itemCopy = document.createElement('span');
        const itemName = document.createElement('span');
        const itemDetails = document.createElement('span');
        const badges = document.createElement('span');
        const priorityBadge = document.createElement('span');

        row.className = 'dashboard-hero-popup-item';
        row.dataset.dashboardPopupItemId = String(item.id);
        categoryIcon.className = 'dashboard-hero-popup-item-icon';
        itemCopy.className = 'dashboard-hero-popup-item-copy';
        itemName.className = 'dashboard-hero-popup-item-name';
        itemDetails.className = 'dashboard-hero-popup-item-details';
        badges.className = 'dashboard-hero-popup-item-badges';
        priorityBadge.className = `dashboard-hero-popup-priority is-${priority.toLowerCase()}`;

        categoryIcon.textContent = category.emoji;
        itemName.textContent = String(item.name || 'Shopping item');
        itemDetails.textContent = notFound
            ? [category.name, item.notFoundBy ? `Marked by ${item.notFoundBy}` : '', item.notFoundStore ? `at ${item.notFoundStore}` : ''].filter(Boolean).join(' · ')
            : category.name;
        priorityBadge.textContent = `${priority} priority`;

        itemCopy.append(itemName, itemDetails);
        badges.appendChild(priorityBadge);
        if (notFound) {
            const statusBadge = document.createElement('span');
            statusBadge.className = 'dashboard-hero-popup-status';
            statusBadge.textContent = 'Cannot find';
            badges.appendChild(statusBadge);
        }
        row.append(categoryIcon, itemCopy, badges);
        list.appendChild(row);
    });

    list.hidden = items.length === 0;
    emptyState.hidden = items.length > 0;
    list.scrollTop = 0;
    return true;
}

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
        <section class="brand-panel dashboard-hero relative overflow-hidden rounded-[28px] px-5 py-6 sm:px-7 sm:py-8 lg:px-10 lg:py-9">
            <div class="relative z-10 grid grid-cols-1 lg:grid-cols-[minmax(300px,0.78fr)_minmax(0,1.22fr)] items-center gap-x-8 gap-y-5 sm:gap-y-6">
                <div class="min-w-0 lg:col-start-1 lg:row-start-1 lg:self-end">
                    <p class="eyebrow !text-white/75"><span class="w-2 h-2 rounded-full bg-secondary-fixed"></span>Smart shopping companion</p>
                    <h2 id="dashboard-greeting" class="mt-3 text-[32px] sm:text-[40px] leading-[1.08] tracking-[-0.04em] font-extrabold text-white">Good afternoon.</h2>
                    <p class="mt-3 max-w-xl text-[15px] sm:text-[16px] leading-relaxed text-white/75">
                        <span id="dashboard-mode-summary">${modeSummary}</span>
                        <span class="block sm:inline"><strong id="dashboard-items-count" class="text-white">0</strong> <span id="dashboard-items-label">items</span> ready for your next trip.</span>
                    </p>
                </div>

                <div class="dashboard-hero-shelf min-w-0 lg:col-start-2 lg:row-start-1 lg:row-span-2">
                    <div class="mb-3 flex items-center justify-between gap-3">
                        <div class="min-w-0">
                            <p class="text-[11px] font-extrabold uppercase tracking-[0.13em] text-white/65">Shop your list</p>
                            <p class="mt-0.5 text-[13px] font-semibold text-white/90">Tap a card to preview its items</p>
                        </div>
                        <div class="dashboard-hero-carousel-controls hidden sm:flex xl:hidden items-center gap-2" aria-label="Shopping card controls">
                            <button type="button" class="dashboard-hero-carousel-control" data-hero-scroll="previous" aria-label="Show previous shopping card">
                                <span class="material-symbols-outlined text-[18px] rotate-180">chevron_right</span>
                            </button>
                            <button type="button" class="dashboard-hero-carousel-control" data-hero-scroll="next" aria-label="Show next shopping card">
                                <span class="material-symbols-outlined text-[18px]">chevron_right</span>
                            </button>
                        </div>
                    </div>
                    <div id="dashboard-hero-cards" class="dashboard-hero-carousel no-scrollbar" aria-label="Shopping list views">
                        ${HERO_CART_CARDS.map((card, index) => {
                            const opensCart = card.view === 'all';
                            const cardTag = opensCart ? 'a' : 'button';
                            const cardAction = opensCart
                                ? 'href="#cart"'
                                : 'type="button" aria-haspopup="dialog" aria-controls="dashboard-hero-popup"';
                            return `
                            <${cardTag} ${cardAction} class="dashboard-hero-card" data-hero-cart-view="${card.view}" data-hero-label="${card.label}" aria-label="${card.label}: ${opensCart ? 'open all items in cart' : 'preview items'}">
                                <img src="${card.image}" width="${card.width}" height="${card.height}" alt="" aria-hidden="true" decoding="async" ${index === 0 ? 'loading="eager" fetchpriority="high"' : 'loading="lazy"'}>
                                <span class="dashboard-hero-card-shade" aria-hidden="true"></span>
                                <span class="dashboard-hero-card-meta" aria-hidden="true">
                                    <span class="min-w-0">
                                        <span class="dashboard-hero-card-label">${card.label}</span>
                                        <span class="dashboard-hero-card-count" data-dashboard-hero-count="${card.view}">0 items</span>
                                    </span>
                                </span>
                            </${cardTag}>
                        `;
                        }).join('')}
                    </div>
                </div>

                <div class="min-w-0 lg:col-start-1 lg:row-start-2 lg:self-start">
                    <div class="dashboard-hero-primary-row">
                        <a id="dashboard-primary-action" href="#cart" class="btn-primary !bg-white !text-[#3730a3] !shadow-none sm:min-w-[160px]">
                            <span id="dashboard-primary-icon" class="material-symbols-outlined text-[19px]">add</span>
                            <span id="dashboard-primary-label">Add first item</span>
                        </a>
                    </div>
                    <div class="dashboard-hero-statuses mt-4 flex flex-wrap gap-2">
                        <span class="status-pill !border-white/15 !bg-white/10 !text-white/85"><span class="material-symbols-outlined text-[15px]">location_on</span>500 m matching</span>
                        <span class="status-pill !border-white/15 !bg-white/10 !text-white/85"><span class="material-symbols-outlined text-[15px]">record_voice_over</span>Voice reminders</span>
                        <span class="status-pill !border-white/15 !bg-white/10 !text-white/85"><span class="material-symbols-outlined text-[15px]">route</span>One-tap route</span>
                    </div>
                </div>
            </div>
        </section>

        <dialog id="dashboard-hero-popup" class="dashboard-hero-popup" role="dialog" aria-modal="true" aria-hidden="true" aria-labelledby="dashboard-hero-popup-title" aria-describedby="dashboard-hero-popup-description">
            <div class="dashboard-hero-popup-panel">
                <span class="dashboard-hero-popup-handle" aria-hidden="true"></span>
                <header class="dashboard-hero-popup-header">
                    <span id="dashboard-hero-popup-icon" class="dashboard-hero-popup-icon material-symbols-outlined" aria-hidden="true">shopping_basket</span>
                    <div class="min-w-0 flex-1">
                        <span class="eyebrow">Shopping list preview</span>
                        <h2 id="dashboard-hero-popup-title" class="dashboard-hero-popup-title">Shopping items</h2>
                        <p id="dashboard-hero-popup-description" class="dashboard-hero-popup-description">Items from your current shopping list.</p>
                    </div>
                    <button id="dashboard-hero-popup-close" type="button" class="dashboard-hero-popup-close" aria-label="Close item preview">
                        <span class="material-symbols-outlined" aria-hidden="true">close</span>
                    </button>
                </header>
                <div class="dashboard-hero-popup-summary">
                    <span id="dashboard-hero-popup-count" class="status-pill">0 items</span>
                    <span>Current shopping list</span>
                </div>
                <ul id="dashboard-hero-popup-list" class="dashboard-hero-popup-list" aria-live="polite"></ul>
                <div id="dashboard-hero-popup-empty" class="dashboard-hero-popup-empty" hidden>
                    <span class="material-symbols-outlined" aria-hidden="true">shopping_basket</span>
                    <h3 id="dashboard-hero-popup-empty-title">No matching items</h3>
                    <p id="dashboard-hero-popup-empty-description">Matching items will appear here.</p>
                </div>
            </div>
        </dialog>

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
            <div class="dashboard-sharing-actions grid w-[calc(100%-1rem)] max-w-md grid-cols-1 gap-3 mx-auto min-[420px]:grid-cols-2 md:flex md:w-auto md:max-w-none md:shrink-0 md:mx-0">
                <button id="dashboard-sharing-primary" type="button" class="btn-secondary w-full min-w-0 !px-4 !py-3 md:w-auto" aria-label="Set up family sharing"><span id="dashboard-sharing-icon" class="material-symbols-outlined text-[18px]">group</span><span id="dashboard-sharing-label">Set up sharing</span></button>
                <a href="#network" class="btn-quiet w-full min-w-0 !px-4 !py-3 md:w-auto">Sharing settings</a>
            </div>
        </section>
    `;

    container.querySelectorAll('.quick-add-btn').forEach(button => {
        // Shopping mutations stay in main.js; this view only forwards user intent.
        button.addEventListener('click', () => window.handleQuickAdd?.(button.dataset.item));
    });
    const heroPopup = container.querySelector('#dashboard-hero-popup');
    const heroPopupClose = container.querySelector('#dashboard-hero-popup-close');
    const heroPopupList = container.querySelector('#dashboard-hero-popup-list');
    let heroPopupOpener = null;
    const resetHeroPopupScroll = () => {
        if (heroPopupList) heroPopupList.scrollTop = 0;
    };
    const closeHeroPopup = () => {
        if (!heroPopup?.open) return;
        heroPopup.close();
    };
    const openHeroPopup = (view, opener) => {
        if (!heroPopup || !renderHeroPopupItems(heroPopup, view)) return;
        heroPopupOpener = opener;
        heroPopup.setAttribute('aria-hidden', 'false');
        if (!heroPopup.open) {
            if (typeof heroPopup.showModal === 'function') heroPopup.showModal();
            else heroPopup.setAttribute('open', '');
        }
        heroPopupClose?.focus({ preventScroll: true });
        resetHeroPopupScroll();
        // Closed dialogs have no layout; reset once more after their top-layer
        // geometry settles so a previous preview cannot restore its scroll.
        requestAnimationFrame(resetHeroPopupScroll);
    };
    container.querySelectorAll('[data-hero-cart-view]').forEach(card => {
        card.addEventListener('click', event => {
            const view = card.dataset.heroCartView;
            if (view === 'all') {
                saveCartViewIntent(view);
                return;
            }
            event.preventDefault();
            openHeroPopup(view, card);
        });
    });
    heroPopupClose?.addEventListener('click', closeHeroPopup);
    heroPopup?.addEventListener('cancel', event => {
        event.preventDefault();
        closeHeroPopup();
    });
    heroPopup?.addEventListener('click', event => {
        if (event.target === heroPopup) closeHeroPopup();
    });
    heroPopup?.addEventListener('close', () => {
        heroPopup.setAttribute('aria-hidden', 'true');
        resetHeroPopupScroll();
        heroPopupOpener?.focus({ preventScroll: true });
        heroPopupOpener = null;
    });
    const heroCards = container.querySelector('#dashboard-hero-cards');
    container.querySelectorAll('[data-hero-scroll]').forEach(button => {
        button.addEventListener('click', () => {
            const firstCard = heroCards?.querySelector('.dashboard-hero-card');
            if (!heroCards || !firstCard) return;
            const gap = parseFloat(getComputedStyle(heroCards).columnGap) || 12;
            const direction = button.dataset.heroScroll === 'previous' ? -1 : 1;
            const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
            heroCards.scrollBy({ left: direction * (firstCard.getBoundingClientRect().width + gap), behavior });
        });
    });
    container.querySelector('#dashboard-see-more-activity')?.addEventListener('click', () => {
        // Carry scroll intent across the hash-route remount.
        sessionStorage.setItem('geoGo_openLifetimeActivity', 'true');
    });

    return container;
}
