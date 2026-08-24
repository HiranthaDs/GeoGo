import { initAuth, loginWithGoogle, logoutGoogle } from './services/authService.js';
import {
    upgradeToCloud,
    sendCloudInvite,
    saveItemsToCloud,
    joinCloudRoom,
    leaveCloudRoom,
    closeCloudRoom,
    removeCloudMember,
    saveShoppingPresenceToCloud,
    getCloudRoomSyncHealth
} from './services/dbService.js';
import {
    startLocalAdmin,
    joinLocalMember,
    sendItemToHost,
    sendRoomActivityToHost,
    saveToLocalStorage,
    broadcastLocalList,
    loadItemsFromLocalStorage,
    sendListActionToHost,
    leaveLocalRoom,
    removeLocalMember,
    restoreLocalRoomSession,
    refreshLocalMemberIdentity,
    bindLocalMutationHandler,
    broadcastLocalHistory,
    broadcastLocalRoster
} from './services/peerService.js';
import { loadMapCacheFromStorage } from './services/mapCacheService.js';
import {
    bindTrackingStatusCallback,
    forceRadarUpdate,
    getRadarSnapshot,
    toggleTracking
} from './core/geofenceEngine.js';
import {
    state,
    addGroceryItem,
    completeGroceryItem,
    getSharingMode,
    isGroceryItemNotFound,
    setGroceryItems,
    setShoppingPresence as setLocalShoppingPresence
} from './core/stateStore.js';
import { normalizeCartPriority } from './core/cartFilters.js';
import {
    showInviteModal,
    closeInviteModal,
    prepareNotificationAttention,
    showToast,
    showConfirmModal
} from './ui/notificationsUI.js';
import { initCategoryDropdown, renderList, getSelectedCategory } from './ui/listUI.js';
import { CATEGORIES } from './config/constants.js';
import { showPinDisplay, hideLobby } from './ui/lobbyUI.js';
import { revealMapContainer } from './ui/mapUI.js';
import { initRouter } from './ui/router.js';
import { initializeIconSystem } from './ui/iconUI.js';
import { activateVoiceNotifications } from './services/voiceNotificationService.js';
import { escapeHTML } from './ui/domUtils.js';
import { getMemberKey, mergeMembers, normalizeEmail, normalizeMember } from './core/memberUtils.js';
import { clearLocalPresenceEnded, getCurrentDeviceContext, markLocalPresenceEnded } from './core/deviceIdentity.js';
import { applyShoppingDevicePresence, getMemberShoppingPresence } from './core/presenceUtils.js';
import { sortItemsForPreferredStore } from './core/storeMatching.js';
import { setItemNotFoundStatus } from './services/itemStatusService.js';
import {
    describeActivity,
    loadLifetimeHistory,
    recordPurchase,
    recordRoomActivity,
    saveLifetimeHistoryToStorage
} from './services/historyService.js';
import { predictCategory } from './core/shoppingRecommendations.js';
import {
    getIOSBrowserName,
    getIOSDeviceName,
    getInstallPlatform,
    isPWAStandalone
} from './core/pwaInstall.js';

import '@fontsource-variable/manrope';
import '../styles/main.css';

const SHOPPING_PRESENCE_STALE_MS = 5 * 60 * 1000;
const SHOPPING_PRESENCE_HEARTBEAT_MS = 90 * 1000;
const SHOPPING_PRESENCE_EVENT_HEARTBEAT_MS = 30 * 1000;
let shoppingPresenceCloudStatus = 'idle';

// Start shared services before the router mounts its first view.
initializeIconSystem();
const authReady = initAuth();
loadMapCacheFromStorage();

authReady.finally(() => {
    // Cloud membership and a nearby relay are independent and both survive reloads.
    restoreLocalRoomSession();
});

document.getElementById('global-search-btn')?.addEventListener('click', () => {
    window.location.hash = '#cart';
    setTimeout(() => document.getElementById('item-input')?.focus(), 80);
});

// The cart view is route-rendered, so initialize its dropdown after the first mount.
setTimeout(() => {
    try { initCategoryDropdown(); } catch(e){}
}, 100);

// State callbacks are the central render bridge used by local and cloud updates.
state.onUserUpdate = (user) => {
    const navAvatar = document.getElementById('nav-user-avatar');
    if (navAvatar) {
        navAvatar.src = user?.photoURL || new URL('./assets/app-icon.png', document.baseURI).href;
        navAvatar.alt = user?.photoURL
            ? `${user.displayName || 'User'}'s Google profile photo`
            : 'Geo Go profile';
    }
    
    // Update dashboard greeting
    const dashboardGreeting = document.getElementById('dashboard-greeting');
    if (dashboardGreeting) {
        if (user && !user.isAnonymous) {
            const firstName = (user.displayName || user.email.split('@')[0] || 'Family Member').split(' ')[0];
            dashboardGreeting.innerText = `Hello, ${firstName}.`;
        } else {
            dashboardGreeting.innerText = `Hello there.`;
        }
    }
    
    renderNetworkAvatars();
    refreshLocalMemberIdentity();
};

let radarRefreshTimer = null;

function updateDashboardSyncUI() {
    const summary = document.getElementById('dashboard-mode-summary');
    const message = document.getElementById('dashboard-network-message');
    const status = document.getElementById('dashboard-sync-status');
    const sharingAction = document.getElementById('dashboard-sharing-primary');
    const sharingIcon = document.getElementById('dashboard-sharing-icon');
    const sharingLabel = document.getElementById('dashboard-sharing-label');
    const sharingMode = getSharingMode();
    const copy = sharingMode === 'HYBRID'
        ? {
            summary: 'Cloud and nearby sharing are active together.',
            message: 'One durable family cart is also relayed to nearby devices.',
            status: 'Cloud + nearby connected'
        }
        : (state.syncMode === 'CLOUD'
        ? {
            summary: 'Cloud collaboration is active.',
            message: 'Your family list is syncing through the cloud.',
            status: 'Cloud connected'
        }
        : (state.syncMode === 'LOCAL'
            ? {
                summary: 'Home sharing is active.',
                message: 'Your family list is syncing over local Wi-Fi.',
                status: 'Home network connected'
            }
            : {
                summary: 'Your list is safely stored on this device.',
                message: 'Turn on sharing whenever your family is ready.',
                status: 'Private on this device'
            }));

    if (summary) summary.textContent = copy.summary;
    if (message) message.textContent = copy.message;
    if (status) status.textContent = copy.status;
    if (sharingAction && sharingIcon && sharingLabel) {
        const canInvite = state.syncMode === 'CLOUD';
        sharingIcon.textContent = canInvite ? 'person_add' : 'group';
        sharingLabel.textContent = canInvite ? 'Invite' : (state.syncMode === 'NONE' ? 'Set up sharing' : 'View sharing');
        sharingAction.setAttribute('aria-label', canInvite ? 'Invite a family member' : 'Open sharing settings');
        sharingAction.onclick = () => {
            if (canInvite) showInviteModal();
            else window.location.hash = '#network';
        };
    }
}

function updateDashboardOverview(activeItems) {
    const preview = document.getElementById('dashboard-list-preview');
    const previewCount = document.getElementById('dashboard-preview-count');
    const action = document.getElementById('dashboard-primary-action');
    const actionIcon = document.getElementById('dashboard-primary-icon');
    const actionLabel = document.getElementById('dashboard-primary-label');
    const snapshot = getRadarSnapshot();

    const heroCounts = {
        high: activeItems.filter(item => normalizeCartPriority(item.priority) === 'High').length,
        medium: activeItems.filter(item => normalizeCartPriority(item.priority) === 'Medium').length,
        not_found: activeItems.filter(isGroceryItemNotFound).length,
        all: activeItems.length
    };
    Object.entries(heroCounts).forEach(([view, count]) => {
        const countElement = document.querySelector(`[data-dashboard-hero-count="${view}"]`);
        const card = document.querySelector(`[data-hero-cart-view="${view}"]`);
        const countCopy = `${count} ${count === 1 ? 'item' : 'items'}`;
        if (countElement) countElement.textContent = countCopy;
        if (card) {
            const actionCopy = view === 'all' ? 'Open all items in cart' : 'Open item preview';
            card.setAttribute('aria-label', `${card.dataset.heroLabel}: ${countCopy}. ${actionCopy}`);
        }
    });

    if (previewCount) previewCount.textContent = `${activeItems.length} ${activeItems.length === 1 ? 'item' : 'items'}`;
    if (preview) {
        preview.replaceChildren();
        if (activeItems.length === 0) {
            const empty = document.createElement('li');
            empty.className = 'ui-panel-soft px-4 py-5 text-center text-[13px] leading-relaxed text-slate-text';
            empty.textContent = 'Add an item and Geo Go will match it to nearby shops.';
            preview.appendChild(empty);
        } else {
            activeItems.slice(0, 4).forEach(item => {
                const category = CATEGORIES.find(entry => entry.id === item.categoryId) || CATEGORIES[0];
                const row = document.createElement('li');
                const emoji = document.createElement('span');
                const text = document.createElement('span');
                const name = document.createElement('span');
                const categoryName = document.createElement('span');
                row.className = 'flex items-center gap-3 rounded-xl border border-outline-variant/60 bg-surface-container-low px-3 py-2.5 min-w-0';
                emoji.className = 'w-9 h-9 rounded-xl bg-white border border-outline-variant/60 flex items-center justify-center text-[18px] shrink-0';
                text.className = 'min-w-0 flex flex-col';
                name.className = 'truncate text-[14px] font-bold text-on-surface';
                categoryName.className = 'truncate text-[11px] font-semibold text-slate-text';
                emoji.textContent = category.emoji;
                name.textContent = item.name;
                categoryName.textContent = category.name;
                text.append(name, categoryName);
                row.append(emoji, text);
                preview.appendChild(row);
            });
            if (activeItems.length > 4) {
                const more = document.createElement('li');
                more.className = 'px-2 pt-1 text-[12px] font-bold text-primary';
                more.textContent = `+${activeItems.length - 4} more in your cart`;
                preview.appendChild(more);
            }
        }
    }

    if (!action || !actionIcon || !actionLabel) return;
    action.href = activeItems.length === 0 ? '#cart' : '#map';
    if (activeItems.length === 0) {
        actionIcon.textContent = 'add';
        actionLabel.textContent = 'Add first item';
    } else if (!snapshot.tracking) {
        actionIcon.textContent = 'my_location';
        actionLabel.textContent = 'Find nearby shops';
    } else if (snapshot.selectedStore) {
        actionIcon.textContent = 'route';
        actionLabel.textContent = 'Continue route';
    } else if (snapshot.nearbyStores.length > 0) {
        actionIcon.textContent = 'storefront';
        actionLabel.textContent = 'Choose a shop';
    } else {
        actionIcon.textContent = 'radar';
        actionLabel.textContent = 'Open live radar';
    }
}

