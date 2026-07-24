/* ===== Cloud data layer (Firebase) =====
   Owns all Firestore/Auth reads and writes. Exposes window.Cloud for app.js. */
(() => {
  "use strict";

  let db = null;
  let auth = null;
  let currentUser = null; // { uid, email, username }
  const listeners = { authChange: [] };

  function ready() {
    return !!(window.firebase && window.FIREBASE_CONFIG && window.FIREBASE_CONFIG.apiKey);
  }

  function init() {
    if (db) return; // already initialized
    if (!ready()) return;
    firebase.initializeApp(window.FIREBASE_CONFIG);
    db = firebase.firestore();
    auth = firebase.auth();

    auth.onAuthStateChanged(async (user) => {
      if (!user) {
        currentUser = null;
        listeners.authChange.forEach((fn) => fn(null));
        return;
      }
      const profile = await db.collection("users").doc(user.uid).get();
      currentUser = {
        uid: user.uid,
        email: user.email,
        username: profile.exists ? profile.data().username : null,
      };
      if (currentUser.username) {
        try { await runMigrationIfNeeded(); } catch (err) { console.error("Migration failed:", err); }
      }
      listeners.authChange.forEach((fn) => fn(currentUser));
    });
  }

  function onAuthChange(fn) {
    listeners.authChange.push(fn);
  }

  function getCurrentUser() {
    return currentUser;
  }

  async function usernameTaken(username) {
    const doc = await db.collection("usernames").doc(username).get();
    return doc.exists;
  }

  async function signUp({ email, password, username }) {
    const taken = await usernameTaken(username);
    if (taken) throw new Error("That username is already taken.");

    const cred = await auth.createUserWithEmailAndPassword(email, password);
    const uid = cred.user.uid;

    const batch = db.batch();
    batch.set(db.collection("users").doc(uid), { username, email, createdAt: Date.now() });
    batch.set(db.collection("usernames").doc(username), { uid });
    try {
      await batch.commit();
    } catch (err) {
      // Someone claimed the username in the race between our check and the
      // batch commit — the usernames rule prevents overwrite, so the whole
      // batch fails atomically and no half-created user profile is left
      // behind in Firestore (the Auth account itself still exists but is
      // unusable without a users/ doc — acceptable for this small-scale app).
      throw new Error("That username was just taken. Please choose another.");
    }
    return uid;
  }

  async function signIn({ email, password }) {
    await auth.signInWithEmailAndPassword(email, password);
  }

  async function signOut() {
    await auth.signOut();
  }

  window.Cloud = {
    init,
    ready,
    onAuthChange,
    getCurrentUser,
    usernameTaken,
    signUp,
    signIn,
    signOut,
  };
})();
