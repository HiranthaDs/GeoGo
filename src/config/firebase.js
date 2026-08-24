import { initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, GoogleAuthProvider } from 'firebase/auth';
import { connectFirestoreEmulator, getFirestore } from 'firebase/firestore';
import { resolveFirebaseConfig } from './firebaseOptions.js';

// A complete VITE_FIREBASE_* set selects another project; when Netlify has no
// overrides, the resolver uses the checked-in public web-client configuration.
const firebaseConfig = resolveFirebaseConfig({
    apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
    storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appId: import.meta.env.VITE_FIREBASE_APP_ID,
    measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID
});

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
