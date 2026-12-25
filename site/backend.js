/**
 * Everything that talks to Firebase. firestore.rules decides who can read and write what.
 *
 * users/{uid}         A watchlist, readable by friends. "statuses" maps title ids to "Watched" or "In progress";
 *                     titles missing from it are not watched. "finished" maps title ids to when they were finished.
 *                     A show watched in part is "In progress", and each watched season has its own entry, such as
 *                     "loki-2021-season-1": "Watched". A show watched in full has no season entries.
 * profiles/{uid}      Name and search terms, for finding people by name.
 * emails/{email}      Finds one person by exact email address.
 * friendships/{a_b}   A friend request, or a friendship once accepted.
 * private/{uid}       When the user last opened their notifications.
 */
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  EmailAuthProvider, GoogleAuthProvider, createUserWithEmailAndPassword, getAuth, onAuthStateChanged,
  reauthenticateWithCredential, sendEmailVerification, sendPasswordResetEmail, signInWithEmailAndPassword,
  signInWithPopup, signOut, updatePassword, updateProfile,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  collection, deleteDoc, deleteField, doc, getDoc, getDocs, initializeFirestore, limit, onSnapshot,
  persistentLocalCache, persistentMultipleTabManager, query, serverTimestamp, setDoc, updateDoc, where,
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
  // Someone who has just confirmed their email needs fresh credentials that say so.
  if (!user.emailVerified) {
    await user.reload().catch(() => {});
    if (user.emailVerified) await user.getIdToken(true);
  }

  let profile = (await getDoc(userDoc(user.uid))).data();
  if (!profile) {
    const name = (newName || user.displayName || user.email.split("@")[0]).slice(0, 40);
    profile = { name, joined: serverTimestamp(), updated: serverTimestamp(), statuses: {} };
    await setDoc(userDoc(user.uid), profile);
  } else if (profile.email) {
    // Lists made before friends existed held the email. Friends can read lists, so take it out.
    await updateDoc(userDoc(user.uid), { email: deleteField(), updated: serverTimestamp() });
  }
  newName = "";
  // Being findable is not essential, so a problem here must not stop anyone from logging in.
  await makeFindable(user, profile.name).catch(console.error);
  return {
    uid: user.uid,
    name: profile.name,
    email: user.email,
    emailVerified: user.emailVerified,
    hasPassword: user.providerData.some((provider) => provider.providerId === "password"),
    isAdmin: await getDoc(doc(db, "admins", user.uid)).then((admin) => admin.exists(), () => false),
  };
}

async function makeFindable(user, name) {
  const profileDoc = doc(db, "profiles", user.uid);
  if ((await getDoc(profileDoc)).data()?.name !== name) await setDoc(profileDoc, { name, terms: searchTerms(name) });

  const emailDoc = doc(db, "emails", user.email.toLowerCase());
  const entry = { uid: user.uid, name, verified: user.emailVerified };
  const saved = (await getDoc(emailDoc)).data();
  if (Object.keys(entry).some((key) => saved?.[key] !== entry[key])) await setDoc(emailDoc, entry);
}

const words = (text) => text.toLowerCase().split(/\s+/).filter(Boolean);

/** The start of every word in the name, from two letters up: "Ann Lee" gives an, ann, le, lee. */
function searchTerms(name) {
  const terms = words(name).flatMap((word) =>
    (word.length < 2 ? [word] : Array.from({ length: word.length - 1 }, (_, i) => word.slice(0, i + 2))));
  return [...new Set(terms)].slice(0, 60);
}

export async function register(name, email, password) {
  newName = name;
  try {
    const { user } = await createUserWithEmailAndPassword(auth, email, password);
    await updateProfile(user, { displayName: name });
    // The account exists by now, so a failed email must not look like a failed sign-up. It can be sent again later.
    await sendEmailVerification(user).catch(console.error);
  } catch (error) {
    newName = "";
    throw error;
  }
}

export const logIn = (email, password) => signInWithEmailAndPassword(auth, email, password);
export const logInWithGoogle = () => signInWithPopup(auth, new GoogleAuthProvider());
export const resetPassword = (email) => sendPasswordResetEmail(auth, email);
export const resendVerification = () => sendEmailVerification(auth.currentUser);

/** Logging in with Google confirms the address. The account and its list stay the same if the addresses match. */
export function verifyWithGoogle() {
  const google = new GoogleAuthProvider();
  google.setCustomParameters({ login_hint: auth.currentUser.email });
  return signInWithPopup(auth, google);
}
export const logOut = () => signOut(auth);

export async function changePassword(current, next) {
  const user = auth.currentUser;
  await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, current));
  await updatePassword(user, next);
}

