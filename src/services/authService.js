import { auth, provider } from '../config/firebase.js';
import { signInWithPopup, onAuthStateChanged, signOut } from 'firebase/auth';
import { updateAuthUI, showAuthError } from '../ui/authUI.js';
import { setShoppingPresence as setLocalShoppingPresence, setUser, state } from '../core/stateStore.js';
import { disconnectCloudRoom, restoreCloudRoomSession, watchForCloudInvites, ensurePersonalCloudRoom } from './dbService.js';

export const initAuth = async () => {
    try {
        if (typeof auth.authStateReady === 'function') await auth.authStateReady();
    } catch(e) { 
        console.warn('Authentication state could not be restored:', e);
    }
};

export const loginWithGoogle = async () => {
    try {
        if (state.shoppingActive && typeof window.setShoppingPresence === 'function') {
            await window.setShoppingPresence(false, { silent: true });
        }
        const result = await signInWithPopup(auth, provider);
        handleUserUpdate(result.user);
    } catch (error) {
        console.error("Authentication Error:", error);
        showAuthError(error, window.location);
    }
};

export const logoutGoogle = async () => {
    try {
        if (state.shoppingActive && typeof window.setShoppingPresence === 'function') {
            await window.setShoppingPresence(false, { silent: true });
        }
        await signOut(auth);
    } catch (error) { 
        console.error("Logout Error", error); 
    }
};

onAuthStateChanged(auth, (user) => {
    handleUserUpdate(user);
});

async function handleUserUpdate(user) {
    const previousEmail = String(state.globalUserContext.email || '').trim().toLowerCase();
    const nextEmail = user && !user.isAnonymous
        ? String(user.email || '').trim().toLowerCase()
        : '';
    // Account-scoped room caches must be detached before the new identity can
    // restore its own session; the visible list is cleared to avoid data bleed.
    if (previousEmail && previousEmail !== nextEmail) {
        if (state.shoppingActive) {
            const stoppedAt = Math.max(Date.now(), Number(state.shoppingUpdatedAt || 0) + 1);
            if (typeof window.setShoppingPresence === 'function') {
                await window.setShoppingPresence(false, { silent: true });
            } else {
                setLocalShoppingPresence(false, { at: stoppedAt });
            }
        }
        window.resetShoppingPresenceRuntime?.();
        disconnectCloudRoom({ preserveSession: true, keepList: false });
    }
    setUser(user);
    updateAuthUI(user);
    if (user && !user.isAnonymous) {
        watchForCloudInvites(state.globalUserContext.email);
        const restored = await restoreCloudRoomSession();
        if (!restored) {
            await ensurePersonalCloudRoom();
        }
    } else {
        watchForCloudInvites('');
        disconnectCloudRoom({ preserveSession: true, keepList: false });
    }
}
