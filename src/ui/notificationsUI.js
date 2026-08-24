import { getStoreKey } from '../core/radarUtils.js';
import { drawRoute } from './mapUI.js';

let toastTimer = null;
let discoveryTimer = null;
let attentionAudioContext = null;
let inviteOpener = null;
let inviteKeydownHandler = null;
let inviteBackdropHandler = null;

export function showToast(message, options = {}) {
    const container = document.getElementById('toast-container');
    const messageElement = document.getElementById('toast-message');
    const detailElement = document.getElementById('toast-detail');
    const iconElement = document.getElementById('toast-icon');
    if (!container || !messageElement) return;

    messageElement.textContent = String(message || '');
    if (detailElement) {
        detailElement.textContent = String(options.detail || '');
        detailElement.classList.toggle('hidden', !options.detail);
    }
    if (iconElement) {
        iconElement.textContent = options.tone === 'success' ? 'check_circle' : 'info';
        iconElement.dataset.iconRendered = 'false';
    }
    container.classList.remove('opacity-0', 'modal-enter', 'translate-y-2');
    // One shared toast is reused; the latest message owns its dismissal deadline.
    clearTimeout(toastTimer);
    const duration = options.detail ? 5200 : 3800;
    toastTimer = setTimeout(() => container.classList.add('opacity-0', 'modal-enter', 'translate-y-2'), duration);
}

export async function prepareNotificationAttention() {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return false;

    try {
        attentionAudioContext ||= new AudioContextClass();
        if (attentionAudioContext.state === 'suspended') {
            await attentionAudioContext.resume();
        }

        // Prime mobile audio during the GPS button gesture without making a sound.
        const oscillator = attentionAudioContext.createOscillator();
        const gain = attentionAudioContext.createGain();
        gain.gain.value = 0.00001;
        oscillator.connect(gain);
        gain.connect(attentionAudioContext.destination);
        oscillator.start();
        oscillator.stop(attentionAudioContext.currentTime + 0.01);
        return true;
    } catch (error) {
        console.warn('Unable to prepare notification sound:', error);
        return false;
    }
}

function playNotificationChime() {
    if (!attentionAudioContext || attentionAudioContext.state !== 'running') return false;

    try {
        const now = attentionAudioContext.currentTime;
        const oscillator = attentionAudioContext.createOscillator();
        const gain = attentionAudioContext.createGain();
        oscillator.type = 'sine';
        oscillator.frequency.setValueAtTime(740, now);
        oscillator.frequency.setValueAtTime(980, now + 0.16);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(0.16, now + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);
        oscillator.connect(gain);
        gain.connect(attentionAudioContext.destination);
        oscillator.start(now);
        oscillator.stop(now + 0.45);
        return true;
    } catch (error) {
        console.warn('Unable to play notification sound:', error);
        return false;
    }
}

export function showShopDiscoveryAlert(store, additionalShopCount = 0, onChoose) {
    const alert = document.getElementById('shop-discovery-alert');
    const title = document.getElementById('shop-discovery-title');
    const body = document.getElementById('shop-discovery-body');
    const chooseButton = document.getElementById('shop-discovery-choose');
    const dismissButton = document.getElementById('shop-discovery-dismiss');
    if (!alert || !title || !body || !chooseButton || !dismissButton || !store) return false;

    const storeName = String(store.name || 'Nearby shop');
    const itemNames = (store.buyableItems || [])
        .map(item => String(item?.name || '').trim())
        .filter(Boolean);
    const shownItems = itemNames.slice(0, 2);
    const remainingItems = Math.max(0, itemNames.length - shownItems.length);
    const itemsText = shownItems.length
        ? `${shownItems.join(', ')}${remainingItems ? ` +${remainingItems}` : ''}`
        : 'List matches available';
    const moreShopsText = additionalShopCount > 0
        ? ` · +${additionalShopCount} shop${additionalShopCount === 1 ? '' : 's'}`
        : '';

    title.textContent = `Shop found: ${storeName}`;
    body.textContent = `${Math.round(Number(store.distance) || 0)} m · ${itemsText}${moreShopsText}`;

    const close = () => {
        alert.classList.add('opacity-0', 'pointer-events-none');
        alert.classList.remove('opacity-100');
    };
    chooseButton.onclick = () => {
        close();
        if (typeof onChoose === 'function') onChoose(store);
    };
    dismissButton.onclick = close;

    clearTimeout(discoveryTimer);
    alert.classList.remove('opacity-0', 'pointer-events-none');
    alert.classList.add('opacity-100');
    discoveryTimer = setTimeout(close, 7000);

    playNotificationChime();
    if (navigator.vibrate) navigator.vibrate([180, 80, 260]);
    return true;
}

