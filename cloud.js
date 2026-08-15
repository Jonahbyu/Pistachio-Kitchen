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

  // Repairs an account whose Auth user exists but whose users/{uid} profile
  // doc is missing — the half-created state signUp() can leave behind when the
  // Auth account is created but the profile batch then fails (username race,
  // dropped connection). Runs as the affected user themselves: the usernames
  // create rule requires the new doc's uid to be the caller, and the users
  // create rule requires the doc id to be the caller's uid, so this needs no
  // admin access and cannot be used to claim a profile for anyone else.
  //
  // Reuses a usernames/ claim that already points at this same uid, which is
  // exactly the debris a signup that failed *after* claiming the name leaves
  // behind — without that check the user would be permanently unable to
  // reclaim the name they already own (usernames/ forbids update and delete).
  async function completeProfile(username) {
    const user = auth.currentUser;
    if (!user) throw new Error("You're not signed in.");

    const claim = await db.collection("usernames").doc(username).get();
    if (claim.exists && claim.data().uid !== user.uid) {
      throw new Error("That username is already taken.");
    }

    const batch = db.batch();
    batch.set(db.collection("users").doc(user.uid), {
      username,
      email: user.email,
      createdAt: Date.now(),
    });
    if (!claim.exists) {
      batch.set(db.collection("usernames").doc(username), { uid: user.uid });
    }
    try {
      await batch.commit();
    } catch (err) {
      throw new Error("That username was just taken. Please choose another.");
    }

    currentUser = { uid: user.uid, email: user.email, username };
    if (currentUser.email === MIGRATION_OWNER_EMAIL) {
      try { await runMigrationIfNeeded(); } catch (err) { console.error("Migration failed:", err); }
    }
    listeners.authChange.forEach((fn) => fn(currentUser));
    return currentUser;
  }

  async function signOut() {
    await auth.signOut();
  }

  function recipesCollection() {
    return db.collection("recipes");
  }

  function watchMyRecipes(onChange, onError) {
    return recipesCollection()
      .where("ownerId", "==", currentUser.uid)
      .onSnapshot(
        (snap) => onChange(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        onError
      );
  }

  async function saveRecipe(recipe) {
    const payload = {
      ...recipe,
      ownerId: currentUser.uid,
      ownerUsername: currentUser.username,
    };
    if (recipe.id) {
      const { id, ...fields } = payload;
      await recipesCollection().doc(id).set(fields, { merge: true });
      return id;
    }
    const ref = await recipesCollection().add({ ...payload, sharedViaCount: 0 });
    return ref.id;
  }

  async function deleteRecipeDoc(id) {
    await recipesCollection().doc(id).delete();
  }

  async function fetchFriendRecipes(friendUid) {
    const snap = await recipesCollection()
      .where("ownerId", "==", friendUid)
      .where("visibility", "in", ["friends", "public"])
      .get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  async function lookupUsername(username) {
    const doc = await db.collection("usernames").doc(username).get();
    if (!doc.exists) return null;
    const uid = doc.data().uid;
    const profile = await db.collection("users").doc(uid).get();
    return profile.exists ? { uid, username, email: profile.data().email } : null;
  }

  // friendRequests doc ids are deterministic — the two uids sorted
  // lexicographically and joined with "_" — because firestore.rules needs to
  // look up "the request between these two exact users" by exact path
  // (rules cannot run queries inside a security condition). Must exactly
  // match requestDocId() in firestore.rules.
  function requestDocId(uidA, uidB) {
    return uidA < uidB ? `${uidA}_${uidB}` : `${uidB}_${uidA}`;
  }

  async function sendFriendRequest(toUid) {
    const id = requestDocId(currentUser.uid, toUid);
    await db.collection("friendRequests").doc(id).set({
      fromUid: currentUser.uid,
      toUid,
      status: "pending",
      createdAt: Date.now(),
    });
  }

  function watchIncomingRequests(onChange, onError) {
    return db.collection("friendRequests")
      .where("toUid", "==", currentUser.uid)
      .where("status", "==", "pending")
      .onSnapshot(
        async (snap) => {
          const requests = await Promise.all(
            snap.docs.map(async (d) => {
              const data = d.data();
              const profile = await db.collection("users").doc(data.fromUid).get();
              const fromUsername = profile.exists ? profile.data().username : data.fromUid;
              return { id: d.id, ...data, fromUsername };
            })
          );
          onChange(requests);
        },
        onError
      );
  }

  async function acceptFriendRequest(request) {
    const batch = db.batch();
    batch.set(
      db.collection("users").doc(request.toUid).collection("friends").doc(request.fromUid),
      { since: Date.now() }
    );
    batch.set(
      db.collection("users").doc(request.fromUid).collection("friends").doc(request.toUid),
      { since: Date.now() }
    );
    batch.delete(db.collection("friendRequests").doc(request.id));
    await batch.commit();
  }

  async function declineFriendRequest(requestId) {
    await db.collection("friendRequests").doc(requestId).delete();
  }

  function watchFriends(onChange, onError) {
    return db.collection("users").doc(currentUser.uid).collection("friends")
      .onSnapshot(
        async (snap) => {
          const friends = await Promise.all(
            snap.docs.map(async (d) => {
              const profile = await db.collection("users").doc(d.id).get();
              return { uid: d.id, username: profile.exists ? profile.data().username : d.id };
            })
          );
          onChange(friends);
        },
        onError
      );
  }

  function collectionsRef() {
    return db.collection("collections");
  }

  function watchMyCollections(onChange, onError) {
    return collectionsRef()
      .where("ownerId", "==", currentUser.uid)
      .onSnapshot(
        (snap) => onChange(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        onError
      );
  }

  // Recipes carry a denormalized sharedViaCount so firestore.rules can grant
  // read access to a shared recipe without recursion/reverse-joins (rules can
  // only get() a document the client names directly, and cannot recurse).
  // Any time a collection's recipeIds membership changes, or its
  // shareEnabled flag toggles, every affected recipe's count must move by
  // exactly the delta — this helper centralizes that bookkeeping so every
  // call site (create, edit, toggle-share, delete) stays consistent. This is
  // a non-atomic read-then-write from the client (acceptable at this app's
  // small/family scale; a concurrent edit race would at worst leave a count
  // briefly off by one, self-correcting on the next edit).
  async function adjustSharedViaCount(recipeIds, delta) {
    if (!recipeIds || !recipeIds.length || delta === 0) return;
    const batch = db.batch();
    recipeIds.forEach((id) => {
      batch.update(recipesCollection().doc(id), {
        sharedViaCount: firebase.firestore.FieldValue.increment(delta),
      });
    });
    await batch.commit();
  }

  async function saveCollection(collection) {
    if (collection.id) {
      const existing = await collectionsRef().doc(collection.id).get();
      const before = existing.exists ? existing.data() : { recipeIds: [], shareEnabled: false };
      const after = { ...before, ...collection };

      const { id, ...fields } = { ...collection, ownerId: currentUser.uid };
      await collectionsRef().doc(collection.id).set(fields, { merge: true });

      const wasShared = !!before.shareEnabled;
      const isShared = !!after.shareEnabled;
      const beforeIds = new Set(before.recipeIds || []);
      const afterIds = new Set(after.recipeIds || []);

      if (wasShared === isShared) {
        if (isShared) {
          const added = [...afterIds].filter((rid) => !beforeIds.has(rid));
          const removed = [...beforeIds].filter((rid) => !afterIds.has(rid));
          await adjustSharedViaCount(added, 1);
          await adjustSharedViaCount(removed, -1);
        }
      } else if (isShared) {
        await adjustSharedViaCount([...afterIds], 1); // sharing turned on
      } else {
        await adjustSharedViaCount([...beforeIds], -1); // sharing turned off
      }
      return collection.id;
    }
    const ref = await collectionsRef().add({
      ...collection,
      ownerId: currentUser.uid,
      shareEnabled: false,
      recipeIds: collection.recipeIds || [],
    });
    return ref.id;
  }

  async function deleteCollectionDoc(id) {
    const existing = await collectionsRef().doc(id).get();
    if (existing.exists) {
      const data = existing.data();
      if (data.shareEnabled) await adjustSharedViaCount(data.recipeIds || [], -1);
      // shareId is stored on the collection itself specifically so this
      // cleanup can delete the exact shareLinks doc by id (a get(), which
      // the shareLinks rules permit) instead of querying shareLinks by
      // collectionId — the shareLinks rules intentionally grant no `list`
      // at all, since Firestore's all-or-nothing list evaluation gives no
      // safe way to scope such a query to "links I own" without also
      // storing ownerId-per-link redundantly. Storing shareId on the
      // collection sidesteps needing that query entirely.
      if (data.shareId) await db.collection("shareLinks").doc(data.shareId).delete();
    }
    await collectionsRef().doc(id).delete();
  }

  function genShareId() {
    return Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
  }

  async function enableShareLink(collectionId) {
    const shareId = genShareId();
    await db.collection("shareLinks").doc(shareId).set({
      collectionId,
      ownerId: currentUser.uid,
    });
    await saveCollection({ id: collectionId, shareEnabled: true, shareId });
    return shareId;
  }

  async function disableShareLink(collectionId, shareId) {
    if (shareId) await db.collection("shareLinks").doc(shareId).delete();
    await saveCollection({ id: collectionId, shareEnabled: false, shareId: null });
  }

  async function fetchSharedCollection(shareId) {
    const linkDoc = await db.collection("shareLinks").doc(shareId).get();
    if (!linkDoc.exists) return null;
    const collectionDoc = await collectionsRef().doc(linkDoc.data().collectionId).get();
    if (!collectionDoc.exists || !collectionDoc.data().shareEnabled) return null;
    const collection = { id: collectionDoc.id, ...collectionDoc.data() };
    if (!collection.recipeIds || !collection.recipeIds.length) {
      return { collection, recipes: [] };
    }
    const recipeDocs = await Promise.all(
      collection.recipeIds.map((id) => recipesCollection().doc(id).get())
    );
    const recipes = recipeDocs.filter((d) => d.exists).map((d) => ({ id: d.id, ...d.data() }));
    return { collection, recipes };
  }

  const MIGRATION_OWNER_EMAIL = "jonahbyu@gmail.com";
  const HOUSEHOLD_DOC = "households/shared";
  const MIGRATION_FLAG_DOC = "migrations/householdToRecipes";

  async function runMigrationIfNeeded() {
    if (currentUser.email !== MIGRATION_OWNER_EMAIL) return;

    const flag = await db.doc(MIGRATION_FLAG_DOC).get();
    if (flag.exists && flag.data().done) return;

    const householdSnap = await db.doc(HOUSEHOLD_DOC).get();
    const oldRecipes = householdSnap.exists && Array.isArray(householdSnap.data().recipes)
      ? householdSnap.data().recipes
      : [];

    if (oldRecipes.length) {
      const batch = db.batch();
      oldRecipes.forEach((r) => {
        const { id, ...fields } = r;
        const ref = id ? recipesCollection().doc(id) : recipesCollection().doc();
        batch.set(ref, {
          ...fields,
          ownerId: currentUser.uid,
          ownerUsername: currentUser.username,
          visibility: "public",
          collectionIds: [],
          sharedViaCount: 0,
        });
      });
      await batch.commit();
    }

    await db.doc(MIGRATION_FLAG_DOC).set({ done: true, migratedAt: Date.now() });
  }

  window.Cloud = {
    init,
    ready,
    onAuthChange,
    getCurrentUser,
    usernameTaken,
    signUp,
    signIn,
    completeProfile,
    signOut,
    watchMyRecipes,
    saveRecipe,
    deleteRecipeDoc,
    fetchFriendRecipes,
    lookupUsername,
    sendFriendRequest,
    watchIncomingRequests,
    acceptFriendRequest,
    declineFriendRequest,
    watchFriends,
    watchMyCollections,
    saveCollection,
    deleteCollectionDoc,
    enableShareLink,
    disableShareLink,
    fetchSharedCollection,
  };
})();