function refreshShoppingUI({ rescanRadar = true } = {}) {
    // Refresh every view that derives data from the shared shopping state.
    const listEl = document.getElementById('grocery-list');
    if (listEl) {
        renderList();
    }
    
    const activeItems = sortItemsForPreferredStore(
        state.groceryItems.filter(i => !i.completed),
        getRadarSnapshot().selectedStore
    );
    
    const countEl = document.getElementById('dashboard-items-count');
    if (countEl) countEl.innerText = activeItems.length;
    const countLabel = document.getElementById('dashboard-items-label');
    if (countLabel) countLabel.innerText = activeItems.length === 1 ? 'item' : 'items';
    
    const cartCountEl = document.getElementById('cart-item-count');
    if (cartCountEl) cartCountEl.innerText = `${activeItems.length} ${activeItems.length === 1 ? 'item' : 'items'}`;
    document.querySelectorAll('.nav-cart-count').forEach(badge => {
        badge.textContent = String(activeItems.length);
        badge.classList.toggle('has-items', activeItems.length > 0);
    });
    
    renderMapList();
    renderMapShoppingPresence();
    renderDashboardRoomActivity();
    renderNetworkAvatars();
    updateDashboardSyncUI();
    updateDashboardOverview(activeItems);
    if (rescanRadar && getRadarSnapshot().tracking) {
        clearTimeout(radarRefreshTimer);
        radarRefreshTimer = setTimeout(() => forceRadarUpdate(), 100);
    }
}

state.onListUpdate = () => {
    refreshShoppingUI({ rescanRadar: true });
    // Cloud rooms have their own account-bound cache and mutation outbox.
    // Keeping them out of the generic device list prevents one signed-in
    // account from exposing another account's room after a switch.
    if (state.syncMode !== 'CLOUD') saveToLocalStorage();
    if (state.localSharingActive && state.localRole === 'host') broadcastLocalList();
};

window.addEventListener('preferred-store-changed', () => {
    refreshShoppingUI({ rescanRadar: false });
});

bindLocalMutationHandler(async mutation => {
    if (mutation?.type === 'ROOM_ACTIVITY' && mutation.activity?.eventId) {
        const record = mutation.activity;
        await recordRoomActivity(record.type, record);
        return true;
    }
    const details = mutation?.details || {};
    const item = mutation?.item || {};
    const actor = {
        actorName: details.actorName || mutation?.boughtBy || item.addedBy || 'Room member',
        actorEmail: details.actorEmail || item.addedByEmail || '',
        actorPhoto: details.actorPhoto || item.addedByPhoto || null,
        deviceId: details.deviceId || item.addedFromDeviceId,
        deviceLabel: details.deviceLabel || item.addedFromDeviceLabel,
        eventId: details.eventId
    };
    if (mutation?.type === 'COMPLETE' && mutation.item) {
        await recordPurchase(mutation.item, actor);
    } else {
        const typeMap = {
            ADD: 'added',
            DELETE: 'deleted',
            NOT_FOUND: 'not_found',
            NEEDED: 'restored'
        };
        const activityType = typeMap[mutation?.type];
        if (activityType) {
            await recordRoomActivity(activityType, {
                ...actor,
                at: details.at || item.updatedAt || item.createdAt,
                itemId: mutation.id || item.id,
                itemName: item.name,
                storeName: details.storeName || item.notFoundStore || ''
            });
        }
    }
    if (state.syncMode !== 'CLOUD') return true;
    return saveItemsToCloud(state.groceryItems, {
        deleteIds: mutation?.type === 'DELETE' ? [mutation.id] : []
    });
});

// Keep room membership visible in every mounted view and nearby peer.
state.onFamilyUpdate = () => {
    renderNetworkAvatars();
    renderMapShoppingPresence();
    renderDashboardRoomActivity();
    broadcastLocalRoster();
};

window.addEventListener('room-sync-health-changed', () => {
    renderMapShoppingPresence();
    renderDashboardRoomActivity();
});

state.onShoppingUpdate = () => {
    renderMapShoppingPresence();
    renderDashboardRoomActivity();
    resetShoppingPresenceHeartbeat();
    window.dispatchEvent(new CustomEvent('shopping-presence-changed', {
        detail: {
            active: state.shoppingActive,
            startedAt: state.shoppingStartedAt,
            updatedAt: state.shoppingUpdatedAt
        }
    }));
};

state.onHistoryUpdate = () => {
    saveLifetimeHistoryToStorage();
    renderDashboardRoomActivity();
    window.dispatchEvent(new Event('lifetime-history-updated'));
    if (state.localSharingActive && state.localRole === 'host') broadcastLocalHistory();
};

window.addEventListener('lifetime-history-cleared', () => {
    if (state.localSharingActive && state.localRole === 'host') {
        broadcastLocalHistory({ replace: true });
    }
    renderDashboardRoomActivity();
});

state.onSyncModeChange = () => {
    if (window.updateNetworkUI) {
        const pin = state.localSharingActive ? state.localPin : '----';
        window.updateNetworkUI(getSharingMode(), pin);
    }
    renderNetworkAvatars();
    updateDashboardSyncUI();
    loadLifetimeHistory({ forceCloud: true }).then(() => renderDashboardRoomActivity());
    restorePendingShoppingPresence();
};

const savedStandaloneItems = loadItemsFromLocalStorage();
if (state.groceryItems.length === 0 && savedStandaloneItems.length > 0) {
    setGroceryItems(savedStandaloneItems);
}
loadLifetimeHistory().then(() => renderDashboardRoomActivity());

// --- Shared member and activity rendering ---
function getInitials(name) {
    return String(name || 'Family Member')
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map(part => part[0]?.toUpperCase() || '')
        .join('') || 'FM';
}

function renderAvatarContent(name, photo, imageClass = '') {
    const initials = escapeHTML(getInitials(name));
    let safePhoto = '';
    try {
        const candidate = new URL(String(photo || ''), document.baseURI);
        if (candidate.protocol === 'https:' || (candidate.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(candidate.hostname))) {
            safePhoto = candidate.href;
        }
    } catch {}
    const photoMarkup = safePhoto
        ? `<img src="${escapeHTML(safePhoto)}" alt="${escapeHTML(name)} profile photo" referrerpolicy="no-referrer" loading="lazy" decoding="async" class="absolute inset-0 w-full h-full object-cover ${imageClass}" onerror="this.remove()"/>`
        : '';
    return `<span class="font-headline-sm font-semibold text-primary" aria-hidden="true">${initials}</span>${photoMarkup}`;
}

let shoppingPresenceHeartbeat = null;
let lastShoppingPresenceHeartbeatAt = 0;

function updateShoppingPresenceCloudStatus(status, detail = '') {
    const nextStatus = String(status || 'idle');
    const changed = shoppingPresenceCloudStatus !== nextStatus;
    shoppingPresenceCloudStatus = nextStatus;
    if (changed) renderMapShoppingPresence();
    window.dispatchEvent(new CustomEvent('shopping-presence-sync-status', {
        detail: { status: nextStatus, message: detail }
    }));
}

function currentUserAsMember() {
    const device = getCurrentDeviceContext();
    return normalizeMember({
        id: state.globalUserContext.uid || state.globalUserContext.email || 'current-user',
        name: state.globalUserContext.name,
        email: state.globalUserContext.email,
        photo: state.globalUserContext.photo,
        role: state.isAdmin ? 'Host' : 'Member',
        status: 'active',
        shoppingActive: state.shoppingActive,
        shoppingStartedAt: state.shoppingStartedAt,
        shoppingUpdatedAt: state.shoppingUpdatedAt,
        deviceId: device.deviceId,
        deviceLabel: device.deviceLabel
    });
}

function isCurrentMember(member) {
    const currentEmail = normalizeEmail(state.globalUserContext.email);
    const memberEmail = normalizeEmail(member?.email || member?.contact);
    if (currentEmail && memberEmail) return currentEmail === memberEmail;
    return String(member?.id || '') === String(state.globalUserContext.uid || 'current-user');
}