export function showInviteModal() {
    const modal = document.getElementById('invite-modal');
    const content = document.getElementById('invite-modal-content');
    const input = document.getElementById('invite-email-input');
    const nameInput = document.getElementById('invite-name-input');
    if (!modal || !content) return false;
    if (!modal.classList.contains('hidden')) {
        input?.focus();
        return true;
    }

    // Preserve focus across the modal lifecycle for keyboard users.
    inviteOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (input) input.value = '';
    if (nameInput) nameInput.value = '';
    modal.classList.remove('hidden', 'modal-enter');
    modal.classList.add('modal-enter-active');
    modal.setAttribute('aria-hidden', 'false');
    inviteKeydownHandler = event => {
        if (event.key === 'Escape') closeInviteModal();
    };
    inviteBackdropHandler = event => {
        if (event.target === modal) closeInviteModal();
    };
    document.addEventListener('keydown', inviteKeydownHandler);
    modal.addEventListener('click', inviteBackdropHandler);
    setTimeout(() => {
        content.classList.add('modal-scale-active');
        input?.focus();
    }, 10);
    return true;
}

export function closeInviteModal() {
    const modal = document.getElementById('invite-modal');
    const content = document.getElementById('invite-modal-content');
    modal?.classList.add('hidden');
    modal?.setAttribute('aria-hidden', 'true');
    content?.classList.remove('modal-scale-active');
    if (inviteKeydownHandler) document.removeEventListener('keydown', inviteKeydownHandler);
    if (inviteBackdropHandler) modal?.removeEventListener('click', inviteBackdropHandler);
    inviteKeydownHandler = null;
    inviteBackdropHandler = null;
    inviteOpener?.focus?.();
    inviteOpener = null;
}

