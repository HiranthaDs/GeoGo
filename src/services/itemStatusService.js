import {
    clearGroceryItemNotFound,
    markGroceryItemNotFound,
    state
} from '../core/stateStore.js';
import { getRadarSnapshot } from '../core/geofenceEngine.js';
import { saveItemsToCloud } from './dbService.js';
import {
    broadcastLocalList,
    saveToLocalStorage,
    sendItemStatusToHost
} from './peerService.js';
import { showToast } from '../ui/notificationsUI.js';
import { recordRoomActivity } from './historyService.js';
import { getCurrentDeviceContext } from '../core/deviceIdentity.js';

export async function setItemNotFoundStatus(id, notFound) {
    const item = state.groceryItems.find(candidate => String(candidate.id) === String(id));
    if (!item || item.completed) return false;

    const now = Date.now();
    const eventId = `${notFound ? 'not-found' : 'restored'}-${item.id}-${now}`;
    const details = {
        by: state.globalUserContext.name || 'Family Member',
        at: now,
        storeName: notFound ? (getRadarSnapshot().selectedStore?.name || '') : '',
        eventId,
        actorName: state.globalUserContext.name,
        actorEmail: state.globalUserContext.email,
        actorPhoto: state.globalUserContext.photo,
        ...getCurrentDeviceContext()
    };

    if (state.syncMode === 'LOCAL' && !state.isAdmin) {
        // A member changes its optimistic list only after the mutation is safely
        // accepted into the host-bound outbox.
        const sent = sendItemStatusToHost(id, notFound, details);
        if (!sent) return false;
    }

    if (!notFound) {
        const cartStatusFilter = document.getElementById('cart-status-filter');
        if (cartStatusFilter?.value === 'not_found') cartStatusFilter.value = 'all';
    }

    const changed = notFound
        ? markGroceryItemNotFound(id, details)
        : clearGroceryItemNotFound(id, details);
    if (!changed) return false;

    if (state.syncMode === 'CLOUD') {
        await saveItemsToCloud(state.groceryItems);
    } else if (state.syncMode === 'LOCAL' && state.isAdmin) {
        // The nearby host attempts local persistence, then publishes its current snapshot.
        saveToLocalStorage();
        broadcastLocalList();
    } else if (state.syncMode === 'NONE') {
        saveToLocalStorage();
    }

    await recordRoomActivity(notFound ? 'not_found' : 'restored', {
        ...details,
        itemId: item.id,
        itemName: item.name
    });

    window.dispatchEvent(new CustomEvent('item-availability-changed', {
        detail: { id: item.id, notFound }
    }));
    if (!notFound) {
        const restoredRow = document.querySelector(`[data-cart-item-id="${CSS.escape(String(item.id))}"]`);
        if (restoredRow) {
            void restoredRow.offsetWidth;
            restoredRow.classList.add('cart-item-restored');
            setTimeout(() => restoredRow.classList.remove('cart-item-restored'), 1600);
        }
    }

    showToast(notFound ? `${item.name} marked Cannot find` : `${item.name} is back on the list`, {
        detail: notFound
            ? (details.storeName
                ? `Everyone in the room can see it was not found at ${details.storeName}.`
                : 'Everyone in the room can see the updated item status.')
            : 'The Cannot find tag was removed.',
        tone: 'success'
    });
    return true;
}
