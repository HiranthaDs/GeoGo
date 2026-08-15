import { showToast } from './notificationsUI.js';

export function updateAuthUI(user) {
    // 1. Update top nav avatar
    const navAvatar = document.getElementById('nav-user-avatar');
    
    // 2. Update dashboard greeting (if it currently exists in the DOM)
    const dashboardGreeting = document.getElementById('dashboard-greeting');
    
    // 3. Update network login button (if it currently exists in the DOM)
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
        
        // Reset avatar to default placeholder if desired, though navAvatar usually handles onerror
        if (navAvatar) {
            navAvatar.src = new URL('./assets/app-icon.png', document.baseURI).href;
            navAvatar.alt = 'Geo Go profile';
        }
    }
}

export function showAuthError(error, location) {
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
