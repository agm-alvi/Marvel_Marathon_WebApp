// Everything that talks to Firebase. Each user has one document, users/{uid}, holding their profile and
// a map of title id to "Watched" or "In progress". Titles missing from the map are not watched.
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  EmailAuthProvider, GoogleAuthProvider, createUserWithEmailAndPassword, getAuth, onAuthStateChanged,
  reauthenticateWithCredential, sendPasswordResetEmail, signInWithEmailAndPassword, signInWithPopup, signOut,
  updatePassword, updateProfile,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  collection, deleteField, doc, getDoc, getDocs, initializeFirestore, onSnapshot, persistentLocalCache,
  persistentMultipleTabManager, serverTimestamp, setDoc, updateDoc,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

export const isConfigured = Boolean(firebaseConfig.apiKey && firebaseConfig.projectId);

let auth;
let db;
let newName = ""; // Name typed in the sign-up form, used when the new user's document is created.

if (isConfigured) {
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  // The local cache keeps changes made offline and sends them later, even after the page is closed.
  db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
}

const userDoc = (uid) => doc(db, "users", uid);

/** Calls back with the signed-in user, or null, now and whenever it changes. */
export function onUser(callback) {
  let latest = 0;
  onAuthStateChanged(auth, async (user) => {
    const turn = ++latest;
    if (!user) return callback(null);
    try {
      const profile = await openProfile(user);
      if (turn === latest) callback(profile);
    } catch (error) {
      if (turn === latest) callback(null, error);
    }
  });
}

async function openProfile(user) {
  let profile = (await getDoc(userDoc(user.uid))).data();
  if (!profile) {
    const name = (newName || user.displayName || user.email.split("@")[0]).slice(0, 40);
    profile = { name, email: user.email, joined: serverTimestamp(), updated: serverTimestamp(), statuses: {} };
    await setDoc(userDoc(user.uid), profile);
  }
  newName = "";
  return {
    uid: user.uid,
    name: profile.name,
    email: user.email,
    hasPassword: user.providerData.some((provider) => provider.providerId === "password"),
    isAdmin: await getDoc(doc(db, "admins", user.uid)).then((admin) => admin.exists(), () => false),
  };
}

export async function register(name, email, password) {
  newName = name;
  try {
    const { user } = await createUserWithEmailAndPassword(auth, email, password);
    await updateProfile(user, { displayName: name });
  } catch (error) {
    newName = "";
    throw error;
  }
}

export const logIn = (email, password) => signInWithEmailAndPassword(auth, email, password);
export const logInWithGoogle = () => signInWithPopup(auth, new GoogleAuthProvider());
export const resetPassword = (email) => sendPasswordResetEmail(auth, email);
export const logOut = () => signOut(auth);

export async function changePassword(current, next) {
  const user = auth.currentUser;
  await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, current));
  await updatePassword(user, next);
}

/**
 * Calls back with the user's statuses now and after every change, including changes from other devices.
 * A change made here shows up at once, and is taken back if the server refuses it. Returns a stop function.
 */
export const watchStatuses = (uid, onChange, onError) =>
  onSnapshot(userDoc(uid), (snapshot) => onChange(snapshot.data()?.statuses ?? {}), onError);

/** Saves several statuses at once: { "iron-man-2008": "Watched" }. "Not watched" removes the entry. */
export function saveStatuses(uid, statuses) {
  const changes = { updated: serverTimestamp() };
  for (const [id, status] of Object.entries(statuses)) {
    changes[`statuses.${id}`] = status === "Not watched" ? deleteField() : status;
  }
  return updateDoc(userDoc(uid), changes);
}

/** Admins only. */
export async function listUsers() {
  const snapshot = await getDocs(collection(db, "users"));
  return snapshot.docs.map((user) => {
    const data = user.data();
    return { ...data, joined: data.joined?.toDate(), updated: data.updated?.toDate() };
  });
}

const MESSAGES = {
  "auth/invalid-credential": "Email or password is incorrect.",
  "auth/wrong-password": "Email or password is incorrect.",
  "auth/user-not-found": "Email or password is incorrect.",
  "auth/invalid-email": "That email address doesn't look right.",
  "auth/email-already-in-use": "That email already has an account. Log in instead.",
  "auth/weak-password": "Choose a longer password.",
  "auth/account-exists-with-different-credential": "That email already has an account. Log in with the method you used before.",
  "auth/user-disabled": "This account has been disabled.",
  "auth/too-many-requests": "Too many attempts. Wait a few minutes and try again.",
  "auth/popup-blocked": "Your browser blocked the Google window. Allow pop-ups for this site and try again.",
  "auth/popup-closed-by-user": "",
  "auth/cancelled-popup-request": "",
  "auth/network-request-failed": "Can't connect. Check your internet and try again.",
  "auth/unauthorized-domain": "This site isn't on the project's list of authorized domains in Firebase.",
  "auth/operation-not-allowed": "This way of logging in isn't turned on in Firebase.",
  "unavailable": "Can't connect. Check your internet and try again.",
  "permission-denied": "You don't have access to that.",
  "resource-exhausted": "The site has reached today's free limit. Try again tomorrow.",
};

export function describeError(error) {
  const code = error?.code?.replace(/^firestore\//, "");
  if (code in MESSAGES) return MESSAGES[code];
  console.error(error);
  return "Something went wrong. Try again.";
}