function getActiveShoppingMembers() {
    const now = Date.now();
    const currentMember = currentUserAsMember();
    return mergeMembers(state.familyMembers || [], currentMember)
        .map(member => {
            let effectiveMember = member;
            if (isCurrentMember(member) && Number(state.shoppingUpdatedAt) > 0) {
                const device = getCurrentDeviceContext();
                // The current device has newer local intent while its cloud
                // transaction is pending. Remove the previously committed
                // lease for this local render, then re-derive the person from
                // every device so an old stop cannot mask a new start and one
                // stopped device cannot hide another active device.
                const localPresenceBase = { ...member };
                delete localPresenceBase.shoppingLeaseActive;
                delete localPresenceBase.shoppingLeaseStartedAt;
                delete localPresenceBase.shoppingLeaseDeviceIds;
                delete localPresenceBase.shoppingLeaseUpdatedAt;
                effectiveMember = applyShoppingDevicePresence(localPresenceBase, {
                    deviceId: device.deviceId,
                    deviceLabel: device.deviceLabel,
                    active: state.shoppingActive,
                    startedAt: state.shoppingStartedAt,
                    updatedAt: state.shoppingUpdatedAt
                }, {
                    now,
                    ttlMs: SHOPPING_PRESENCE_STALE_MS
                }).member;
            }
            return {
                ...effectiveMember,
                ...getMemberShoppingPresence(effectiveMember, now, SHOPPING_PRESENCE_STALE_MS)
            };
        })
        .filter(member => member.shoppingActive)
        .sort((a, b) => {
            if (isCurrentMember(a)) return -1;
            if (isCurrentMember(b)) return 1;
            return Number(b.shoppingUpdatedAt || 0) - Number(a.shoppingUpdatedAt || 0);
        });
}

function formatShoppingStartedAt(timestamp) {
    const now = Date.now();
    const rawStartedAt = Number(timestamp);
    const startedAt = Number.isFinite(rawStartedAt) && rawStartedAt > 0
        ? Math.min(rawStartedAt, now)
        : now;
    const elapsedMinutes = Math.max(0, Math.floor((now - startedAt) / 60000));
    const clockTime = new Date(startedAt).toLocaleTimeString(undefined, {
        hour: 'numeric',
        minute: '2-digit'
    });
    if (elapsedMinutes < 1) return `Since ${clockTime} · just now`;
    if (elapsedMinutes < 60) return `Since ${clockTime} · ${elapsedMinutes} min`;
    const hours = Math.floor(elapsedMinutes / 60);
    return `Since ${clockTime} · ${hours}h ${elapsedMinutes % 60}m`;
}

function formatShoppingDevices(member) {
    const labels = [...new Set([
        ...(Array.isArray(member?.activeShoppingDevices)
            ? member.activeShoppingDevices.map(device => device?.label)
            : []),
        member?.deviceLabel
    ].map(label => String(label || '').trim()).filter(Boolean))];
    if (!labels.length) return '';
    if (labels.length === 1) return labels[0];
    return `${labels[0]} +${labels.length - 1}`;
}

function renderMapShoppingPresence() {
    const panel = document.getElementById('shopping-presence-panel');
    const list = document.getElementById('shopping-presence-list');
    const empty = document.getElementById('shopping-presence-empty');
    const count = document.getElementById('shopping-presence-count');
    const action = document.getElementById('shopping-presence-action');
    const syncStatus = document.getElementById('shopping-presence-sync-status');
    if (!panel || !list || !empty || !count || !action) return;

    const shoppers = getActiveShoppingMembers();
    const cloudPresenceReady = state.syncMode !== 'CLOUD'
        || getCloudRoomSyncHealth().memberStates;
    list.replaceChildren();
    shoppers.forEach(member => {
        const row = document.createElement('li');
        const you = isCurrentMember(member);
        const deviceSummary = formatShoppingDevices(member);
        row.className = 'shopping-member-chip';
        row.dataset.shoppingMember = getMemberKey(member);
        row.innerHTML = `
            <span class="shopping-member-avatar">${renderAvatarContent(member.name, member.photo)}</span>
            <span class="min-w-0">
                <span class="block text-[12px] font-extrabold text-on-surface truncate">${escapeHTML(member.name)}${you ? ' (You)' : ''}</span>
                <span class="block text-[10px] font-semibold text-emerald-700 truncate">${escapeHTML(formatShoppingStartedAt(member.shoppingStartedAt))}${deviceSummary ? ` · ${escapeHTML(deviceSummary)}` : ''}</span>
            </span>
            <span class="status-dot bg-emerald-500 pulse-ring" aria-hidden="true"></span>
        `;
        list.appendChild(row);
    });

    empty.classList.toggle('hidden', shoppers.length > 0);
    list.classList.toggle('hidden', shoppers.length === 0);
    empty.textContent = cloudPresenceReady
        ? 'No one is shopping right now. Start the live radar to share your trip.'
        : 'Connecting to live room status…';
    count.textContent = shoppers.length
        ? `${shoppers.length} shopping now`
        : (cloudPresenceReady ? 'No one shopping' : 'Syncing room…');
    if (syncStatus) {
        const statusCopy = {
            syncing: 'Sharing with the room...',
            synced: state.shoppingActive ? 'Live with every room member' : '',
            retrying: 'Room sharing is retrying...'
        };
        syncStatus.textContent = state.syncMode === 'CLOUD'
            ? (statusCopy[shoppingPresenceCloudStatus] || '')
            : '';
        syncStatus.classList.toggle('hidden', !syncStatus.textContent);
        syncStatus.classList.toggle('text-amber-700', shoppingPresenceCloudStatus === 'retrying');
        syncStatus.classList.toggle('text-emerald-700', shoppingPresenceCloudStatus === 'synced');
        syncStatus.classList.toggle('text-slate-text', shoppingPresenceCloudStatus === 'syncing');
    }
    action.textContent = state.shoppingActive ? 'End my trip' : "I'm shopping";
    action.classList.toggle('bg-emerald-600', state.shoppingActive);
    action.classList.toggle('text-white', state.shoppingActive);
    action.classList.toggle('bg-primary-fixed', !state.shoppingActive);
    action.classList.toggle('text-primary', !state.shoppingActive);
    action.setAttribute('aria-pressed', String(state.shoppingActive));
    action.setAttribute('aria-label', state.shoppingActive
        ? 'End my shared shopping session'
        : 'Let room members know I am shopping');
}

// The Map view is replaced whenever the route changes. Delegating this action
// keeps it live from the first frame of every mount instead of waiting for the
// delayed dynamic render to attach an element-specific onclick handler.
document.addEventListener('click', event => {
    const action = event.target instanceof Element
        ? event.target.closest('#shopping-presence-action')
        : null;
    if (!action) return;
    if (state.shoppingActive && getRadarSnapshot().tracking) {
        document.getElementById('start-btn')?.click();
        return;
    }
    void window.setShoppingPresence?.(!state.shoppingActive);
});

function formatActivityTimestamp(timestamp) {
    const time = Number(timestamp) || Date.now();
    const elapsed = Math.max(0, Date.now() - time);
    if (elapsed < 60_000) return 'Just now';
    if (elapsed < 60 * 60_000) return `${Math.floor(elapsed / 60_000)} min ago`;
    if (elapsed < 24 * 60 * 60_000) return `${Math.floor(elapsed / (60 * 60_000))}h ago`;
    return new Date(time).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit'
    });
}

function describeDashboardActivity(record, records = []) {
    if (record?.type !== 'shopping_started') return describeActivity(record);
    const actorKey = String(record.deviceId || record.actorEmail || record.actorId || record.actorName || 'room-member');
    const hasEnded = records.some(candidate => {
        if (candidate.type !== 'shopping_ended' || Number(candidate.at || 0) <= Number(record.at || 0)) return false;
        const candidateKey = String(candidate.deviceId || candidate.actorEmail || candidate.actorId || candidate.actorName || 'room-member');
        return candidateKey === actorKey;
    });
    return hasEnded ? 'started a shopping trip (trip ended)' : describeActivity(record);
}

