import { CATEGORIES } from '../config/constants.js';
import { completeGroceryItem, deleteGroceryItem, isGroceryItemNotFound, state } from '../core/stateStore.js';
import { saveItemsToCloud } from '../services/dbService.js';
import { saveToLocalStorage, broadcastLocalList, sendListActionToHost } from '../services/peerService.js';
import { setItemNotFoundStatus } from '../services/itemStatusService.js';
import { recordPurchase, recordRoomActivity } from '../services/historyService.js';
import { showConfirmModal, showToast } from './notificationsUI.js';
import { escapeHTML } from './domUtils.js';
import { getRadarSnapshot } from '../core/geofenceEngine.js';
import { isItemBuyableAtStore, sortItemsForPreferredStore } from '../core/storeMatching.js';
import { getCurrentDeviceContext } from '../core/deviceIdentity.js';
import { getSmartRecommendations } from '../core/shoppingRecommendations.js';
import { matchesCartFilters, normalizeCartPriority } from '../core/cartFilters.js';

let selectedCategory = CATEGORIES[0];
// Cart routes create fresh inputs; track nodes while keeping the document listener singular.
const initializedCategorySearches = new WeakSet();
let categoryOutsideClickBound = false;

export function initCategoryDropdown() {
    const categorySearch = document.getElementById('category-search');
    const categoryDropdown = document.getElementById('category-dropdown');
    if (!categorySearch || !categoryDropdown) return;
    if (initializedCategorySearches.has(categorySearch)) return;
    initializedCategorySearches.add(categorySearch);
    
    categorySearch.addEventListener('focus', () => { 
        renderCategoryDropdown(); 
        categoryDropdown.classList.remove('hidden');
        categorySearch.setAttribute('aria-expanded', 'true');
        categorySearch.select();
    });
    
    categorySearch.addEventListener('input', (e) => renderCategoryDropdown(e.target.value));
    
    if (!categoryOutsideClickBound) {
        document.addEventListener('click', event => {
            const activeSearch = document.getElementById('category-search');
            const activeDropdown = document.getElementById('category-dropdown');
            if (activeSearch && activeDropdown && event.target !== activeSearch && !activeDropdown.contains(event.target)) {
                activeDropdown.classList.add('hidden');
                activeSearch.setAttribute('aria-expanded', 'false');
            }
        });
        categoryOutsideClickBound = true;
    }

    categorySearch.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            categoryDropdown.classList.add('hidden');
            categorySearch.setAttribute('aria-expanded', 'false');
        } else if (event.key === 'Enter' && !categoryDropdown.classList.contains('hidden')) {
            event.preventDefault();
            categoryDropdown.querySelector('[data-category-option]')?.click();
        }
    });
    
    categorySearch.value = `${selectedCategory.emoji}  ${selectedCategory.name}`;
}

function renderCategoryDropdown(filterText = '') {
    const categoryDropdown = document.getElementById('category-dropdown');
    const categorySearch = document.getElementById('category-search');
    if (!categoryDropdown || !categorySearch) return;
    categoryDropdown.innerHTML = '';
    
    const filtered = CATEGORIES.filter(c => c.name.toLowerCase().includes(filterText.toLowerCase()));
    if (filtered.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'p-4 text-center font-body-sm text-body-sm text-slate-text';
        empty.textContent = 'No matching categories.';
        categoryDropdown.appendChild(empty);
        return;
    }
    
    filtered.forEach(c => {
        const option = document.createElement('button');
        const emoji = document.createElement('span');
        const name = document.createElement('span');
        option.type = 'button';
        option.dataset.categoryOption = c.id;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', String(c.id === selectedCategory.id));
        option.className = 'w-full p-3 rounded-[16px] flex items-center gap-3 hover:bg-surface-container active:bg-surface-container-high cursor-pointer text-on-surface text-left transition mb-1';
        emoji.className = 'text-[22px] bg-surface-container p-2 rounded-[14px] shadow-sm';
        name.className = 'font-semibold text-[16px]';
        emoji.textContent = c.emoji;
        name.textContent = c.name;
        option.append(emoji, name);
        option.onclick = () => {
            selectedCategory = c;
            categorySearch.value = `${c.emoji}  ${c.name}`;
            categorySearch.focus({ preventScroll: true });
            categoryDropdown.classList.add('hidden');
            categorySearch.setAttribute('aria-expanded', 'false');
        };
        categoryDropdown.appendChild(option);
    });
}

