/* ===== Cloud data layer (Firebase) =====
   Owns all Firestore/Auth reads and writes. Exposes window.Cloud for app.js. */
(() => {
  "use strict";

  let db = null;
  let auth = null;
  let currentUser = null; // { uid, email, username }
  const listeners = { authChange: [] };

  // The last signed-in profile, kept so the app can open straight into the
  // right cookbook with no connection. Holds nothing secret: Firebase keeps
  // the session itself.
  const PROFILE_KEY = "pistachio-kitchen-profile";
  function rememberedUser() {
    try { return JSON.parse(localStorage.getItem(PROFILE_KEY)); } catch { return null; }
  }
  function remember(user) {
    try {
      if (user && user.username) localStorage.setItem(PROFILE_KEY, JSON.stringify(user));
      else localStorage.removeItem(PROFILE_KEY);
    } catch { /* storage full or blocked: only costs a slower offline start */ }
  }
  function notify() {
    listeners.authChange.forEach((fn) => fn(currentUser));
  }

  function ready() {
    return !!(window.firebase && window.FIREBASE_CONFIG && window.FIREBASE_CONFIG.apiKey);
  }

  function init() {
    if (db) return; // already initialized
    if (!ready()) return;
    firebase.initializeApp(window.FIREBASE_CONFIG);
    db = firebase.firestore();
    // Keeps recipes on the device and queues edits made offline. Must run
    // before any other Firestore call. Fails in some private windows, where
    // the app simply stays online-only.
    db.enablePersistence({ synchronizeTabs: true })
      .catch((err) => console.warn("Offline recipes unavailable:", err.code));
    auth = firebase.auth();

    auth.onAuthStateChanged((user) => { if (!signingUp) handleUser(user); });
    window.addEventListener("online", () => {
      if (currentUser && currentUser.unreachable) handleUser(auth.currentUser);
    });
  }

  // True while signUp() is between creating the account and writing its
  // profile, when "no profile yet" is expected rather than a broken account.
  let signingUp = false;

  async function handleUser(user) {
    if (!user) {
      currentUser = null;
      remember(null);
      notify();
      return;
    }

    // Start from the remembered profile so a slow or missing connection does
    // not hold up the cookbook, then confirm it with the server.
    const saved = rememberedUser();
    const known = saved && saved.uid === user.uid ? saved : null;
    if (known) {
      currentUser = { uid: user.uid, email: user.email, username: known.username };
      notify();
    }

    let profile = null;
    try {
      profile = await db.collection("users").doc(user.uid).get();
    } catch (err) {
      console.warn("Could not load the profile:", err.code || err);
    }
    if (!auth.currentUser || auth.currentUser.uid !== user.uid) return; // signed out meanwhile

    // "Missing" only counts when the server said so, not the offline copy.
    const unreachable = !profile || (!profile.exists && profile.metadata.fromCache);
    if (unreachable) {
      if (!known) {
        currentUser = { uid: user.uid, email: user.email, username: null, unreachable: true };
        notify();
      }
      return;
    }

    const username = profile.exists ? profile.data().username : null;
    if (known && known.username === username) {
      runMigrationIfNeeded().catch((err) => console.error("Migration failed:", err));
      return;
    }
    currentUser = { uid: user.uid, email: user.email, username };
    remember(currentUser);
    if (username) {
      try { await runMigrationIfNeeded(); } catch (err) { console.error("Migration failed:", err); }
    }
    notify();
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

    signingUp = true;
    try {
      return await createAccount({ email, password, username });
    } finally {
      signingUp = false;
      if (auth.currentUser) handleUser(auth.currentUser);
    }
  }

  async function createAccount({ email, password, username }) {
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
    remember(currentUser);
    if (currentUser.email === MIGRATION_OWNER_EMAIL) {
      try { await runMigrationIfNeeded(); } catch (err) { console.error("Migration failed:", err); }
    }
    listeners.authChange.forEach((fn) => fn(currentUser));
    return currentUser;
  }

  // Renames the signed-in user, provided the new name isn't already claimed.
  //
  // Deliberately NOT one atomic batch. The claim-new and release-old steps
  // touch usernames/ docs whose rules are asymmetric (create requires the new
  // doc point at the caller; delete requires the existing doc already point at
  // the caller), and batching them would mean a single failure leaves the
  // caller unable to tell which half was rejected. Sequencing them instead
  // makes every intermediate state a safe one:
  //
  //   1. claim the new name  — fails cleanly if taken; nothing else changed
  //   2. point users/{uid}   — the profile now owns both names
  //   3. release the old name — worst case it leaks, see below
  //
  // If step 3 fails the user still ends up correctly renamed; the old name is
  // just left claimed by them and stays unavailable to others. That's a
  // strictly better failure than the reverse order, where a crash between
  // release and claim would leave the user with NO name and their old one up
  // for grabs. Re-running the rename to the old name would reclaim it (step 1
  // is skipped when the claim is already the caller's).
  async function changeUsername(newUsername) {
    const user = auth.currentUser;
    if (!user) throw new Error("You're not signed in.");
    const oldUsername = currentUser && currentUser.username;
    if (oldUsername === newUsername) return currentUser;

    const claim = await db.collection("usernames").doc(newUsername).get();
    if (claim.exists && claim.data().uid !== user.uid) {
      throw new Error("That username is already taken.");
    }
    if (!claim.exists) {
      try {
        await db.collection("usernames").doc(newUsername).set({ uid: user.uid });
      } catch (err) {
        // Lost the race against another signup/rename between the get above
        // and this write — usernames/ forbids overwrite, so the claim failed
        // and nothing about this account has changed yet.
        throw new Error("That username was just taken. Please choose another.");
      }
    }

    await db.collection("users").doc(user.uid).set({ username: newUsername }, { merge: true });

    if (oldUsername && oldUsername !== newUsername) {
      try {
        await db.collection("usernames").doc(oldUsername).delete();
      } catch (err) {
        // See above: a leaked old claim is cosmetic, the rename itself stuck.
        console.error("Could not release old username:", err);
      }
    }

    currentUser = { ...currentUser, uid: user.uid, email: user.email, username: newUsername };
    remember(currentUser);
    // ownerUsername is denormalized onto every recipe so friends' recipe cards
    // can show an author without a users/ lookup per card. Nothing keeps it in
    // sync on its own, so a rename has to rewrite the user's own recipes or
    // they'd keep showing the old name to everyone they share with.
    try {
      await backfillOwnerUsername(user.uid, newUsername);
    } catch (err) {
      console.error("Could not update recipe author names:", err);
    }
    listeners.authChange.forEach((fn) => fn(currentUser));
    return currentUser;
  }

  // Firestore batches cap at 500 writes, so chunk rather than assuming a user
  // has few enough recipes to fit in one commit.
  async function backfillOwnerUsername(uid, username) {
    const snap = await recipesCollection().where("ownerId", "==", uid).get();
    const docs = snap.docs;
    for (let i = 0; i < docs.length; i += 400) {
      const batch = db.batch();
      docs.slice(i, i + 400).forEach((d) => batch.set(d.ref, { ownerUsername: username }, { merge: true }));
      await batch.commit();
    }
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
        { includeMetadataChanges: true },
        (snap) => onChange(
          snap.docs.map((d) => ({ ...d.data(), id: d.id })),
          { fromCache: snap.metadata.fromCache, pending: snap.metadata.hasPendingWrites }
        ),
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

  // Everything a friend lets their friends see. Both filters are required:
  // firestore.rules refuses a query that could match a private recipe.
  function watchFriendRecipes(friendUid, onChange, onError) {
    return recipesCollection()
      .where("ownerId", "==", friendUid)
      .where("visibility", "in", ["friends", "public"])
      .onSnapshot(
        { includeMetadataChanges: true },
        (snap) => onChange(
          snap.docs.map((d) => ({ ...d.data(), id: d.id })),
          { fromCache: snap.metadata.fromCache, changed: snap.docChanges().length > 0 }
        ),
        onError
      );
  }

  // Sharing the whole cookbook with friends is a preference on the profile
  // (so new recipes follow it on every device) plus the ordinary "friends"
  // visibility on each recipe, which is what firestore.rules checks.
  function watchShareAll(onChange, onError) {
    return db.collection("users").doc(currentUser.uid)
      .onSnapshot((doc) => onChange(!!(doc.exists && doc.data().shareWithFriends)), onError);
  }

  // Public recipes are left alone. The preference goes in the last batch, so
  // it only reads as on once every recipe has moved.
  async function setShareAll(on) {
    const uid = currentUser.uid;
    const snap = await recipesCollection().where("ownerId", "==", uid).get({ source: "server" });
    const docs = snap.docs.filter((d) => {
      const visibility = d.data().visibility || "private";
      return visibility === (on ? "private" : "friends");
    });
    for (let i = 0; ; i += 400) {
      const batch = db.batch();
      docs.slice(i, i + 400).forEach((d) => batch.update(d.ref, { visibility: on ? "friends" : "private" }));
      const last = i + 400 >= docs.length;
      if (last) batch.set(db.collection("users").doc(uid), { shareWithFriends: on }, { merge: true });
      await batch.commit();
      if (last) return docs.length;
    }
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
              // Offline, a name not seen before must not lose the whole list.
              const profile = await db.collection("users").doc(d.id).get().catch(() => null);
              return { uid: d.id, username: (profile && profile.exists && profile.data().username) || "A friend" };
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
    // The rules only allow this list with a limit of 50 or less.
    return collectionsRef()
      .where("ownerId", "==", currentUser.uid)
      .limit(50)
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
      // One deleted or unreadable recipe must not break the whole link.
      collection.recipeIds.map((id) => recipesCollection().doc(id).get().catch(() => null))
    );
    const recipes = recipeDocs.filter((d) => d && d.exists).map((d) => ({ id: d.id, ...d.data() }));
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
    rememberedUser,
    usernameTaken,
    signUp,
    signIn,
    completeProfile,
    changeUsername,
    signOut,
    watchMyRecipes,
    saveRecipe,
    deleteRecipeDoc,
    watchFriendRecipes,
    watchShareAll,
    setShareAll,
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