function renderDashboardRoomActivity() {
    const shoppingList = document.getElementById('dashboard-shopping-members');
    const shoppingEmpty = document.getElementById('dashboard-shopping-empty');
    const shoppingCount = document.getElementById('dashboard-shopping-count');
    const activityList = document.getElementById('dashboard-room-activity-list');
    const activityEmpty = document.getElementById('dashboard-room-activity-empty');
    const seeMore = document.getElementById('dashboard-see-more-activity');
    if (!shoppingList || !shoppingEmpty || !shoppingCount || !activityList || !activityEmpty || !seeMore) return;

    const shoppers = getActiveShoppingMembers();
    const cloudPresenceReady = state.syncMode !== 'CLOUD'
        || getCloudRoomSyncHealth().memberStates;
    shoppingList.replaceChildren();
    shoppers.slice(0, 6).forEach(member => {
        const row = document.createElement('li');
        const deviceSummary = formatShoppingDevices(member);
        row.className = 'shopping-member-chip !min-w-[10rem]';
        row.dataset.shoppingMember = getMemberKey(member);
        row.innerHTML = `
            <span class="shopping-member-avatar">${renderAvatarContent(member.name, member.photo)}</span>
            <span class="min-w-0">
                <span class="block text-[12px] font-extrabold text-on-surface truncate">${escapeHTML(member.name)}${isCurrentMember(member) ? ' (You)' : ''}</span>
                <span class="block text-[10px] font-semibold text-emerald-700 truncate">${escapeHTML(formatShoppingStartedAt(member.shoppingStartedAt))}${deviceSummary ? ` · ${escapeHTML(deviceSummary)}` : ''}</span>
            </span>
            <span class="status-dot bg-emerald-500 pulse-ring" aria-hidden="true"></span>
        `;
        shoppingList.appendChild(row);
    });
    shoppingEmpty.classList.toggle('hidden', shoppers.length > 0);
    shoppingList.classList.toggle('hidden', shoppers.length === 0);
    shoppingEmpty.textContent = cloudPresenceReady
        ? 'No one is shopping right now. Starting the live radar updates this automatically.'
        : 'Connecting to live room status…';
    shoppingCount.textContent = shoppers.length
        ? `${shoppers.length} active`
        : (cloudPresenceReady ? '0 active' : 'Syncing');

    const allRecords = state.activityRecords || [];
    const records = allRecords.slice(0, 4);
    activityList.replaceChildren();
    records.forEach(record => {
        const row = document.createElement('li');
        row.className = 'flex items-center gap-3 py-2.5 first:pt-1 last:pb-1 min-w-0';
        row.innerHTML = `
            <span class="w-9 h-9 rounded-xl bg-white border border-outline-variant/50 overflow-hidden relative flex items-center justify-center shrink-0">${renderAvatarContent(record.actorName, record.actorPhoto)}</span>
            <span class="min-w-0 flex-1">
                <span class="block text-[12px] text-on-surface truncate"><strong>${escapeHTML(record.actorName || 'Room member')}</strong> ${escapeHTML(describeDashboardActivity(record, allRecords))}</span>
                <span class="block text-[10px] font-semibold text-slate-text mt-0.5">${escapeHTML(formatActivityTimestamp(record.at))}</span>
            </span>
        `;
        activityList.appendChild(row);
    });
    activityEmpty.classList.toggle('hidden', records.length > 0);
    activityList.classList.toggle('hidden', records.length === 0);
    seeMore.classList.toggle('hidden', allRecords.length <= 4);
    seeMore.classList.toggle('flex', allRecords.length > 4);
}

setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    renderMapShoppingPresence();
    renderDashboardRoomActivity();
}, 30_000);

let shoppingPresencePublishRequested = false;
let shoppingPresencePublishPromise = null;
let shoppingPresenceRuntimeEpoch = 0;
let shoppingPresenceRetryTimer = null;
let shoppingPresenceRetryAttempt = 0;

// The local outbox makes the latest start/stop action survive offline periods.
function shoppingPresenceOutboxKey(
    roomId = state.currentCloudRoomId,
    memberIdentity = state.globalUserContext.email || state.globalUserContext.uid
) {
    const room = String(roomId || 'no-room').replace(/[^a-zA-Z0-9_-]/g, '-');
    const member = String(memberIdentity || 'member').replace(/[^a-zA-Z0-9@._-]/g, '-');
    return `geoGo_presenceOutbox_${room}_${member}`;
}

function readPendingShoppingPresence(key = shoppingPresenceOutboxKey()) {
    try {
        const pending = JSON.parse(localStorage.getItem(key));
        return pending && Number(pending.updatedAt) ? pending : null;
    } catch {
        return null;
    }
}

function savePendingShoppingPresence(presence, key = shoppingPresenceOutboxKey()) {
    try {
        localStorage.setItem(key, JSON.stringify(presence));
    } catch {}
}

function clearPublishedShoppingPresence(publishedAt, key = shoppingPresenceOutboxKey()) {
    try {
        const pending = readPendingShoppingPresence(key);
        if (!pending || Number(pending.updatedAt) <= Number(publishedAt)) {
            localStorage.removeItem(key);
        }
    } catch {}
}

function restorePendingShoppingPresence() {
    if (state.syncMode !== 'CLOUD' || !state.currentCloudRoomId) return;
    const pending = readPendingShoppingPresence();
    const radarTracking = getRadarSnapshot().tracking;
    if (radarTracking) {
        clearLocalPresenceEnded(state.globalUserContext.email);
        setLocalShoppingPresence(true, {
            startedAt: pending?.startedAt || state.shoppingStartedAt,
            at: Math.max(
                Number(pending?.updatedAt) || 0,
                Number(state.shoppingUpdatedAt) || 0,
                Date.now()
            )
        });
        void publishShoppingPresence({ silent: true });
        return;
    }
    if (!pending) {
        if (state.shoppingActive) void publishShoppingPresence({ silent: true });
        return;
    }
    // Radar tracking never resumes implicitly after a reload. Any unfinished
    // command is therefore reconciled as a stop before room listeners can
    // mistake a crashed session for a live trip.
    const stoppedAt = Math.max(Date.now(), Number(pending.updatedAt || 0) + 1);
    markLocalPresenceEnded(state.globalUserContext.email, stoppedAt);
    setLocalShoppingPresence(false, { at: stoppedAt });
    if (pending.active) {
        void recordRoomActivity('shopping_ended', {
            at: stoppedAt,
            sessionId: pending.startedAt || null,
            eventId: `shopping-ended-recovered-${state.globalUserContext.uid || state.globalUserContext.email || 'device'}-${stoppedAt}`,
            detail: 'Recovered after the previous radar session closed unexpectedly'
        });
    }
    savePendingShoppingPresence({
        ...pending,
        active: false,
        startedAt: null,
        updatedAt: stoppedAt,
        ...getCurrentDeviceContext()
    });
    void publishShoppingPresence({ silent: true });
}

function scheduleShoppingPresenceRetry() {
    if (shoppingPresenceRetryTimer || state.syncMode !== 'CLOUD') return;
    updateShoppingPresenceCloudStatus('retrying', 'The live room status will retry automatically.');
    const delay = Math.min(30_000, 2_000 * (2 ** Math.min(shoppingPresenceRetryAttempt, 4)));
    shoppingPresenceRetryAttempt += 1;
    shoppingPresenceRetryTimer = setTimeout(() => {
        shoppingPresenceRetryTimer = null;
        publishShoppingPresence({ silent: true });
    }, delay);
}

async function publishShoppingPresence({ silent = false } = {}) {
    refreshLocalMemberIdentity();
    if (state.localSharingActive && state.localRole === 'host') broadcastLocalRoster();
    if (state.syncMode !== 'CLOUD') {
        updateShoppingPresenceCloudStatus(state.shoppingActive ? 'synced' : 'idle');
        return true;
    }

    const initialOutboxKey = shoppingPresenceOutboxKey();
    savePendingShoppingPresence({
        active: state.shoppingActive,
        startedAt: state.shoppingStartedAt,
        updatedAt: state.shoppingUpdatedAt,
        ...getCurrentDeviceContext()
    }, initialOutboxKey);
    shoppingPresencePublishRequested = true;
    if (!silent || shoppingPresenceCloudStatus === 'retrying') {
        updateShoppingPresenceCloudStatus('syncing');
    }
    if (shoppingPresencePublishPromise) return shoppingPresencePublishPromise;

    // Coalesce rapid updates into one writer while always sending the newest state.
    const publishEpoch = shoppingPresenceRuntimeEpoch;
    const runPromise = (async () => {
        let success = true;
        while (
            shoppingPresencePublishRequested
            && state.syncMode === 'CLOUD'
            && publishEpoch === shoppingPresenceRuntimeEpoch
        ) {
            shoppingPresencePublishRequested = false;
            const snapshot = {
                active: state.shoppingActive,
                startedAt: state.shoppingStartedAt,
                updatedAt: state.shoppingUpdatedAt,
                ...getCurrentDeviceContext()
            };
            const snapshotOutboxKey = shoppingPresenceOutboxKey();
            success = await saveShoppingPresenceToCloud(snapshot.active, snapshot, { silent });
            if (publishEpoch !== shoppingPresenceRuntimeEpoch) return false;
            if (!success) {
                scheduleShoppingPresenceRetry();
                break;
            }
            clearPublishedShoppingPresence(snapshot.updatedAt, snapshotOutboxKey);
            shoppingPresenceRetryAttempt = 0;
            if (shoppingPresenceRetryTimer) clearTimeout(shoppingPresenceRetryTimer);
            shoppingPresenceRetryTimer = null;
            updateShoppingPresenceCloudStatus(snapshot.active ? 'synced' : 'idle');
            if (Number(state.shoppingUpdatedAt || 0) > Number(snapshot.updatedAt || 0)) {
                shoppingPresencePublishRequested = true;
            }
        }
        return success;
    })();
    const trackedPromise = runPromise.finally(() => {
        if (shoppingPresencePublishPromise === trackedPromise) {
            shoppingPresencePublishPromise = null;
        }
    });
    shoppingPresencePublishPromise = trackedPromise;
    return shoppingPresencePublishPromise;
}

function refreshShoppingPresenceHeartbeat({ force = false } = {}) {
    if (!state.shoppingActive) return false;
    const now = Date.now();
    if (!force && now - lastShoppingPresenceHeartbeatAt < SHOPPING_PRESENCE_EVENT_HEARTBEAT_MS) {
        return false;
    }
    lastShoppingPresenceHeartbeatAt = now;
    setLocalShoppingPresence(true, {
        startedAt: state.shoppingStartedAt,
        at: Math.max(now, Number(state.shoppingUpdatedAt || 0) + 1)
    });
    void publishShoppingPresence({ silent: true });
    return true;
}