export function showConfirmModal(title, message, onConfirm, onCancel, options = {}) {
    const modal = document.getElementById('confirm-modal');
    const content = document.getElementById('confirm-modal-content');
    const actions = document.getElementById('confirm-modal-actions');
    const okButton = document.getElementById('confirm-modal-ok');
    const cancelButton = document.getElementById('confirm-modal-cancel');
    const alternateButton = document.getElementById('confirm-modal-alternate');
    const titleElement = document.getElementById('confirm-modal-title');
    const messageElement = document.getElementById('confirm-modal-message');
    if (!modal || !content || !actions || !okButton || !cancelButton || !alternateButton || !titleElement || !messageElement) return false;

    titleElement.textContent = title;
    messageElement.textContent = message;
    // The modal is reused globally; cloning guarantees callbacks from prior uses are gone.
    const newOkButton = okButton.cloneNode(true);
    const newCancelButton = cancelButton.cloneNode(true);
    const newAlternateButton = alternateButton.cloneNode(true);
    okButton.replaceWith(newOkButton);
    cancelButton.replaceWith(newCancelButton);
    alternateButton.replaceWith(newAlternateButton);
    const hasAlternate = Boolean(options.alternateLabel && typeof options.onAlternate === 'function');
    const setButtonContent = (button, label, iconName = '') => {
        const labelElement = document.createElement('span');
        labelElement.textContent = label;
        if (!iconName) {
            button.replaceChildren(labelElement);
            return;
        }
        const iconElement = document.createElement('span');
        iconElement.className = 'material-symbols-outlined text-[19px]';
        iconElement.setAttribute('aria-hidden', 'true');
        iconElement.textContent = iconName;
        button.replaceChildren(iconElement, labelElement);
    };

    actions.dataset.hasAlternate = String(hasAlternate);
    content.dataset.hasAlternate = String(hasAlternate);
    setButtonContent(newCancelButton, options.cancelLabel || 'Cancel', hasAlternate ? 'close' : '');
    setButtonContent(
        newOkButton,
        options.confirmLabel || 'Confirm',
        options.confirmIcon || (options.destructive === true ? 'delete' : 'check_circle')
    );
    setButtonContent(
        newAlternateButton,
        options.alternateLabel || 'Alternative',
        options.alternateIcon || 'search_off'
    );
    newOkButton.classList.toggle('!bg-error', options.destructive === true);
    newAlternateButton.classList.toggle('hidden', !hasAlternate);

    const close = () => {
        content.classList.replace('scale-100', 'scale-95');
        modal.setAttribute('aria-hidden', 'true');
        setTimeout(() => modal.classList.add('opacity-0', 'pointer-events-none'), 300);
        document.removeEventListener('keydown', handleKeydown);
    };
    const handleKeydown = event => {
        if (event.key === 'Escape') newCancelButton.click();
    };

    modal.setAttribute('aria-hidden', 'false');
    modal.classList.remove('opacity-0', 'pointer-events-none');
    setTimeout(() => {
        content.classList.replace('scale-95', 'scale-100');
        newCancelButton.focus();
    }, 10);
    document.addEventListener('keydown', handleKeydown);
    newOkButton.onclick = () => { close(); if (onConfirm) onConfirm(); };
    newAlternateButton.onclick = () => { close(); if (hasAlternate) options.onAlternate(); };
    newCancelButton.onclick = () => { close(); if (onCancel) onCancel(); };
    return true;
}

export function showProximityModal(storeName, userLat, userLng, storeLat, storeLng, buyableItems = []) {
    const modal = document.getElementById('proximity-modal');
    const content = document.getElementById('proximity-modal-content');
    const title = document.getElementById('proximity-modal-title');
    const itemsList = document.getElementById('proximity-modal-items');
    const dismissButton = document.getElementById('proximity-modal-dismiss');
    const mapButton = document.getElementById('proximity-modal-open-map');
    if (!modal || !content || !dismissButton || !mapButton) return false;

    if (title) title.textContent = storeName || 'Nearby shop';
    if (itemsList) {
        itemsList.replaceChildren();
        buyableItems.forEach(item => {
            const row = document.createElement('li');
            const icon = document.createElement('span');
            const name = document.createElement('span');
            row.className = 'flex items-center gap-2 p-2 bg-surface rounded-lg border border-outline-variant/20';
            icon.className = 'material-symbols-outlined text-primary text-[18px]';
            name.className = 'font-body-md text-on-surface';
            icon.textContent = 'shopping_cart';
            name.textContent = item?.name || 'Shopping item';
            row.append(icon, name);
            itemsList.appendChild(row);
        });
        itemsList.classList.toggle('hidden', buyableItems.length === 0);
    }

    playNotificationChime();
    if (navigator.vibrate) navigator.vibrate([400, 200, 400, 200]);

    const close = () => {
        content.classList.replace('translate-y-0', 'translate-y-10');
        modal.setAttribute('aria-hidden', 'true');
        setTimeout(() => modal.classList.add('opacity-0', 'pointer-events-none'), 300);
        document.removeEventListener('keydown', handleKeydown);
    };
    const handleKeydown = event => {
        if (event.key === 'Escape') dismissButton.click();
    };

    dismissButton.onclick = close;
    mapButton.onclick = () => {
        close();
        // Route state persists while the shared map container moves to the Map view.
        window.location.hash = '#map';
        if ([userLat, userLng, storeLat, storeLng].every(value => value !== undefined)) {
            drawRoute(userLat, userLng, storeLat, storeLng, {
                storeName: storeName || 'Nearby shop'
            });
        }
    };

    modal.setAttribute('aria-hidden', 'false');
    modal.classList.remove('opacity-0', 'pointer-events-none');
    setTimeout(() => {
        content.classList.replace('translate-y-10', 'translate-y-0');
        dismissButton.focus();
    }, 10);
    document.addEventListener('keydown', handleKeydown);
    return true;
}