export function getSelectedCategory() {
    return selectedCategory;
}

export function renderList() {
    const listContainer = document.getElementById('grocery-list');
    if (!listContainer) return;
    // This is the cart-list render boundary; handlers below belong to these fresh rows.
    listContainer.replaceChildren();
    const allActiveItems = state.groceryItems.filter(item => !item.completed);
    const notFoundCount = allActiveItems.filter(isGroceryItemNotFound).length;
    const preferredStore = getRadarSnapshot().selectedStore;
    const statusFilterElement = document.getElementById('cart-status-filter');
    const priorityFilterElement = document.getElementById('cart-priority-filter');
    let statusFilter = statusFilterElement?.value || 'all';
    const priorityFilter = priorityFilterElement?.value || 'all';
    const allowEmptyNotFound = statusFilterElement?.dataset.allowEmptyNotFound === 'true';
    if (notFoundCount > 0 && allowEmptyNotFound) {
        // Results have now existed. If the last one is restored later, return
        // to the full list just like a status filter chosen inside the cart.
        delete statusFilterElement.dataset.allowEmptyNotFound;
    } else if (notFoundCount === 0 && statusFilter === 'not_found' && !allowEmptyNotFound) {
        // Do not strand the user in an empty filter after the last marked item is restored.
        statusFilter = 'all';
        statusFilterElement.value = 'all';
    }
    const notFoundCountElement = document.getElementById('cart-not-found-count');
    const notFoundSummary = document.getElementById('cart-not-found-summary');
    if (notFoundCountElement) notFoundCountElement.textContent = String(notFoundCount);
    if (notFoundSummary) {
        notFoundSummary.classList.toggle('hidden', notFoundCount === 0);
        notFoundSummary.classList.toggle('flex', notFoundCount > 0);
    }
    const listHeading = document.getElementById('cart-list-heading');
    const listSubtitle = document.getElementById('cart-list-subtitle');
    if (listHeading) {
        if (statusFilter === 'not_found' && priorityFilter !== 'all') {
            listHeading.textContent = `${priorityFilter} priority · Cannot find`;
        } else if (statusFilter === 'not_found') {
            listHeading.textContent = 'Cannot find items';
        } else if (priorityFilter !== 'all') {
            listHeading.textContent = `${priorityFilter} priority items`;
        } else {
            listHeading.textContent = 'Items to buy';
        }
    }
    if (listSubtitle && priorityFilter !== 'all') {
        const statusDetail = statusFilter === 'not_found'
            ? ' that are marked Cannot find'
            : (statusFilter === 'needed' ? ' still needed' : '');
        const legacyDetail = priorityFilter === 'Medium' ? ' Items without a priority are included.' : '';
        listSubtitle.textContent = `Showing ${priorityFilter.toLowerCase()} priority items${statusDetail}.${legacyDetail}`;
    } else if (listSubtitle && statusFilter === 'not_found') {
        listSubtitle.textContent = notFoundCount > 0
            ? `Showing ${notFoundCount} item${notFoundCount === 1 ? '' : 's'} marked Cannot find. Tap the tag to put an item back.`
            : 'Showing items marked Cannot find.';
    } else if (listSubtitle && statusFilter === 'needed') {
        listSubtitle.textContent = 'Showing items that are still needed.';
    } else if (listSubtitle) {
        listSubtitle.textContent = notFoundCount > 0
            ? `${notFoundCount} item${notFoundCount === 1 ? '' : 's'} marked Cannot find. Tap the tag to put an item back.`
            : preferredStore
            ? `Items available at ${preferredStore.name || 'the selected shop'} are shown first.`
            : 'Check an item when it is in your basket.';
    }
    const filterText = document.getElementById('cart-filter-input')?.value.trim().toLocaleLowerCase() || '';
    const filteredItems = allActiveItems.filter(item => {
        const matchesText = !filterText || String(item.name || '').toLocaleLowerCase().includes(filterText);
        const notFound = isGroceryItemNotFound(item);
        return matchesText && matchesCartFilters(
            item,
            { status: statusFilter, priority: priorityFilter },
            notFound
        );
    });
    // Availability is the tie order; status and priority are the primary keys below.
    const activeItems = sortItemsForPreferredStore(filteredItems, preferredStore)
        .sort((a, b) => {
            // Sort by Not Found status
            const statusDiff = Number(isGroceryItemNotFound(a)) - Number(isGroceryItemNotFound(b));
            if (statusDiff !== 0) return statusDiff;
            
            // Sort by Priority
            const priorityWeight = { 'High': 3, 'Medium': 2, 'Low': 1 };
            const weightA = priorityWeight[normalizeCartPriority(a.priority)];
            const weightB = priorityWeight[normalizeCartPriority(b.priority)];
            return weightB - weightA; // High priority first
        });

    const hasActiveFilter = Boolean(filterText) || statusFilter !== 'all' || priorityFilter !== 'all';
    if (allActiveItems.length === 0 && !hasActiveFilter) {
        const emptyState = document.createElement('li');
        emptyState.className = 'min-h-[230px] flex flex-col items-center justify-center text-center px-5 py-8 rounded-2xl bg-surface-container-low';
        emptyState.innerHTML = `
            <span class="w-14 h-14 rounded-2xl bg-primary-fixed text-primary flex items-center justify-center mb-4" aria-hidden="true"><span class="material-symbols-outlined text-[27px]">shopping_basket</span></span>
            <h4 class="text-[18px] font-extrabold text-on-surface">Start your shopping list</h4>
            <p class="text-[13px] leading-relaxed text-slate-text mt-1.5 max-w-sm">Add the first item above or use Quick Add from Home. Geo Go will handle nearby-shop matching.</p>
        `;
        listContainer.appendChild(emptyState);
        return;
    }

    if (activeItems.length === 0) {
        const noMatches = document.createElement('li');
        noMatches.className = 'min-h-[160px] flex flex-col items-center justify-center text-center px-5 py-7 rounded-2xl bg-surface-container-low';
        let emptyTitle = 'No matching items';
        let emptyDetail = 'Try a different search, status, or priority filter.';
        if (!filterText && statusFilter === 'not_found' && priorityFilter !== 'all') {
            emptyTitle = `No ${priorityFilter.toLowerCase()} priority items marked Cannot find`;
            emptyDetail = 'Try another priority or view all Cannot find items.';
        } else if (!filterText && statusFilter === 'not_found') {
            emptyTitle = 'No items marked Cannot find';
            emptyDetail = 'Items marked Cannot find will appear here.';
        } else if (!filterText && priorityFilter !== 'all') {
            emptyTitle = `No ${priorityFilter.toLowerCase()} priority items`;
            emptyDetail = 'Try another priority or view all items.';
        } else if (!filterText && statusFilter === 'needed') {
            emptyTitle = 'No needed items';
            emptyDetail = 'Items put back on the list will appear here.';
        }
        noMatches.innerHTML = `<p class="text-[16px] font-extrabold text-on-surface">${emptyTitle}</p><p class="text-[13px] text-slate-text mt-1">${emptyDetail}</p>`;
        listContainer.appendChild(noMatches);
        return;
    }
    
    const preferredCount = preferredStore
        ? activeItems.filter(item => !isGroceryItemNotFound(item) && isItemBuyableAtStore(item, preferredStore)).length
        : 0;
    const addGroupLabel = (label, icon) => {
        const group = document.createElement('li');
        group.className = 'flex items-center gap-2 px-1 pt-1 text-[11px] font-extrabold uppercase tracking-[0.1em] text-slate-text';
        group.innerHTML = `<span class="material-symbols-outlined text-[15px] text-primary">${icon}</span><span>${escapeHTML(label)}</span>`;
        listContainer.appendChild(group);
    };

    if (preferredCount > 0) {
        addGroupLabel(`Available at ${preferredStore.name || 'selected shop'} · ${preferredCount}`, 'storefront');
    }

    activeItems.forEach((item, index) => {
        if (preferredCount > 0 && index === preferredCount && preferredCount < activeItems.length) {
            addGroupLabel('Other list items', 'shopping_basket');
        }
        const catObj = CATEGORIES.find(c => c.id === item.categoryId) || CATEGORIES[0];
        const preferred = isItemBuyableAtStore(item, preferredStore);
        const notFound = isGroceryItemNotFound(item);
        const statusDetails = notFound
            ? `${item.notFoundBy || 'A room member'}${item.notFoundStore ? ` at ${item.notFoundStore}` : ''}`
            : '';
        const li = document.createElement('li');
        const priorityTag = item.priority === 'High' 
            ? `<span class="text-[10px] bg-red-100 text-red-700 px-2 py-0.5 rounded-full font-bold">High 🔥</span>`
            : (item.priority === 'Low' ? `<span class="text-[10px] bg-slate-100 text-slate-600 px-2 py-0.5 rounded-full font-bold">Low</span>` : '');

        li.dataset.cartItemId = String(item.id);
        li.dataset.preferredMatch = String(preferred);
        li.className = `p-3 sm:px-4 flex justify-between items-center rounded-2xl gap-3 transition-colors min-w-0 ${notFound ? 'bg-amber-50 ring-1 ring-amber-200' : (preferred ? 'bg-primary-fixed/65 ring-1 ring-primary/15' : 'bg-surface-container-low hover:bg-primary-fixed/45')}`;
        li.innerHTML = `
            <div class="flex items-center gap-3 min-w-0">
                <span class="w-11 h-11 text-[21px] bg-white rounded-xl flex items-center justify-center shrink-0 ${notFound ? 'opacity-65' : ''}">${catObj.emoji}</span>
                <div class="min-w-0">
                    <p class="text-[15px] sm:text-[16px] font-extrabold text-on-surface tracking-[-0.01em] truncate">${escapeHTML(item.name)}</p>
                    <div class="flex flex-wrap items-center gap-1.5 mt-0.5 min-w-0">
                        <p class="text-[12px] text-slate-text capitalize font-semibold shrink-0">${catObj.name}</p>
                        ${priorityTag}
                        ${preferred && !notFound ? `<span class="text-[10px] bg-primary text-white px-2 py-0.5 rounded-full font-bold truncate" title="Available at ${escapeHTML(preferredStore.name || 'selected shop')}">Available here</span>` : ''}
                        ${notFound ? `<span class="text-[10px] bg-amber-200 text-amber-900 px-2 py-0.5 rounded-full font-extrabold truncate" title="${escapeHTML(statusDetails)}">Cannot find</span>` : ''}
                        <span class="text-[10px] bg-primary-fixed text-on-primary-fixed-variant px-2 py-0.5 rounded-full font-bold truncate">${escapeHTML(item.addedBy || 'You')}</span>
                    </div>
                    ${notFound ? `<p class="text-[11px] text-amber-800 font-semibold mt-1 truncate" title="${escapeHTML(statusDetails)}">Marked by ${escapeHTML(statusDetails)}</p>` : ''}
                </div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
                <button type="button" aria-label="${notFound ? 'Remove Cannot find tag from' : 'Mark as Cannot find:'} ${escapeHTML(item.name)}" title="${notFound ? 'Put back on list' : 'Cannot find'}" data-id="${item.id}" data-not-found="${notFound}" class="availability-btn w-11 h-11 ${notFound ? 'text-amber-800 bg-amber-200 hover:bg-amber-300' : 'text-slate-text hover:text-amber-700 hover:bg-amber-100'} rounded-xl transition-colors flex items-center justify-center">
                    <span class="material-symbols-outlined text-[18px] pointer-events-none">${notFound ? 'undo' : 'search_off'}</span>
                </button>
                <button type="button" aria-label="Delete ${escapeHTML(item.name)}" data-id="${item.id}" class="delete-btn w-11 h-11 text-slate-text hover:text-error hover:bg-error-container rounded-xl transition-colors flex items-center justify-center">
                    <span class="material-symbols-outlined text-[18px] pointer-events-none">delete</span>
                </button>
                <input type="checkbox" aria-label="Mark ${escapeHTML(item.name)} as bought" data-id="${item.id}" class="item-checkbox ios-checkbox appearance-none w-8 h-8 border-2 border-outline-variant rounded-full outline-none cursor-pointer relative transition shrink-0">
            </div>
        `;
        listContainer.appendChild(li);
    });

    document.querySelectorAll('.availability-btn').forEach(button => {
        button.addEventListener('click', async event => {
            const target = event.currentTarget;
            const id = target.getAttribute('data-id');
            const nextNotFound = target.getAttribute('data-not-found') !== 'true';
            target.disabled = true;
            await setItemNotFoundStatus(id, nextNotFound);
        });
    });

    document.querySelectorAll('.delete-btn').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            const id = parseInt(e.currentTarget.getAttribute('data-id'));
            const item = state.groceryItems.find(i => i.id === id);
            if (!item) return;
            
            showConfirmModal(
                    "Delete Item",
                    `Are you sure you want to delete "${item.name}"?`,
                    async () => {
                        const actionAt = Date.now();
                        const eventId = `deleted-${id}-${actionAt}`;
                        // A local guest asks the host first; the host remains list authority.
                        if (state.syncMode === 'LOCAL' && !state.isAdmin) {
                            const sent = sendListActionToHost('DELETE', id, null, {
                                at: actionAt,
                                eventId,
                                actorName: state.globalUserContext.name,
                                actorEmail: state.globalUserContext.email,
                                actorPhoto: state.globalUserContext.photo,
                                ...getCurrentDeviceContext()
                            });
                            if (!sent) return;
                        }
                        deleteGroceryItem(id);
                        if (state.syncMode === 'CLOUD') {
                            await saveItemsToCloud(state.groceryItems, { deleteIds: [id] });
                        } else if (state.syncMode === 'LOCAL' && state.isAdmin) {
                            saveToLocalStorage(); 
                            broadcastLocalList(); 
                        } else if (state.syncMode === 'NONE') {
                            saveToLocalStorage();
                        }
                        await recordRoomActivity('deleted', {
                            at: actionAt,
                            eventId,
                            itemId: item.id,
                            itemName: item.name
                        });
                    },
                    () => {}
            );
        });
    });

    document.querySelectorAll('.item-checkbox').forEach(cb => {
        cb.addEventListener('change', async (e) => {
            const id = parseInt(e.target.getAttribute('data-id'));
            const item = state.groceryItems.find(i => i.id === id);
            
            if (!item) return;

            showConfirmModal(
                    "Complete Item",
                    `Mark "${item.name}" as bought and remove from active list?`,
                    async () => {
                        const actionAt = Date.now();
                        const eventId = `completed-${id}-${actionAt}`;
                        const purchaseDevice = getCurrentDeviceContext();
                        // Do not commit a guest completion unless it is safely queued for the host.
                        if (state.syncMode === 'LOCAL' && !state.isAdmin) {
                            const sent = sendListActionToHost('COMPLETE', id, state.globalUserContext.name, {
                                at: actionAt,
                                eventId,
                                actorName: state.globalUserContext.name,
                                actorEmail: state.globalUserContext.email,
                                actorPhoto: state.globalUserContext.photo,
                                ...purchaseDevice
                            });
                            if (!sent) {
                                e.target.checked = false;
                                return;
                            }
                        }
                        completeGroceryItem(id, state.globalUserContext.name, actionAt);
                        item.boughtByEmail = state.globalUserContext.email || '';
                        item.boughtByPhoto = state.globalUserContext.photo || null;
                        item.boughtFromDeviceId = purchaseDevice.deviceId;
                        item.boughtFromDeviceLabel = purchaseDevice.deviceLabel;
                        // Queue the immutable purchase/activity records before
                        // waiting on the cart network write. Both outboxes are
                        // now durable even if the tab closes mid-sync.
                        const purchasePromise = recordPurchase(item, { eventId });
                        if (state.syncMode === 'CLOUD') {
                            await Promise.all([
                                saveItemsToCloud(state.groceryItems),
                                purchasePromise
                            ]);
                        } else if (state.syncMode === 'LOCAL' && state.isAdmin) {
                            saveToLocalStorage(); 
                            broadcastLocalList(); 
                            await purchasePromise;
                        } else if (state.syncMode === 'NONE') {
                            saveToLocalStorage();
                            await purchasePromise;
                        } else {
                            await purchasePromise;
                        }
                    },
                    () => {
                        // The checkbox is optimistic UI only until the confirmation is accepted.
                        e.target.checked = false;
                    },
                    {
                        confirmLabel: 'Bought',
                        alternateLabel: 'Cannot find',
                        onAlternate: async () => {
                            e.target.checked = false;
                            await setItemNotFoundStatus(id, true);
                        }
                    }
            );
        });
    });
}