function resetShoppingPresenceHeartbeat() {
    if (shoppingPresenceHeartbeat) clearInterval(shoppingPresenceHeartbeat);
    shoppingPresenceHeartbeat = null;
    if (!state.shoppingActive) {
        lastShoppingPresenceHeartbeatAt = 0;
        return;
    }
    shoppingPresenceHeartbeat = setInterval(() => {
        refreshShoppingPresenceHeartbeat({ force: true });
    }, SHOPPING_PRESENCE_HEARTBEAT_MS);
}

// Account or room changes invalidate any publisher still running for the old room.
window.resetShoppingPresenceRuntime = () => {
    if (shoppingPresenceHeartbeat) clearInterval(shoppingPresenceHeartbeat);
    shoppingPresenceHeartbeat = null;
    if (shoppingPresenceRetryTimer) clearTimeout(shoppingPresenceRetryTimer);
    shoppingPresenceRetryTimer = null;
    shoppingPresenceRetryAttempt = 0;
    shoppingPresenceRuntimeEpoch += 1;
    shoppingPresencePublishRequested = false;
    shoppingPresencePublishPromise = null;
    lastShoppingPresenceHeartbeatAt = 0;
    updateShoppingPresenceCloudStatus('idle');
    if (state.shoppingActive) {
        setLocalShoppingPresence(false, {
            at: Math.max(Date.now(), Number(state.shoppingUpdatedAt || 0) + 1)
        });
    }
};

window.addEventListener('radar-stores-updated', event => {
    if (!event.detail?.tracking) return;
    // Radar tracking is the source of truth for a live trip. Reconcile here as
    // well as in the button callback so a room/auth restore race cannot leave
    // GPS running while every other member still sees "No one shopping".
    if (!state.shoppingActive && typeof window.setShoppingPresence === 'function') {
        void window.setShoppingPresence(true, { silent: true });
        return;
    }
    refreshShoppingPresenceHeartbeat();
});

window.addEventListener('online', () => {
    refreshShoppingPresenceHeartbeat({ force: true });
});

window.setShoppingPresence = async (active, { silent = false } = {}) => {
    const changed = state.shoppingActive !== Boolean(active);
    const actionAt = Math.max(Date.now(), Number(state.shoppingUpdatedAt || 0) + 1);
    const endingSessionId = state.shoppingStartedAt;
    if (active) clearLocalPresenceEnded(state.globalUserContext.email);
    else markLocalPresenceEnded(state.globalUserContext.email, actionAt);
    setLocalShoppingPresence(active, {
        startedAt: active ? state.shoppingStartedAt : null,
        at: actionAt
    });
    const activityPromise = changed
        ? recordRoomActivity(active ? 'shopping_started' : 'shopping_ended', {
            at: actionAt,
            sessionId: active ? state.shoppingStartedAt : endingSessionId,
            eventId: `${active ? 'shopping-started' : 'shopping-ended'}-${state.globalUserContext.uid || state.globalUserContext.email || 'device'}-${actionAt}`
        }).then(record => {
            if (state.syncMode === 'LOCAL' && state.localRole === 'member') {
                sendRoomActivityToHost(record);
            }
            return record;
        })
        : Promise.resolve();
    const publishPromise = publishShoppingPresence({ silent });
    let published = true;
    if (changed) {
        const results = await Promise.all([activityPromise, publishPromise]);
        published = results[1];
    } else {
        published = await publishPromise;
    }
    if (changed && !silent && published) {
        showToast(active ? 'Room members can see you are shopping' : 'Shopping trip ended', {
            detail: active
                ? 'Your name and profile picture now appear on the live map screen.'
                : 'Your live shopping status was removed for everyone.',
            tone: 'success'
        });
    }
    return published;
};

let lifecycleExitHandled = false;
function preserveLiveSessionOnExit() {
    if (lifecycleExitHandled) return;
    lifecycleExitHandled = true;
    // `pagehide` also fires when a mobile browser backgrounds or freezes a
    // page. Publishing a stop here made other room members immediately see
    // "No one shopping" even though the shopper never pressed Stop. Keep the
    // last acknowledged active lease instead; an explicit stop, account
    // change, reload reconciliation, or the bounded presence TTL ends it.
    if (state.shoppingActive) {
        savePendingShoppingPresence({
            active: true,
            startedAt: state.shoppingStartedAt,
            updatedAt: state.shoppingUpdatedAt || Date.now(),
            ...getCurrentDeviceContext()
        });
    }
    releaseWakeLock();
}
window.addEventListener('pagehide', preserveLiveSessionOnExit);
window.addEventListener('beforeunload', preserveLiveSessionOnExit);
window.addEventListener('pageshow', event => {
    if (event.persisted) lifecycleExitHandled = false;
});

function renderNetworkAvatars() {
    const dashAvatarsContainer = document.getElementById('dashboard-network-avatars');
    const networkListContainer = document.getElementById('network-members-list');
    const currentUser = normalizeMember({
        id: state.globalUserContext.uid || state.globalUserContext.email || 'current-user',
        name: state.globalUserContext.name,
        email: state.globalUserContext.email,
        photo: state.globalUserContext.photo,
        role: state.isAdmin ? 'Host' : 'Member',
        status: 'active',
        source: 'self'
    });
    const explicitMembers = mergeMembers(currentUser, state.familyMembers || []);
    const knownNames = new Set(explicitMembers.map(member => member.name.toLowerCase()));
    const itemAuthors = state.groceryItems
        .filter(item => item.addedBy && !knownNames.has(String(item.addedBy).toLowerCase()))
        .map(item => normalizeMember({
            name: item.addedBy,
            id: `history-${String(item.addedBy).toLowerCase()}`,
            status: 'history',
            role: 'Contributor',
            source: 'history'
        }));
    const users = mergeMembers(explicitMembers, itemAuthors);
    const currentEmail = normalizeEmail(state.globalUserContext.email);

    const isCurrentUser = member => {
        const memberEmail = normalizeEmail(member.email || member.contact);
        if (currentEmail && memberEmail) return currentEmail === memberEmail;
        return member.id === currentUser.id || member.name === currentUser.name;
    };

    if (dashAvatarsContainer) {
        dashAvatarsContainer.innerHTML = '';
        let zIndex = 50;
        users.slice(0, 5).forEach(member => {
            const opacity = member.status === 'pending' ? 'opacity-60 grayscale' : '';
            const safeName = escapeHTML(member.name);
            dashAvatarsContainer.innerHTML += `
                <div class="w-10 h-10 rounded-full border-2 border-surface-container-lowest bg-surface-container-high overflow-hidden relative flex items-center justify-center text-on-surface-variant ${opacity}" style="z-index: ${zIndex--}" title="${safeName} (${escapeHTML(member.status)})">
                    ${renderAvatarContent(member.name, member.photo)}
                </div>
            `;
        });
    }

    if (networkListContainer) {
        if (users.length <= 1 && state.syncMode === 'NONE') {
            networkListContainer.innerHTML = `
                <div class="ui-panel-soft rounded-xl p-4 flex items-center gap-3 relative overflow-hidden">
                    <div class="flex items-center gap-4">
                        <div class="w-12 h-12 rounded-full bg-surface-container-high overflow-hidden z-10 relative border border-outline-variant/30 flex items-center justify-center text-on-surface-variant shrink-0">
                            ${renderAvatarContent(currentUser.name, currentUser.photo)}
                        </div>
                        <div class="min-w-0">
                            <h4 class="text-[14px] font-extrabold text-on-surface m-0 truncate">${escapeHTML(currentUser.name)} <span class="text-slate-text font-semibold">(You)</span></h4>
                            <p class="text-[12px] leading-relaxed text-slate-text mt-0.5">Your list is private on this device.</p>
                        </div>
                    </div>
                </div>
            `;
        } else {
            networkListContainer.innerHTML = '';
            users.forEach(member => {
                const you = isCurrentUser(member);
                const statusColor = member.status === 'pending' ? 'text-amber-600' : 'text-secondary';
                const channels = Array.isArray(member.channels) ? member.channels : [member.source];
                const statusText = member.status === 'pending'
                    ? 'Pending · joins after Google sign-in'
                    : (member.status === 'history'
                        ? 'Previous list contributor'
                        : (channels.includes('cloud') && channels.includes('local')
                            ? 'Active · cloud + nearby relay'
                            : (channels.includes('local') ? 'Connected through nearby sharing' : 'Active · cloud synchronized')));
                const avatarOpacity = member.status === 'pending' ? 'opacity-60 grayscale' : '';
                const safeName = escapeHTML(member.name);
                const identifier = member.email || member.id || getMemberKey(member);
                const canRemoveCloud = state.syncMode === 'CLOUD' && state.isAdmin && channels.includes('cloud');
                const canRemoveLocal = state.localSharingActive && state.localRole === 'host' && channels.includes('local');
                const removable = !you && member.status !== 'history' && identifier;
                const removeActions = removable && (canRemoveCloud || canRemoveLocal)
                    ? `<div class="flex shrink-0 gap-1">
                        ${canRemoveLocal ? `<button type="button" data-remove-member="${escapeHTML(identifier)}" data-remove-scope="local" data-member-name="${safeName}" class="member-remove-btn" aria-label="Remove ${safeName} from nearby sharing" title="Remove from nearby sharing"><span class="material-symbols-outlined text-[18px]">wifi_off</span></button>` : ''}
                        ${canRemoveCloud ? `<button type="button" data-remove-member="${escapeHTML(identifier)}" data-remove-scope="cloud" data-member-name="${safeName}" class="member-remove-btn" aria-label="Remove ${safeName} from the cloud room" title="Remove from cloud room"><span class="material-symbols-outlined text-[18px]">person_remove</span></button>` : ''}
                    </div>`
                    : `<span class="status-pill !min-h-7 !px-2 text-[10px] shrink-0">${escapeHTML(member.role)}</span>`;

                networkListContainer.innerHTML += `
                    <div class="member-card ui-panel-soft rounded-2xl p-3 sm:p-4 flex items-center justify-between gap-3 min-w-0">
                        <div class="flex items-center gap-3 min-w-0">
                            <div class="w-11 h-11 sm:w-12 sm:h-12 rounded-xl bg-surface-container-high overflow-hidden relative flex items-center justify-center text-on-surface-variant shrink-0 ${avatarOpacity}">
                                ${renderAvatarContent(member.name, member.photo)}
                            </div>
                            <div class="min-w-0">
                                <h4 class="text-[14px] font-extrabold text-on-surface m-0 truncate">${safeName} ${you ? '<span class="text-slate-text font-semibold">(You)</span>' : ''}</h4>
                                <p class="mt-0.5 text-[11px] sm:text-[12px] leading-snug ${statusColor} font-semibold">${statusText}</p>
                            </div>
                        </div>
                        ${removeActions}
                    </div>
                `;
            });

            networkListContainer.querySelectorAll('[data-remove-member]').forEach(button => {
                button.addEventListener('click', () => {
                    const identifier = button.dataset.removeMember;
                    const memberName = button.dataset.memberName || 'this member';
                    const scope = button.dataset.removeScope || 'cloud';
                    showConfirmModal(
                        scope === 'cloud' ? 'Remove cloud member?' : 'Disconnect nearby member?',
                        scope === 'cloud'
                            ? `${memberName} will immediately lose cloud access to this shared list.`
                            : `${memberName} will be disconnected from this nearby relay. Their cloud access, if any, is unchanged.`,
                        () => scope === 'cloud' ? removeCloudMember(identifier) : removeLocalMember(identifier),
                        null,
                        { confirmLabel: 'Remove member', destructive: true }
                    );
                });
            });
        }
    }
}