export function showStoreSelectorModal(stores, onSelect, { selectedStoreId = null } = {}) {
    const modal = document.getElementById('store-selector-modal');
    const content = document.getElementById('store-selector-modal-content');
    const list = document.getElementById('store-selector-list');
    const dismissButton = document.getElementById('store-selector-dismiss');
    if (!modal || !content || !list || !dismissButton) {
        if (onSelect) onSelect(null);
        return false;
    }

    list.replaceChildren();
    stores.forEach((store, index) => {
        const row = document.createElement('li');
        const info = document.createElement('div');
        const name = document.createElement('span');
        const details = document.createElement('span');
        const action = document.createElement('div');
        const actionIcon = document.createElement('span');
        const selected = getStoreKey(store) === selectedStoreId;

        row.className = `store-option min-h-11 rounded-2xl p-4 cursor-pointer transition-all active:scale-[0.98] flex justify-between items-center ${selected ? 'bg-primary-fixed' : 'bg-surface-container-low hover:bg-primary-fixed/55'}`;
        row.dataset.index = String(index);
        row.tabIndex = 0;
        row.setAttribute('role', 'button');
        row.setAttribute('aria-pressed', String(Boolean(selected)));
        row.setAttribute('aria-label', `Select ${store.name || 'nearby shop'}, ${Math.round(store.distance)} meters away`);
        info.className = 'flex flex-col min-w-0';
        name.className = 'font-headline-sm text-[16px] text-on-surface font-semibold leading-tight truncate';
        details.className = 'font-label-md text-slate-text mt-1';
        action.className = `w-11 h-11 rounded-full flex items-center justify-center shrink-0 ${selected ? 'bg-primary text-white' : 'bg-primary/10 text-primary'}`;
        actionIcon.className = 'material-symbols-outlined text-[18px]';
        name.textContent = store.name || 'Unknown Store';
        details.textContent = `${Math.round(store.distance)}m away · ${store.buyableCount || 0} matching items${selected ? ' · Selected' : ''}`;
        actionIcon.textContent = selected ? 'check' : 'directions';
        info.append(name, details);
        action.appendChild(actionIcon);
        row.append(info, action);
        list.appendChild(row);
    });

    // Selection, Escape, and dismissal can race during the closing transition.
    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        content.classList.replace('translate-y-0', 'translate-y-10');
        modal.setAttribute('aria-hidden', 'true');
        setTimeout(() => modal.classList.add('opacity-0', 'pointer-events-none'), 300);
        document.removeEventListener('keydown', handleKeydown);
    };
    const dismiss = () => {
        close();
        if (onSelect) onSelect(null);
    };
    const handleKeydown = event => {
        if (event.key === 'Escape') dismiss();
    };

    list.querySelectorAll('.store-option').forEach(option => {
        const selectOption = () => {
            const index = Number(option.dataset.index);
            close();
            if (onSelect) onSelect(stores[index]);
        };
        option.onclick = selectOption;
        option.onkeydown = event => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                selectOption();
            }
        };
    });

    dismissButton.onclick = dismiss;
    modal.setAttribute('aria-hidden', 'false');
    modal.classList.remove('opacity-0', 'pointer-events-none');
    setTimeout(() => {
        content.classList.replace('translate-y-10', 'translate-y-0');
        list.querySelector('.store-option')?.focus();
    }, 10);
    document.addEventListener('keydown', handleKeydown);
    return true;
}
