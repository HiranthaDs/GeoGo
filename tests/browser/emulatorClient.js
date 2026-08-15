import {
    createUserWithEmailAndPassword,
    updateProfile
} from 'firebase/auth';

import { auth } from '../../src/config/firebase.js';
import { state, setUser } from '../../src/core/stateStore.js';
import {
    joinCloudRoom,
    sendCloudInvite,
    upgradeToCloud
} from '../../src/services/dbService.js';

export async function createBrowserTestUser({ email, password, name, photo }) {
    const credential = await createUserWithEmailAndPassword(auth, email, password);
    await updateProfile(credential.user, {
        displayName: name,
        photoURL: photo || null
    });
    // updateProfile does not emit a second auth-state event. Keep this browser's
    // app state identical to the freshly updated emulator account.
    setUser(auth.currentUser);
    return {
        uid: auth.currentUser.uid,
        email: auth.currentUser.email,
        name: auth.currentUser.displayName,
        photo: auth.currentUser.photoURL
    };
}

export async function createRoomAndInvite(memberEmail) {
    if (!await upgradeToCloud()) throw new Error('Host could not create the test room');
    if (!await sendCloudInvite(memberEmail, 'Observer Member')) {
        throw new Error('Host could not invite the observer');
    }
    return state.currentCloudRoomId;
}

export async function joinTestRoom(roomId) {
    if (!await joinCloudRoom(roomId, 'Shopper Host')) {
        throw new Error('Observer could not join the test room');
    }
    return {
        roomId: state.currentCloudRoomId,
        memberCount: state.familyMembers.length
    };
}

export function browserTestState() {
    return {
        uid: state.globalUserContext.uid,
        email: state.globalUserContext.email,
        roomId: state.currentCloudRoomId,
        syncMode: state.syncMode,
        shoppingActive: state.shoppingActive,
        shoppingStartedAt: state.shoppingStartedAt,
        members: state.familyMembers.map(member => ({
            id: member.id,
            email: member.email,
            name: member.name,
            photo: member.photo,
            shoppingActive: member.shoppingActive,
            shoppingStartedAt: member.shoppingStartedAt,
            shoppingUpdatedAt: member.shoppingUpdatedAt
        }))
    };
}