// --- Map overlay shopping list ---
function renderMapList() {
    const mapList = document.getElementById('map-grocery-list');
    const mapCount = document.getElementById('map-cart-count');
    if (!mapList || !mapCount) return;

    const activeItems = sortItemsForPreferredStore(
        state.groceryItems.filter(i => !i.completed),
        getRadarSnapshot().selectedStore
    ).sort((a, b) => Number(isGroceryItemNotFound(a)) - Number(isGroceryItemNotFound(b)));
    const notFoundCount = activeItems.filter(isGroceryItemNotFound).length;
    mapCount.innerText = notFoundCount
        ? `${activeItems.length} · ${notFoundCount} cannot find`
        : String(activeItems.length);

    mapList.innerHTML = '';
    if (activeItems.length === 0) {
        mapList.innerHTML = '<li class="text-center p-4 text-slate-text font-body-sm text-body-sm">No items in radar.</li>';
        return;
    }

    activeItems.forEach(item => {
        const catObj = CATEGORIES.find(c => c.id === item.categoryId) || CATEGORIES[0];
        const notFound = isGroceryItemNotFound(item);
        const li = document.createElement('li');
        li.className = `py-2 px-3 flex justify-between items-center gap-2 min-w-0 rounded-xl ${notFound ? 'bg-amber-50 ring-1 ring-amber-200' : 'bg-surface-container-low'}`;
        li.innerHTML = `
            <div class="flex items-center gap-3 min-w-0">
                <span class="text-[18px] shrink-0 ${notFound ? 'opacity-60' : ''}">${catObj.emoji}</span>
                <div class="min-w-0">
                    <p class="text-[14px] font-bold text-on-surface tracking-tight leading-tight truncate">${escapeHTML(item.name)}</p>
                    <p class="text-[11px] ${notFound ? 'text-amber-800' : 'text-slate-text'} capitalize font-semibold truncate">${notFound ? `Cannot find · ${escapeHTML(item.notFoundBy || 'Room member')}` : catObj.name}</p>
                </div>
            </div>
            <div class="flex items-center gap-1 shrink-0">
                <button type="button" data-map-status-id="${item.id}" data-not-found="${notFound}" aria-label="${notFound ? 'Remove Cannot find tag from' : 'Mark as Cannot find:'} ${escapeHTML(item.name)}" class="map-availability-btn w-10 h-10 rounded-xl flex items-center justify-center ${notFound ? 'bg-amber-200 text-amber-900' : 'text-slate-text hover:bg-amber-100 hover:text-amber-800'}">
                    <span class="material-symbols-outlined text-[17px] pointer-events-none">${notFound ? 'undo' : 'search_off'}</span>
                </button>
                <input type="checkbox" aria-label="Mark ${escapeHTML(item.name)} as bought" data-id="${item.id}" class="map-item-checkbox ios-checkbox appearance-none w-8 h-8 border-2 border-outline-variant rounded-full outline-none cursor-pointer relative transition shrink-0">
            </div>
        `;
        mapList.appendChild(li);
    });

    document.querySelectorAll('.map-availability-btn').forEach(button => {
        button.addEventListener('click', async event => {
            const target = event.currentTarget;
            target.disabled = true;
            await setItemNotFoundStatus(
                target.getAttribute('data-map-status-id'),
                target.getAttribute('data-not-found') !== 'true'
            );
        });
    });

    document.querySelectorAll('.map-item-checkbox').forEach(cb => {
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
                    e.target.checked = false; // Revert visually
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

// --- Action bridge used by route-rendered buttons ---

window.refreshDynamicUI = () => {
    // Re-trigger auth UI checks
    if (state.globalUserContext && state.globalUserContext.uid) {
        state.onUserUpdate({ displayName: state.globalUserContext.name, photoURL: state.globalUserContext.photo, uid: state.globalUserContext.uid, isAnonymous: false, email: state.globalUserContext.email });
    }
    // Refresh the current view without causing a GPS rescan or resetting the
    // selected shop whenever the user changes tabs.
    if (window.updateNetworkUI) {
        const pin = state.localSharingActive ? state.localPin : '----';
        window.updateNetworkUI(getSharingMode(), pin);
    }
    refreshShoppingUI({ rescanRadar: false });
};

window.loginWithGoogle = loginWithGoogle;
window.logoutGoogle = logoutGoogle;
window.showInviteModal = showInviteModal;
window.closeInviteModal = closeInviteModal;
window.showToast = showToast;
window.renderList = () => {
    try { 
        initCategoryDropdown(); 
        refreshShoppingUI({ rescanRadar: false });
    } catch(e) {}
};

window.upgradeToCloudAndInvite = async () => {
    const success = await upgradeToCloud();
    if (success) {
        showPinDisplay("Cloud Sync", false);
        showInviteModal();
    }
};

window.sendInvite = async () => {
    const emailInput = document.getElementById('invite-email-input').value.trim().toLowerCase();
    const nameInput = document.getElementById('invite-name-input')?.value.trim() || '';
    const inviteResult = await sendCloudInvite(emailInput, nameInput);
    if (inviteResult?.created) {
        const at = Date.now();
        await recordRoomActivity('member_invited', {
            at,
            eventId: `member-invited-${emailInput}-${at}`,
            detail: nameInput || emailInput
        });
    }
};

window.startLocalAdmin = () => {
    startLocalAdmin((pin) => {
        showPinDisplay(pin, false); // Admin can upgrade
        if (window.updateNetworkUI) window.updateNetworkUI(getSharingMode(), pin);
        renderList();
    });
};

window.joinLocalMember = () => {
    const pin = document.getElementById('join-pin').value.trim();
    joinLocalMember(pin, () => {
        showPinDisplay("Connected", true);
        if (window.updateNetworkUI) window.updateNetworkUI(getSharingMode(), pin);
        renderList();
    });
};

window.handleQuickAdd = async (itemName) => {
    if (!itemName) return;
    const newItem = { 
        id: Date.now(), 
        name: itemName, 
        categoryId: 'supermarket', 
        completed: false, 
        addedBy: state.globalUserContext.name,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        updatedBy: state.globalUserContext.name
    };
    const added = await addItemToState(newItem);
    if (added) showToast(itemName + " added to list");
};

window.handleAddItem = async () => {
    const nameInput = document.getElementById('item-input');
    const prioritySelect = document.getElementById('item-priority-select');
    if (!nameInput || nameInput.value.trim() === '') return;

    // Determine category
    const selectedCategory = getSelectedCategory ? getSelectedCategory() : {id: 'supermarket'};
    let catId = selectedCategory.id;
    const categorySearch = document.getElementById('category-search');

    const newItem = { 
        id: Date.now(), 
        name: nameInput.value.trim(), 
        categoryId: catId, 
        priority: prioritySelect ? prioritySelect.value : 'Medium',
        completed: false, 
        addedBy: state.globalUserContext.name,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        updatedBy: state.globalUserContext.name
    };
    
    const added = await addItemToState(newItem);
    if (added) {
        nameInput.value = '';
        nameInput.blur();
        showToast(`${newItem.name} added to your list`);
    } else {
        nameInput.focus();
        nameInput.select();
    }
};

async function addItemToState(newItem) {
    const normalizedName = String(newItem?.name || '').trim().toLocaleLowerCase();
    const duplicate = state.groceryItems.some(item => (
        !item.completed
        && String(item.name || '').trim().toLocaleLowerCase() === normalizedName
    ));

    if (!normalizedName || duplicate) {
        if (duplicate) showToast(`${newItem.name} is already on your active list.`);
        return false;
    }

    newItem.addedByEmail ||= state.globalUserContext.email || '';
    newItem.addedByPhoto ||= state.globalUserContext.photo || null;
    const device = getCurrentDeviceContext();
    newItem.addedFromDeviceId ||= device.deviceId;
    newItem.addedFromDeviceLabel ||= device.deviceLabel;
    newItem.createdAt ||= Date.now();
    newItem.updatedAt ||= newItem.createdAt;

    // Apply optimistically, then roll back if the active sharing channel rejects it.
    addGroceryItem(newItem);

    if (state.syncMode === 'CLOUD') {
        const success = await saveItemsToCloud(state.groceryItems);
        if (!success) {
            state.groceryItems.pop();
            refreshShoppingUI({ rescanRadar: false });
            return false;
        }
    } 
    else if (state.syncMode === 'LOCAL') {
        if (state.isAdmin) {
            saveToLocalStorage();
            broadcastLocalList(); 
        } else {
            const success = sendItemToHost(newItem);
            if (!success) {
                state.groceryItems.pop();
                refreshShoppingUI({ rescanRadar: false });
                return false;
            }
        }
    }
    else {
        saveToLocalStorage();
    }

    await recordRoomActivity('added', {
        at: newItem.createdAt,
        eventId: `added-${newItem.id}-${newItem.createdAt}`,
        itemId: newItem.id,
        itemName: newItem.name
    });

    return true;
}

// Keep the screen awake while the live radar is actively tracking.
let wakeLock = null;

async function requestWakeLock() {
    if ('wakeLock' in navigator) {
        try {
            wakeLock = await navigator.wakeLock.request('screen');
            console.log('Screen Wake Lock acquired');
        } catch (err) {
            console.error('Wake Lock error:', err.message);
        }
    }
}

function releaseWakeLock() {
    if (wakeLock !== null) {
        wakeLock.release().then(() => {
            wakeLock = null;
            console.log('Screen Wake Lock released');
        });
    }
}

document.addEventListener('visibilitychange', async () => {
    if (wakeLock !== null && document.visibilityState === 'visible') {
        // Re-acquire wake lock if it was lost when tab became hidden
        requestWakeLock();
    }
    if (document.visibilityState === 'visible') {
        refreshShoppingPresenceHeartbeat({ force: true });
        renderMapShoppingPresence();
        renderDashboardRoomActivity();
    }
});

// Wire the route-rendered GPS button to tracking, permissions, and presence state.
window.setupGPSButton = (startBtn, statusText, indicator) => {
    const updateTrackingAppearance = tracking => {
        const label = startBtn?.querySelector('span:last-child');
        const icon = startBtn?.querySelector('.material-symbols-outlined');
        if (label) label.innerText = tracking ? 'Stop live radar' : 'Start live radar';
        if (icon) icon.innerText = tracking ? 'radar' : 'my_location';
        if (startBtn) {
            startBtn.setAttribute('aria-pressed', String(tracking));
            startBtn.classList.toggle('radar-stop-active', tracking);
        }
        if (indicator) {
            indicator.className = tracking
                ? 'status-dot bg-emerald-500 pulse-ring'
                : 'status-dot bg-outline-variant';
        }
        if (statusText && tracking && statusText.innerText === 'Location is off') {
            statusText.innerText = 'Connecting to GPS…';
        }
    };

    const updateStatus = (msg, className) => {
        if (statusText) {
            statusText.innerText = msg;
            statusText.className = `font-label-md text-label-md leading-snug ${className}`;
        }
        if (indicator) indicator.className = 'status-dot bg-emerald-500 pulse-ring';
    };

    bindTrackingStatusCallback(updateStatus);
    updateTrackingAppearance(getRadarSnapshot().tracking);
    if (window._geoGoTrackingAppearanceListener) {
        window.removeEventListener('radar-stores-updated', window._geoGoTrackingAppearanceListener);
    }
    window._geoGoTrackingAppearanceListener = event => {
        updateTrackingAppearance(Boolean(event.detail?.tracking));
    };
    window.addEventListener('radar-stores-updated', window._geoGoTrackingAppearanceListener);
    if (window._geoGoTrackingFailureListener) {
        window.removeEventListener('radar-tracking-failed', window._geoGoTrackingFailureListener);
    }
    window._geoGoTrackingFailureListener = () => {
        releaseWakeLock();
        // Losing GPS ends location tracking, not the shopping trip the member
        // explicitly shared with their room. Publishing a stop here caused a
        // denied/timed-out location request to erase the shopper from every
        // other device. They remain visible and can end the trip with the
        // dedicated presence action (or by explicitly stopping a live radar).
        updateTrackingAppearance(false);
        document.getElementById('radar-scan-anim')?.remove();
        document.getElementById('radar-distance-indicator')?.classList.add('hidden');
    };
    window.addEventListener('radar-tracking-failed', window._geoGoTrackingFailureListener);

    startBtn.addEventListener('click', () => {
        const wasTracking = getRadarSnapshot().tracking;
        // Starting the radar is also explicit intent to share a trip. Publish
        // before requesting location because geolocation may be unavailable on
        // a non-HTTPS LAN origin even while room sync is fully functional.
        if (!wasTracking) void window.setShoppingPresence(true);

        let isTracking = false;
        try {
            isTracking = toggleTracking(
                updateStatus,
                () => {
                // Run from the GPS button's user gesture so mobile browsers
                // allow later speech from asynchronous location callbacks.
                activateVoiceNotifications();
                prepareNotificationAttention();
                if ("Notification" in window && Notification.permission === "default") {
                    Notification.requestPermission()
                        .then(permission => {
                            if (permission === 'granted') {
                                window.dispatchEvent(new Event('notification-permission-granted'));
                            }
                        })
                        .catch(error => {
                            console.warn('Notification permission request failed:', error);
                        });
                }
                revealMapContainer();
                requestWakeLock();
                updateTrackingAppearance(true);
                if(statusText) statusText.innerText = "Connecting to GPS…";
                
                const mapTarget = document.getElementById('map-target');
                if (mapTarget && !document.getElementById('radar-scan-anim')) {
                    const radarAnim = document.createElement('div');
                    radarAnim.id = 'radar-scan-anim';
                    radarAnim.className = 'radar-scan-overlay hidden md:block'; // looks better on desktop
                    mapTarget.appendChild(radarAnim);
                }
                },
                (errMsg) => {
                    showToast(errMsg, {
                        detail: 'Your shopping status is still shared with the room.'
                    });
                }
            );
        } catch (error) {
            console.warn('Unable to start live radar:', error);
            showToast('Location is unavailable', {
                detail: 'Your shopping status is still shared with the room.'
            });
        }
        
        if (!isTracking) {
            releaseWakeLock();
            // `false` can mean a real Stop or a failed new start. Only a Stop
            // from an already-running radar is allowed to end the shared trip.
            if (wasTracking) void window.setShoppingPresence(false);
            updateTrackingAppearance(false);
            if(statusText) {
                statusText.innerText = wasTracking
                    ? 'Location is off'
                    : 'Shopping shared - location unavailable';
                statusText.className = `font-label-md text-label-md leading-snug ${wasTracking ? 'text-slate-text' : 'text-amber-700'}`;
            }
            
            const radarAnim = document.getElementById('radar-scan-anim');
            if (radarAnim) radarAnim.remove();
            
            const distIndicator = document.getElementById('radar-distance-indicator');
            if (distIndicator) distIndicator.classList.add('hidden');
        }
    });
};

// --- PWA installation and service-worker lifecycle ---
let deferredPrompt = null;
let installPromptInProgress = false;
let installedInCurrentSession = false;
let iosInstallGuideOpener = null;
let iosInstallGuideKeydownHandler = null;
let iosInstallGuideBackdropHandler = null;
let iosInstallGuideCloseTimer = null;

window.isPWAInstalled = () => installedInCurrentSession || isPWAStandalone(window);
window.getPWAInstallState = () => {
    const platform = getInstallPlatform(navigator);
    const installed = window.isPWAInstalled();
    return {
        platform,
        deviceName: platform === 'ios' ? getIOSDeviceName(navigator) : null,
        installed,
        installing: installPromptInProgress,
        ready: !installed && (Boolean(deferredPrompt) || platform === 'ios')
    };
};
window.isPWAInstallAvailable = () => window.getPWAInstallState().ready;

function notifyPWAInstallStateChanged(eventName = 'pwa-install-state-changed') {
    window.dispatchEvent(new Event(eventName));
}

function showIOSPWAInstallGuide() {
    const modal = document.getElementById('ios-pwa-modal');
    const content = document.getElementById('ios-pwa-modal-content');
    const doneButton = document.getElementById('ios-pwa-done');
    if (!modal || !content) return false;

    if (iosInstallGuideCloseTimer) {
        clearTimeout(iosInstallGuideCloseTimer);
        iosInstallGuideCloseTimer = null;
    }

    const deviceName = getIOSDeviceName(navigator) || 'iPhone or iPad';
    const browserName = getIOSBrowserName(navigator) || 'your browser';
    const title = document.getElementById('ios-pwa-title');
    const intro = document.getElementById('ios-pwa-intro');
    const shareStep = document.getElementById('ios-pwa-share-step');
    if (title) title.textContent = `Add Geo Go to your ${deviceName}`;
    if (intro) intro.textContent = `Follow these three steps in ${browserName}. It only takes a moment.`;
    if (shareStep) shareStep.textContent = `Tap the Share button in the ${browserName} toolbar. If it is hidden, open the browser menu first.`;

    if (modal.getAttribute('aria-hidden') === 'false') {
        doneButton?.focus();
        return true;
    }

    iosInstallGuideOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    iosInstallGuideKeydownHandler = event => {
        if (event.key === 'Escape') {
            event.preventDefault();
            window.closeIOSPWAModal();
            return;
        }

        if (event.key !== 'Tab') return;
        const focusable = [...content.querySelectorAll('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')]
            .filter(element => element instanceof HTMLElement && element.offsetParent !== null);
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    };
    iosInstallGuideBackdropHandler = event => {
        if (event.target === modal) window.closeIOSPWAModal();
    };

    modal.setAttribute('aria-hidden', 'false');
    modal.classList.remove('hidden', 'opacity-0', 'pointer-events-none');
    content.classList.remove('translate-y-10');
    content.classList.add('translate-y-0');
    document.addEventListener('keydown', iosInstallGuideKeydownHandler);
    modal.addEventListener('click', iosInstallGuideBackdropHandler);
    requestAnimationFrame(() => doneButton?.focus());
    return true;
}

function runWhenWindowLoaded(callback) {
    if (document.readyState === 'complete') {
        queueMicrotask(callback);
        return;
    }

    window.addEventListener('load', callback, { once: true });
}

function isGeoGoServiceWorker(worker) {
    if (!worker?.scriptURL) return false;

    try {
        const scriptUrl = new URL(worker.scriptURL, location.href);
        return scriptUrl.origin === location.origin && scriptUrl.pathname.endsWith('/service-worker.js');
    } catch {
        return false;
    }
}

function isGeoGoServiceWorkerRegistration(registration) {
    return [registration.active, registration.waiting, registration.installing].some(isGeoGoServiceWorker);
}

if ('serviceWorker' in navigator && import.meta.env.PROD && !window.__GEO_GO_STATIC_FALLBACK__) {
    // Register before images and map tiles finish so system notifications are ready sooner.
    const appBaseUrl = new URL('./', document.baseURI);
    const serviceWorkerUrl = new URL('service-worker.js', appBaseUrl);
    navigator.serviceWorker.register(serviceWorkerUrl.href, { scope: appBaseUrl.href }).catch(error => {
        console.warn('Service worker registration failed:', error);
    });
} else if ('serviceWorker' in navigator && import.meta.env.DEV) {
    // Production caching must never intercept Vite's live CSS/module graph.
    // Clear older local registrations once so development cannot flash stale UI.
    runWhenWindowLoaded(async () => {
        try {
            const hadController = isGeoGoServiceWorker(navigator.serviceWorker.controller);
            const registrations = await navigator.serviceWorker.getRegistrations();
            await Promise.all(registrations
                .filter(isGeoGoServiceWorkerRegistration)
                .map(registration => registration.unregister()));
            if ('caches' in window) {
                const cacheNames = await caches.keys();
                await Promise.all(cacheNames.filter(name => name.startsWith('geogo-')).map(name => caches.delete(name)));
            }
            if (hadController && !sessionStorage.getItem('geogo-dev-sw-cleared')) {
                sessionStorage.setItem('geogo-dev-sw-cleared', 'true');
                window.location.reload();
            }
        } catch (error) {
            console.warn('Unable to clear the development service worker:', error);
        }
    });
}

window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    installedInCurrentSession = false;
    notifyPWAInstallStateChanged('pwa-install-available');
});

window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    installPromptInProgress = false;
    installedInCurrentSession = true;
    notifyPWAInstallStateChanged();
    showToast('Geo Go installed successfully', {
        detail: 'Open Geo Go from your home screen whenever you are ready.',
        tone: 'success'
    });
});

