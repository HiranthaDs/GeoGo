import { initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, GoogleAuthProvider } from 'firebase/auth';
import { connectFirestoreEmulator, getFirestore } from 'firebase/firestore';

const firebaseConfig = {
    apiKey: "AIzaSyBM9Q2JzjLYBaM3wv4xOO3MRft0BOsh4Zg",
    authDomain: "geo-fencing-cb789.firebaseapp.com",
    projectId: "geo-fencing-cb789",
    storageBucket: "geo-fencing-cb789.firebasestorage.app",
    messagingSenderId: "556019220920",
    appId: "1:556019220920:web:0ac5335a2be322fbbe8f4d",
    measurementId: "G-FY2MGMHT6Z"
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const provider = new GoogleAuthProvider();

// Browser integration tests exercise the same publisher/listener/UI pipeline as
// the real app, but must never touch the production Firebase project. The hook
// is deliberately development-only and has no effect in a production build.
const emulatorConfig = import.meta.env.DEV
    && typeof window !== 'undefined'
    && window.__GEO_GO_FIREBASE_EMULATORS__;
if (emulatorConfig) {
    const host = String(emulatorConfig.host || '127.0.0.1');
    const firestorePort = Number(emulatorConfig.firestorePort || 8080);
    const authPort = Number(emulatorConfig.authPort || 9099);
    connectFirestoreEmulator(db, host, firestorePort);
    connectAuthEmulator(auth, `http://${host}:${authPort}`, { disableWarnings: true });
}
