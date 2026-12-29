import { initializeApp, getApps, getApp, FirebaseApp } from "firebase/app";
import {
  initializeFirestore,
  getFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  Firestore
} from "firebase/firestore";
import { initializeAuth, browserSessionPersistence, getAuth, Auth } from "firebase/auth";
import { getFunctions, Functions } from "firebase/functions";

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY || "AIzaSyBMQYHq8sqI9eiDEqiImNAjiRrCuLJoTMQ",
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || "solarithm-master.firebaseapp.com",
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || "solarithm-master",
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || "solarithm-master.firebasestorage.app",
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || "560851710395",
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID || "1:560851710395:web:14f29e7ab994666870d49e"
};

let app: FirebaseApp;
let db: Firestore;
let auth: Auth;
let functions: Functions;

const functionsRegion = process.env.NEXT_PUBLIC_FIREBASE_FUNCTIONS_REGION;

const firestoreSettings =
  typeof window !== "undefined"
    ? {
        experimentalAutoDetectLongPolling: true,
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
      }
    : {
        experimentalAutoDetectLongPolling: true,
      };

try {
  app = !getApps().length ? initializeApp(firebaseConfig) : getApp();
  db = initializeFirestore(app, firestoreSettings);
} catch {
  app = getApp();
  try {
    db = initializeFirestore(app, {
      experimentalAutoDetectLongPolling: true,
    });
  } catch {
    db = getFirestore(app);
  }
}

try {
  auth = initializeAuth(app, {
    persistence: browserSessionPersistence,
  });
} catch {
  auth = getAuth(app);
}

functions = functionsRegion ? getFunctions(app, functionsRegion) : getFunctions(app);

export { app, db, auth, functions };
