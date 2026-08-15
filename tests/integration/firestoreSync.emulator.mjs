import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import {
    assertFails,
    assertSucceeds,
    initializeTestEnvironment
} from '@firebase/rules-unit-testing';
import {
    collection,
    doc,
    getDoc,
    getDocs,
    onSnapshot,
    serverTimestamp,
    setLogLevel,
    setDoc
} from 'firebase/firestore';

import { applyShoppingDevicePresence } from '../../src/core/presenceUtils.js';

const APP_ID = 'geogo-emulator';
const HOST_UID = 'host-user';
const HOST_EMAIL = 'host@example.test';
const MEMBER_UID = 'member-user';
const MEMBER_EMAIL = 'member@example.test';
const OUTSIDER_UID = 'outsider-user';
const OUTSIDER_EMAIL = 'outsider@example.test';
const ROOM_ID = HOST_UID;
const PURCHASE_ID = 'purchase-shared-milk';

const roomPath = `artifacts/${APP_ID}/public/data/radar_rooms/${ROOM_ID}`;
const analyticsPath = `${roomPath}/analytics`;
const memberStatesPath = `${roomPath}/memberStates`;

let testEnvironment;
let hostDb;
let memberDb;
let outsiderDb;

function firestoreEmulatorConnection() {
    const address = process.env.FIRESTORE_EMULATOR_HOST;
    if (!address) {
        throw new Error(
            'FIRESTORE_EMULATOR_HOST is missing. Run this suite with `npm run test:emulator`.'
        );
    }

    const separator = address.lastIndexOf(':');
    const host = address.slice(0, separator).replace(/^\[|\]$/g, '');
    const port = Number(address.slice(separator + 1));
    if (!host || !Number.isInteger(port)) {
        throw new Error(`Invalid FIRESTORE_EMULATOR_HOST: ${address}`);
    }
    return { host, port };
}

function authenticatedDb(uid, email) {
    return testEnvironment.authenticatedContext(uid, {
        email,
        email_verified: true
    }).firestore();
}

function watchForDocument(db, path, predicate, description, timeoutMs = 30_000) {
    let markReady;
    let markReadyFailed;
    let readySettled = false;
    const ready = new Promise((resolve, reject) => {
        markReady = resolve;
        markReadyFailed = reject;
    });

    const result = new Promise((resolve, reject) => {
        let unsubscribe = () => {};
        const timer = setTimeout(() => {
            unsubscribe();
            const error = new Error(`Timed out waiting for ${description}`);
            if (!readySettled) {
                readySettled = true;
                markReadyFailed(error);
            }
            reject(error);
        }, timeoutMs);

        unsubscribe = onSnapshot(doc(db, path), snapshot => {
            if (!readySettled) {
                readySettled = true;
                markReady();
            }
            if (!snapshot.exists()) return;
            const data = snapshot.data();
            if (!predicate(data)) return;
            clearTimeout(timer);
            unsubscribe();
            resolve(data);
        }, error => {
            clearTimeout(timer);
            unsubscribe();
            if (!readySettled) {
                readySettled = true;
                markReadyFailed(error);
            }
            reject(error);
        });
    });

    return { ready, result };
}

before(async () => {
    setLogLevel('silent');
    const { host, port } = firestoreEmulatorConnection();
    testEnvironment = await initializeTestEnvironment({
        projectId: process.env.GCLOUD_PROJECT || 'geo-fencing-cb789',
        firestore: {
            host,
            port,
            rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8')
        }
    });
    await testEnvironment.clearFirestore();

    await testEnvironment.withSecurityRulesDisabled(async context => {
        await setDoc(doc(context.firestore(), roomPath), {
            adminEmail: HOST_EMAIL,
            adminName: 'Room Host',
            adminPhoto: null,
            allowedEmails: [HOST_EMAIL, MEMBER_EMAIL],
            allowedMembers: [
                {
                    id: HOST_UID,
                    email: HOST_EMAIL,
                    name: 'Room Host',
                    role: 'Host',
                    status: 'active'
                },
                {
                    id: MEMBER_UID,
                    email: MEMBER_EMAIL,
                    name: 'Room Member',
                    role: 'Member',
                    status: 'active'
                }
            ],
            items: [],
            deletedItemIds: [],
            revision: 1,
            updatedAt: Date.now()
        });
    });

    hostDb = authenticatedDb(HOST_UID, HOST_EMAIL);
    memberDb = authenticatedDb(MEMBER_UID, MEMBER_EMAIL);
    outsiderDb = authenticatedDb(OUTSIDER_UID, OUTSIDER_EMAIL);
});

after(async () => {
    await testEnvironment?.cleanup();
});

