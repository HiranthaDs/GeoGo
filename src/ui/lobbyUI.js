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
    if (!container) return; // Might not exist if we haven't ported it to SPA properly, but we can leave it safe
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
    // Update the network tab PIN if it exists
    const networkPin = document.getElementById('network-current-pin');
    if (networkPin) {
        networkPin.innerText = pinOrText;
    }
    
    // Update mode badge if it's cloud or local
    const modeBadge = document.getElementById('network-mode-badge');
    if (modeBadge) {
        if (pinOrText === "Cloud Sync") {
            modeBadge.innerText = 'CLOUD';
        } else {
            modeBadge.innerText = 'LOCAL';
        }
    }
}