window.triggerPWAInstall = async () => {
    if (window.isPWAInstalled()) {
        showToast('Geo Go is already installed on this device.');
        return true;
    }

    if (installPromptInProgress) return false;

    if (deferredPrompt) {
        const promptEvent = deferredPrompt;
        deferredPrompt = null;
        installPromptInProgress = true;
        notifyPWAInstallStateChanged();

        try {
            // Keep this call directly inside the button gesture so Android can
            // open its trusted, browser-owned installer immediately.
            const promptResult = await promptEvent.prompt();
            const choice = promptResult?.outcome ? promptResult : await promptEvent.userChoice;
            const accepted = choice?.outcome === 'accepted';
            if (accepted) {
                installedInCurrentSession = true;
                showToast('Adding Geo Go to your phone', {
                    detail: 'The app will appear on your home screen in a moment.',
                    tone: 'success'
                });
            } else {
                showToast('Installation was cancelled', {
                    detail: 'You can use Install Geo Go again when the Android installer becomes available.'
                });
            }
            return accepted;
        } catch (error) {
            console.warn('Unable to open the PWA install prompt:', error);
            showToast('The Android installer could not open', {
                detail: 'Refresh this page, then tap Install Geo Go again.'
            });
            return false;
        } finally {
            installPromptInProgress = false;
            notifyPWAInstallStateChanged();
        }
    }

    const platform = getInstallPlatform(navigator);
    if (platform === 'ios') {
        showIOSPWAInstallGuide();
    } else if (platform === 'android') {
        showToast('The Android installer is not ready yet', {
            detail: window.isSecureContext
                ? 'Wait a moment and try again, or use your browser menu and choose Install app.'
                : 'Open Geo Go from its secure HTTPS address, then tap Install Geo Go again.'
        });
    } else {
        showToast('Open your browser menu to install', {
            detail: 'Choose “Install app” or “Add to Home Screen”. Installation requires HTTPS or localhost.'
        });
    }
    return false;
};