test('room analytics and shopping presence synchronize across authenticated members', async () => {
    const purchasePath = `${analyticsPath}/${PURCHASE_ID}`;
    const purchase = {
        purchaseId: PURCHASE_ID,
        name: 'Milk',
        categoryId: 'dairy',
        boughtBy: 'Room Member',
        boughtByEmail: MEMBER_EMAIL,
        boughtByPhoto: null,
        boughtAt: Date.now(),
        deviceId: 'opaque-client-id',
        deviceLabel: 'Android phone',
        recordedByEmail: MEMBER_EMAIL
    };

    // Subscribe before the write so this verifies the live cross-client channel,
    // not just eventual point reads. The opaque installation ID and the
    // human-readable device type must reach every authorized room member.
    const hostPurchase = watchForDocument(
        hostDb,
        purchasePath,
        data => data.purchaseId === PURCHASE_ID,
        'the host to observe the member purchase'
    );
    const memberPurchase = watchForDocument(
        memberDb,
        purchasePath,
        data => data.purchaseId === PURCHASE_ID,
        'the member to observe their shared purchase'
    );

    await Promise.all([hostPurchase.ready, memberPurchase.ready]);
    await assertSucceeds(setDoc(doc(memberDb, purchasePath), purchase));
    const [hostPurchaseData, memberPurchaseData] = await Promise.all([
        hostPurchase.result,
        memberPurchase.result
    ]);

    assert.equal(hostPurchaseData.boughtByEmail, MEMBER_EMAIL);
    assert.deepEqual(hostPurchaseData, memberPurchaseData);
    assert.equal(Object.hasOwn(hostPurchaseData, 'deviceType'), false);
    assert.equal(hostPurchaseData.deviceLabel, 'Android phone');

    const memberStatePath = `${memberStatesPath}/${MEMBER_UID}`;
    const startedAt = Date.now();
    const hostObservedStart = watchForDocument(
        hostDb,
        memberStatePath,
        data => data.shoppingActive === true
            && data.activeShoppingDevices?.some(device => device.id === 'opaque-client-id'),
        'the host to observe the member starting live radar'
    );

    await hostObservedStart.ready;
    await assertSucceeds(setDoc(doc(memberDb, memberStatePath), {
        id: MEMBER_UID,
        email: MEMBER_EMAIL,
        name: 'Room Member',
        photo: null,
        role: 'Member',
        status: 'active',
        source: 'cloud',
        joinedAt: startedAt,
        lastSeen: startedAt,
        shoppingActive: true,
        shoppingStartedAt: startedAt,
        shoppingUpdatedAt: startedAt,
        shoppingLeaseActive: true,
        shoppingLeaseStartedAt: startedAt,
        shoppingLeaseDeviceIds: ['opaque-client-id'],
        shoppingLeaseUpdatedAt: serverTimestamp(),
        shoppingDevices: [{
            id: 'opaque-client-id',
            label: 'Android phone',
            active: true,
            startedAt,
            updatedAt: startedAt
        }],
        activeShoppingDevices: [{
            id: 'opaque-client-id',
            label: 'Android phone',
            active: true,
            startedAt,
            updatedAt: startedAt
        }]
    }));

    const startedState = await hostObservedStart.result;
    assert.equal(startedState.shoppingStartedAt, startedAt);
    assert.equal(startedState.activeShoppingDevices[0].label, 'Android phone');
    assert.equal(startedState.shoppingLeaseActive, true);
    assert.equal(typeof startedState.shoppingLeaseUpdatedAt?.toMillis, 'function');

    const stoppedAt = startedAt + 1_000;
    const hostObservedStop = watchForDocument(
        hostDb,
        memberStatePath,
        data => data.shoppingActive === false
            && Array.isArray(data.activeShoppingDevices)
            && data.activeShoppingDevices.length === 0,
        'the host to observe the member stopping live radar'
    );

    await hostObservedStop.ready;
    await assertSucceeds(setDoc(doc(memberDb, memberStatePath), {
        shoppingActive: false,
        shoppingStartedAt: null,
        shoppingUpdatedAt: stoppedAt,
        shoppingLeaseActive: false,
        shoppingLeaseStartedAt: null,
        shoppingLeaseDeviceIds: [],
        shoppingLeaseUpdatedAt: serverTimestamp(),
        shoppingDevices: [{
            id: 'opaque-client-id',
            active: false,
            startedAt: null,
            updatedAt: stoppedAt
        }],
        activeShoppingDevices: [],
        lastSeen: stoppedAt
    }, { merge: true }));

    const stoppedState = await hostObservedStop.result;
    assert.equal(stoppedState.shoppingStartedAt, null);
    assert.equal(stoppedState.shoppingDevices[0].active, false);
    assert.equal(stoppedState.shoppingLeaseActive, false);
    assert.equal(typeof stoppedState.shoppingLeaseUpdatedAt?.toMillis, 'function');

    const purchasesVisibleToHost = await assertSucceeds(getDocs(collection(hostDb, analyticsPath)));
    const purchasesVisibleToMember = await assertSucceeds(getDocs(collection(memberDb, analyticsPath)));
    assert.deepEqual(
        purchasesVisibleToHost.docs.map(entry => entry.id),
        purchasesVisibleToMember.docs.map(entry => entry.id)
    );
});

