import { joinCloudRoom } from '../services/dbService.js';

export function hideLobby() {
    // In SPA, there is no blocking lobby screen to hide
}

export function updateLocalLobbyStatus(msg, isError) {
    const statusLabel = document.getElementById('lobby-status');
    if (!statusLabel) return;
    statusLabel.innerText = msg;
    statusLabel.classList.remove(
        'bg-error-container', 'text-on-error-container',
        'bg-secondary-container', 'text-on-secondary-fixed-variant'
    );
    if (isError) {
        statusLabel.classList.add('bg-error-container', 'text-on-error-container');
    } else {
        statusLabel.classList.add('bg-secondary-container', 'text-on-secondary-fixed-variant');
    }
    statusLabel.classList.remove('hidden');
}

export function renderCloudInvites(invites) {
    const container = document.getElementById('invites-container');
    // Invite updates may arrive while the Network route is unmounted.
    if (!container) return;
    container.replaceChildren();
    
    invites.forEach(invite => {
        const btn = document.createElement('button');
        const label = document.createElement('span');
        const badge = document.createElement('span');
        btn.className = "spring-btn w-full min-h-11 bg-primary-fixed text-primary font-bold py-3 rounded-2xl text-[14px] flex justify-between items-center gap-3 px-4 hover:bg-primary-container transition-colors";
        label.textContent = `Join ${invite.adminName || 'Family Member'}'s Radar`;
        badge.className = 'bg-primary-fixed text-primary px-2.5 py-1 rounded-full text-[10px] uppercase tracking-wider font-extrabold';
        badge.textContent = 'Accept';
        btn.append(label, badge);
        btn.onclick = () => joinCloudRoom(invite.id, invite.adminName);
        container.appendChild(btn);
    });
}

export function showPinDisplay(pinOrText, hideUpgradeBtn = false) {
    // Sharing services can publish state independently of the mounted route.
    const networkPin = document.getElementById('network-current-pin');
    if (networkPin) {
        networkPin.innerText = pinOrText;
    }
    
    const modeBadge = document.getElementById('network-mode-badge');
    if (modeBadge) {
        if (pinOrText === "Cloud Sync") {
            modeBadge.innerText = 'CLOUD';
        } else {
            modeBadge.innerText = 'LOCAL';
        }
    }
}
