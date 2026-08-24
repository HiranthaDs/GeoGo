import { consumeCartViewIntent } from '../../core/cartFilters.js';

export function renderCart() {
    const container = document.createElement('div');
    container.className = 'app-page fade-in max-w-5xl mx-auto';
    const viewIntent = consumeCartViewIntent();

    container.innerHTML = `
        <header class="page-header">
            <div>
                <p class="eyebrow"><span class="material-symbols-outlined text-[15px]">shopping_basket</span>Shopping list</p>
                <h2 class="page-title mt-2">Your cart</h2>
            </div>
            <span id="cart-item-count" class="status-pill self-start"><span class="status-dot"></span>0 items</span>
        </header>

        <section class="ui-panel p-4 sm:p-5 relative z-30" aria-labelledby="add-item-heading">
            <div class="flex items-center justify-between gap-3 mb-4">
                <div>
                    <h3 id="add-item-heading" class="text-[18px] font-extrabold tracking-[-0.02em] text-on-surface">Add an item</h3>
                    <p class="text-[12px] text-slate-text mt-0.5">Press Enter or use the Add item button.</p>
                </div>
                <span class="hidden sm:inline-flex status-pill"><span class="material-symbols-outlined text-[15px]">tips_and_updates</span>Duplicates are prevented</span>
            </div>

            <div class="flex flex-col gap-3">
                <div class="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(220px,0.55fr)] gap-3 items-end">
                    <label class="min-w-0">
                        <span class="block mb-1.5 text-[12px] font-bold text-on-surface-variant">Item name</span>
                        <input type="text" id="item-input" placeholder="e.g. milk, rice, bread" autocomplete="off" enterkeyhint="done" class="w-full h-12 bg-white text-on-surface placeholder-outline rounded-xl px-4 text-[15px] focus:outline-none border border-outline-variant transition-colors">
                    </label>

                    <label class="relative min-w-0">
                        <span class="block mb-1.5 text-[12px] font-bold text-on-surface-variant">Category (Optional)</span>
                        <input type="text" id="category-search" role="combobox" aria-controls="category-dropdown" aria-expanded="false" aria-autocomplete="list" placeholder="Auto-detects if empty" class="w-full h-12 bg-white text-primary placeholder-outline rounded-xl px-4 text-[14px] focus:outline-none border border-outline-variant transition-colors font-bold" autocomplete="off">
                        <div id="category-dropdown" role="listbox" aria-label="Grocery categories" class="absolute left-0 right-0 top-[calc(100%+8px)] bg-white rounded-2xl max-h-64 overflow-y-auto hidden z-50 p-2 shadow-2xl border border-outline-variant custom-scrollbar"></div>
                    </label>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3 items-end">
                    <label class="min-w-0">
                        <span class="block mb-1.5 text-[12px] font-bold text-on-surface-variant">Priority</span>
                        <select id="item-priority-select" class="w-full h-12 bg-white text-on-surface rounded-xl px-4 text-[14px] focus:outline-none border border-outline-variant transition-colors font-bold">
                            <option value="Medium">Medium</option>
                            <option value="High">High 🔥</option>
                            <option value="Low">Low</option>
                        </select>
                    </label>
                    <button id="add-item-btn" type="button" onclick="handleAddItem()" class="btn-primary h-12 sm:px-5">
                        <span class="material-symbols-outlined text-[19px]">add</span>
                        <span>Add item</span>
                    </button>
                </div>
            </div>
        </section>

        <section id="cart-not-found-summary" class="hidden items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3" aria-live="polite">
            <div class="flex items-center gap-3 min-w-0">
                <span class="w-10 h-10 rounded-xl bg-amber-200 text-amber-900 flex items-center justify-center shrink-0"><span class="material-symbols-outlined text-[20px]">search_off</span></span>
                <div class="min-w-0">
                    <p class="text-[13px] font-extrabold text-amber-950"><span id="cart-not-found-count">0</span> cannot find</p>
                    <p class="text-[11px] leading-snug text-amber-800">Shared with every room member, including who marked each item.</p>
                </div>
            </div>
            <button type="button" data-show-not-found class="min-h-11 px-3 rounded-xl bg-amber-200 text-amber-950 text-[12px] font-extrabold shrink-0">Show</button>
        </section>

        <section class="ui-panel p-4 sm:p-5 relative z-20 min-w-0" aria-labelledby="cart-list-heading">
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                <div>
                    <h3 id="cart-list-heading" class="text-[19px] font-extrabold tracking-[-0.02em] text-on-surface">Items to buy</h3>
                    <p id="cart-list-subtitle" class="text-[12px] text-slate-text mt-0.5">Check an item when it is in your basket.</p>
                </div>
                <div class="grid grid-cols-2 gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:w-[560px]">
                    <label class="relative min-w-0 col-span-2 sm:col-span-1">
                        <span class="sr-only">Filter cart items</span>
                        <span class="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-[17px] text-slate-text">search</span>
                        <input id="cart-filter-input" type="search" autocomplete="off" placeholder="Find an item" class="w-full h-11 rounded-xl border border-outline-variant bg-surface-container-low pl-10 pr-3 text-[13px] focus:outline-none">
                    </label>
                    <label>
                        <span class="sr-only">Filter by item status</span>
                        <select id="cart-status-filter" aria-label="Filter by item status" class="h-11 rounded-xl border border-outline-variant bg-surface-container-low pl-3 pr-8 text-[12px] font-bold text-on-surface focus:outline-none">
                            <option value="all">All</option>
                            <option value="needed">Needed</option>
                            <option value="not_found">Cannot find</option>
                        </select>
                    </label>
                    <label>
                        <span class="sr-only">Filter by item priority</span>
                        <select id="cart-priority-filter" aria-label="Filter by item priority" class="h-11 w-full rounded-xl border border-outline-variant bg-surface-container-low pl-3 pr-8 text-[12px] font-bold text-on-surface focus:outline-none">
                            <option value="all">All</option>
                            <option value="High">High</option>
                            <option value="Medium">Medium</option>
                            <option value="Low">Low</option>
                        </select>
                    </label>
                </div>
            </div>

            <ul id="grocery-list" class="flex flex-col gap-2.5" aria-live="polite"></ul>
        </section>
    `;

    const initialStatusFilter = container.querySelector('#cart-status-filter');
    const initialPriorityFilter = container.querySelector('#cart-priority-filter');
    if (viewIntent) {
        initialStatusFilter.value = viewIntent.status;
        initialPriorityFilter.value = viewIntent.priority;
        if (viewIntent.view === 'not_found') {
            // A card click is allowed to open a meaningful empty filtered view.
            // Once results have existed, the normal last-item restore reset resumes.
            initialStatusFilter.dataset.allowEmptyNotFound = 'true';
        }
    }

    // Bind after the router attaches this subtree; main.js owns the mutation bridges.
    setTimeout(() => {
        window.renderList?.();
        container.querySelector('#item-input')?.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                window.handleAddItem?.();
            }
        });
        container.querySelector('#cart-filter-input')?.addEventListener('input', () => window.renderList?.());
        container.querySelector('#cart-status-filter')?.addEventListener('change', event => {
            delete event.currentTarget.dataset.allowEmptyNotFound;
            window.renderList?.();
        });
        container.querySelector('#cart-priority-filter')?.addEventListener('change', () => window.renderList?.());
        container.querySelector('[data-show-not-found]')?.addEventListener('click', () => {
            const filter = container.querySelector('#cart-status-filter');
            const priorityFilter = container.querySelector('#cart-priority-filter');
            if (filter) filter.value = 'not_found';
            if (priorityFilter) priorityFilter.value = 'all';
            window.renderList?.();
            container.querySelector('#grocery-list')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
    }, 0);

    return container;
}
