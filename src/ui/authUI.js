import { showToast } from './notificationsUI.js';

export function updateAuthUI(user) {
    // Route views are replaced wholesale, so only update auth targets mounted now.
    const navAvatar = document.getElementById('nav-user-avatar');
    const dashboardGreeting = document.getElementById('dashboard-greeting');
    const networkLoginBtn = document.getElementById('network-login-btn');

    if (user && !user.isAnonymous) {
        const firstName = (user.displayName || user.email.split('@')[0] || 'Family Member').split(' ')[0];
        
        if (dashboardGreeting) {
            dashboardGreeting.innerText = `Hello, ${firstName}.`;
        }

        if (navAvatar) {
            navAvatar.src = user.photoURL || new URL('./assets/app-icon.png', document.baseURI).href;
            navAvatar.alt = user.photoURL ? `${firstName}'s Google profile photo` : 'Geo Go profile';
        }

        if (networkLoginBtn) {
            networkLoginBtn.classList.add('hidden');
        }
    } else {
        if (dashboardGreeting) {
            dashboardGreeting.innerText = `Hello there.`;
        }
        
        if (networkLoginBtn) {
            networkLoginBtn.classList.remove('hidden');
        }
        
        // Never leave a previous account's photo visible after sign-out.
        if (navAvatar) {
            navAvatar.src = new URL('./assets/app-icon.png', document.baseURI).href;
            navAvatar.alt = 'Geo Go profile';
        }
    }
}

export function showAuthError(error, location) {
    // Separate local-file hosting from Firebase's hosted-domain allowlist failure.
    if (error.code === 'auth/unauthorized-domain') {
        if (location.protocol === 'file:') {
            showToast('Google sign-in needs Geo Go to be opened from localhost or a hosted website.');
        } else {
            const currentDomain = location.hostname || "this page's domain";
            showToast(`Google sign-in is not enabled for ${currentDomain}. Add it to Firebase authorized domains.`);
        }
    } else {
        showToast(error?.message || 'Sign-in failed. Please try again.');
    }
}