test('a room member observes live-radar start, heartbeat, and every device stop', async () => {
    const hostStatePath = `${memberStatesPath}/${HOST_UID}`;
    const startedAt = Date.now();
    let sharedState = {
        id: HOST_UID,
        email: HOST_EMAIL,
        name: 'Room Host',
        photo: null,
        role: 'Host',
        status: 'active',
        source: 'cloud',
        joinedAt: startedAt,
        lastSeen: startedAt,
        shoppingDevices: []
    };

    const publishPresence = async command => {
        sharedState = applyShoppingDevicePresence(sharedState, command, {
            now: command.updatedAt,
            ttlMs: 5 * 60 * 1_000
        }).member;
        await assertSucceeds(setDoc(doc(hostDb, hostStatePath), sharedState, { merge: true }));
    };

    const memberObservedStart = watchForDocument(
        memberDb,
        hostStatePath,
        data => data.shoppingActive === true
            && data.shoppingStartedAt === startedAt
            && data.activeShoppingDevices?.some(device => (
                device.id === 'host-laptop'
                && device.label === 'Windows computer'
            )),
        'the room member to observe the host starting live radar'
    );
    await memberObservedStart.ready;
    await publishPresence({
        deviceId: 'host-laptop',
        deviceLabel: 'Windows computer',
        active: true,
        startedAt,
        updatedAt: startedAt
    });
    const startedState = await memberObservedStart.result;
    assert.equal(startedState.activeShoppingDevices.length, 1);

    const heartbeatAt = startedAt + 1_000;
    const memberObservedHeartbeat = watchForDocument(
        memberDb,
        hostStatePath,
        data => data.shoppingActive === true
            && data.shoppingStartedAt === startedAt
            && data.shoppingUpdatedAt === heartbeatAt
            && data.activeShoppingDevices?.[0]?.label === 'Windows computer',
        'the room member to observe the live-radar heartbeat'
    );
    await memberObservedHeartbeat.ready;
    await publishPresence({
        deviceId: 'host-laptop',
        active: true,
        updatedAt: heartbeatAt
    });
    const heartbeatState = await memberObservedHeartbeat.result;
    assert.equal(heartbeatState.shoppingStartedAt, startedAt);

    const phoneStartedAt = startedAt + 2_000;
    const memberObservedSecondDevice = watchForDocument(
        memberDb,
        hostStatePath,
        data => data.shoppingActive === true
            && data.activeShoppingDevices?.length === 2
            && data.activeShoppingDevices.some(device => (
                device.id === 'host-phone'
                && device.label === 'Android phone'
            )),
        'the room member to observe a second shopping device'
    );
    await memberObservedSecondDevice.ready;
    await publishPresence({
        deviceId: 'host-phone',
        deviceLabel: 'Android phone',
        active: true,
        startedAt: phoneStartedAt,
        updatedAt: phoneStartedAt
    });
    const twoDeviceState = await memberObservedSecondDevice.result;
    assert.deepEqual(
        twoDeviceState.activeShoppingDevices.map(device => device.label).sort(),
        ['Android phone', 'Windows computer']
    );

    const laptopStoppedAt = startedAt + 3_000;
    const memberObservedFirstStop = watchForDocument(
        memberDb,
        hostStatePath,
        data => data.shoppingActive === true
            && data.activeShoppingDevices?.length === 1
            && data.activeShoppingDevices[0].id === 'host-phone',
        'the room member to remain shopping while the second device is active'
    );
    await memberObservedFirstStop.ready;
    await publishPresence({
        deviceId: 'host-laptop',
        active: false,
        updatedAt: laptopStoppedAt
    });
    const oneDeviceState = await memberObservedFirstStop.result;
    assert.equal(oneDeviceState.activeShoppingDevices[0].label, 'Android phone');

    const phoneStoppedAt = startedAt + 4_000;
    const memberObservedFinalStop = watchForDocument(
        memberDb,
        hostStatePath,
        data => data.shoppingActive === false
            && data.shoppingStartedAt === null
            && Array.isArray(data.activeShoppingDevices)
            && data.activeShoppingDevices.length === 0,
        'the room member to observe the final shopping device stop'
    );
    await memberObservedFinalStop.ready;
    await publishPresence({
        deviceId: 'host-phone',
        active: false,
        updatedAt: phoneStoppedAt
    });
    const stoppedState = await memberObservedFinalStop.result;
    assert.equal(stoppedState.shoppingUpdatedAt, phoneStoppedAt);
});

test('an authenticated outsider cannot inspect or mutate another room', async () => {
    await assertFails(getDoc(doc(outsiderDb, roomPath)));
    await assertFails(getDocs(collection(outsiderDb, analyticsPath)));
    await assertFails(setDoc(doc(outsiderDb, `${analyticsPath}/outsider-purchase`), {
        purchaseId: 'outsider-purchase',
        name: 'Should be denied',
        boughtAt: Date.now(),
        recordedByEmail: OUTSIDER_EMAIL
    }));
    await assertFails(getDocs(collection(outsiderDb, memberStatesPath)));
    await assertFails(setDoc(doc(outsiderDb, `${memberStatesPath}/${OUTSIDER_UID}`), {
        id: OUTSIDER_UID,
        email: OUTSIDER_EMAIL,
        shoppingActive: true
    }));
});