window.closeIOSPWAModal = () => {
    const modal = document.getElementById('ios-pwa-modal');
    const content = document.getElementById('ios-pwa-modal-content');
    if (!modal || modal.getAttribute('aria-hidden') === 'true') return;

    modal.classList.add('opacity-0', 'pointer-events-none');
    content?.classList.remove('translate-y-0');
    content?.classList.add('translate-y-10');
    if (iosInstallGuideKeydownHandler) document.removeEventListener('keydown', iosInstallGuideKeydownHandler);
    if (iosInstallGuideBackdropHandler) modal.removeEventListener('click', iosInstallGuideBackdropHandler);
    iosInstallGuideKeydownHandler = null;
    iosInstallGuideBackdropHandler = null;

    iosInstallGuideCloseTimer = setTimeout(() => {
        modal.classList.add('hidden');
        modal.setAttribute('aria-hidden', 'true');
        iosInstallGuideCloseTimer = null;
        iosInstallGuideOpener?.focus?.();
        iosInstallGuideOpener = null;
    }, 300);
};

window.leaveCloudRoomPrompt = () => {
    if (state.syncMode !== 'CLOUD') return;
    const hostClosing = state.isAdmin;
    showConfirmModal(
        hostClosing ? 'Close this cloud room?' : 'Leave this cloud room?',
        hostClosing
            ? 'All cloud members will be disconnected. Nearby sharing stays active until you stop it separately.'
            : 'You will stop receiving cloud updates and need a new invitation to rejoin. Nearby sharing stays unchanged.',
        () => hostClosing ? closeCloudRoom() : leaveCloudRoom(),
        null,
        { confirmLabel: hostClosing ? 'Close cloud' : 'Leave cloud', destructive: true }
    );
};

window.leaveLocalRoomPrompt = () => {
    if (!state.localSharingActive) return;
    const hostClosing = state.localRole === 'host';
    showConfirmModal(
        hostClosing ? 'Stop nearby sharing?' : 'Leave nearby sharing?',
        hostClosing
            ? 'Nearby members will disconnect. The cloud room and its cart stay active.'
            : 'This device will disconnect from the nearby relay. Your cloud membership, if any, stays active.',
        () => leaveLocalRoom(),
        null,
        { confirmLabel: hostClosing ? 'Stop nearby' : 'Leave nearby', destructive: true }
    );
};

window.leaveCurrentRoomPrompt = () => {
    if (state.syncMode === 'CLOUD') window.leaveCloudRoomPrompt();
    else window.leaveLocalRoomPrompt();
};

window.removeCloudMemberPrompt = (email) => {
    showConfirmModal(
        'Remove room member?',
        `${email} will immediately lose access to this shared list.`,
        () => removeCloudMember(email),
        null,
        { confirmLabel: 'Remove member', destructive: true }
    );
};

window.addEventListener('local-cloud-room-available', event => {
    const { roomId, adminName } = event.detail || {};
    if (!roomId || !state.globalUserContext.email) {
        showToast('The host moved this list to the cloud', {
            detail: 'Sign in with Google, then ask the host to add your email.'
        });
        return;
    }
    showConfirmModal(
        'Move to family cloud?',
        `${adminName || 'The host'} upgraded this local room. Join the cloud room to keep receiving updates from anywhere?`,
        () => joinCloudRoom(roomId, adminName),
        () => showToast('You are still in the local room for now.'),
        { confirmLabel: 'Join cloud room' }
    );
});

// Mount the first route only after every global action bridge is available.
// This removes the startup frame where Map controls existed without handlers.
initRouter();