/**
 * Calls back with a user's statuses and finish times, now and after every change, including changes from other
 * devices. A change made here shows up at once, and is taken back if the server refuses it. Works for friends too.
 * Returns a stop function.
 */
export const watchList = (uid, onChange, onError) =>
  onSnapshot(userDoc(uid), (snapshot) => {
    const data = snapshot.data({ serverTimestamps: "estimate" });
    onChange({ statuses: data?.statuses ?? {}, finished: toDates(data?.finished) });
  }, onError);

/** Saves several statuses at once: { "iron-man-2008": "Watched" }. "Not watched" removes the entry. */
export function saveStatuses(uid, statuses) {
  const changes = { updated: serverTimestamp() };
  for (const [id, status] of Object.entries(statuses)) {
    changes[`statuses.${id}`] = status === "Not watched" ? deleteField() : status;
    changes[`finished.${id}`] = status === "Watched" ? serverTimestamp() : deleteField();
  }
  return updateDoc(userDoc(uid), changes);
}

// ---------- Friends ----------

const pairId = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);
const toDates = (times = {}) =>
  Object.fromEntries(Object.entries(times).filter(([, time]) => time?.toDate).map(([id, time]) => [id, time.toDate()]));

/** Finds people by exact email, or by the start of any word in their name. Returns [{ uid, name }]. */
export async function searchUsers(text, ownUid) {
  let people;
  if (text.includes("@")) {
    // An unconfirmed address is refused by the rules. Treat it like one that doesn't exist.
    const found = await getDoc(doc(db, "emails", text.trim().toLowerCase().replaceAll("/", ""))).catch((error) => {
      if (error.code === "permission-denied") return null;
      throw error;
    });
    people = found?.exists() ? [{ uid: found.data().uid, name: found.data().name }] : [];
  } else {
    const wanted = words(text);
    const matches = await getDocs(query(collection(db, "profiles"), where("terms", "array-contains", wanted[0]), limit(20)));
    people = matches.docs
      .map((person) => ({ uid: person.id, name: person.data().name }))
      .filter((person) => wanted.every((word) => words(person.name).some((part) => part.startsWith(word))));
  }
  return people.filter((person) => person.uid !== ownUid);
}

/**
 * Calls back with every request and friendship the user is part of, now and after every change. A request the user
 * has just accepted only counts as accepted once the server agrees, because until then the friend's list is off limits.
 */
export const watchFriendships = (uid, onChange, onError) =>
  onSnapshot(query(collection(db, "friendships"), where("users", "array-contains", uid)), { includeMetadataChanges: true }, (snapshot) => {
    onChange(snapshot.docs.map((friendship) => {
      const data = friendship.data({ serverTimestamps: "estimate" });
      const other = data.users.find((id) => id !== uid);
      return {
        uid: other,
        name: data.names[other],
        accepted: data.status === "accepted" && !friendship.metadata.hasPendingWrites,
        incoming: data.from !== uid,
        since: data.updated.toDate(),
      };
    }));
  }, onError);

export const sendFriendRequest = (user, person) =>
  setDoc(doc(db, "friendships", pairId(user.uid, person.uid)), {
    users: [user.uid, person.uid].sort(),
    from: user.uid,
    names: { [user.uid]: user.name, [person.uid]: person.name },
    status: "pending",
    created: serverTimestamp(),
    updated: serverTimestamp(),
  });

export const acceptFriend = (uid, otherUid) =>
  updateDoc(doc(db, "friendships", pairId(uid, otherUid)), { status: "accepted", updated: serverTimestamp() });

/** Cancels a request, declines one, or ends a friendship. */
export const removeFriend = (uid, otherUid) => deleteDoc(doc(db, "friendships", pairId(uid, otherUid)));

export const watchSeen = (uid, onChange) =>
  onSnapshot(doc(db, "private", uid), (snapshot) =>
    onChange(snapshot.data({ serverTimestamps: "estimate" })?.seen?.toDate() ?? null), console.error);

export const markSeen = (uid) => setDoc(doc(db, "private", uid), { seen: serverTimestamp() });

// ---------- Admin ----------

export async function listUsers() {
  const [users, emails] = await Promise.all([getDocs(collection(db, "users")), getDocs(collection(db, "emails"))]);
  const emailOf = new Map(emails.docs.map((entry) => [entry.data().uid, entry.id]));
  return users.docs.map((user) => {
    const data = user.data();
    return {
      ...data,
      email: emailOf.get(user.id) ?? data.email ?? "",
      joined: data.joined?.toDate(),
      updated: data.updated?.toDate(),
    };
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
