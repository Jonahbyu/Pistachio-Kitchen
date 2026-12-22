/* ===== The Pistachio Kitchen ===== */
(() => {
  "use strict";

  const STORE_KEY = "pistachio-kitchen-recipes-v1";
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  // ---------- State ----------
  // With an account, recipes live in Firestore (which keeps its own offline
  // copy) and localStorage is left alone. Without one, localStorage is the
  // store. Until sign-in is confirmed, trust the last known answer.
  let cloudMode = !!(window.Cloud && Cloud.ready() && Cloud.rememberedUser());
  let recipesLoaded = !cloudMode;
  let recipes = cloudMode ? [] : load();
  let activeChapter = ""; // "" is every chapter
  let activeTag = "";
  let activeCook = "";
  let searchTerm = "";
  let editingId = null;
  let viewingId = null;
  let viewMode = "card"; // "card" | "index"

  // Which shelf the grid shows. A friend's page is a browser history entry on
  // top of it, so Back returns to the shelf it was opened from.
  const SCOPE_KEY = "pistachio-kitchen-scope";
  const SCOPES = { mine: "My Recipes", all: "All Recipes", feed: "Friends' Feed" };
  let scope = SCOPES[localStorage.getItem(SCOPE_KEY)] ? localStorage.getItem(SCOPE_KEY) : "mine";
  let person = (history.state || {}).person || ""; // uid of the friend whose page is open

  // ---------- Icons ----------
  const ICONS = {
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    more: '<path d="M5.5 12h.01M12 12h.01M18.5 12h.01" stroke-width="3"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    back: '<path d="M19 12H5m6-6-6 6 6 6"/>',
    account: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.6-4 3.4-6 7-6s6.400 2 7 6"/>',
    friends: '<circle cx="9" cy="8.500" r="3"/><path d="M3.500 19c.4-3.400 2.600-5.200 5.500-5.200s5.100 1.800 5.500 5.200M15.500 5.800a3 3 0 0 1 0 5.400M17 14.200c2 .6 3.200 2.300 3.500 4.800"/>',
    folder: '<path d="M3.500 7a1.500 1.500 0 0 1 1.500-1.500h4l2 2.500h8A1.500 1.500 0 0 1 20.500 9.500v8A1.500 1.500 0 0 1 19 19H5a1.500 1.500 0 0 1-1.500-1.500z"/>',
    phone: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M12 7.500v6m-2.500-2.300 2.500 2.500 2.500-2.500"/>',
    download: '<path d="M12 4v11m-4.500-4.200L12 15.300l4.500-4.500M5 19.500h14"/>',
    upload: '<path d="M12 15.500v-11M7.500 8.700 12 4.200l4.500 4.500M5 19.500h14"/>',
    trash: '<path d="M4.500 7h15M9.500 7V4.500h5V7M6.500 7l.8 12.500h9.400L17.500 7M10.300 10.500v5.500M13.700 10.500v5.500"/>',
    print: '<path d="M7 9V4h10v5M7 17H4.500v-6.500A1.500 1.500 0 0 1 6 9h12a1.500 1.500 0 0 1 1.500 1.500V17H17"/><path d="M7 14h10v6H7z"/>',
    share: '<path d="M12 14.500V4M8.300 7.300 12 3.600l3.700 3.700M7.500 11H5.500v9.500h13V11h-2"/>',
    edit: '<path d="m4.500 19.500.9-4L16 4.900a1.700 1.700 0 0 1 2.400 0l.7.7a1.700 1.700 0 0 1 0 2.400L8.500 18.600zM14 7l3 3"/>',
    pot: '<path d="M5 10.500h14V17a2.500 2.500 0 0 1-2.500 2.500h-9A2.500 2.500 0 0 1 5 17zM2.500 12.500H5M19 12.500h2.500M9.500 7.500c-1-1.300 1-2 0-3.500M14.500 7.500c-1-1.300 1-2 0-3.500"/>',
    check: '<path d="m5 12.500 4.500 4.500L19 7.500"/>',
    clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7.500V12l3 2"/>',
    lock: '<rect x="5.500" y="10.500" width="13" height="9.500" rx="2"/><path d="M8.500 10.500V8a3.500 3.500 0 0 1 7 0v2.500"/>',
    globe: '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c5 5 5 11 0 16M12 4c-5 5-5 11 0 16"/>',
    cloud: '<path d="M7 18.500a4 4 0 0 1-.5-8 5.500 5.500 0 0 1 10.600-1A4.500 4.500 0 0 1 17 18.500z"/>',
    offline: '<path d="M7 18.500a4 4 0 0 1-.5-8 5.500 5.500 0 0 1 1.700-3M11.500 6.600a5.500 5.500 0 0 1 5.600 2.900 4.500 4.500 0 0 1 2.300 7.500M4 4l16 16"/>',
    sync: '<path d="M19 11a7 7 0 0 0-12.500-3.500L4.500 10M4.500 5.500V10H9M5 13a7 7 0 0 0 12.500 3.500l2-2.500M19.500 18.500V14H15"/>',
    alert: '<path d="M12 4 2.800 19.500h18.400zM12 10v4.500M12 17h.01"/>',
    book: '<path d="M12 6.500C10 5 7 4.500 3.500 4.800v13.400C7 18 10 18.500 12 20c2-1.500 5-2 8.500-1.800V4.800C17 4.500 14 5 12 6.500zM12 6.500V20"/>',
  };
  const icon = (name) =>
    `<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

  // ---------- Chapters ----------
  // The chapters of the family's printed cookbook. A recipe's tags decide its
  // chapter, first match wins, so new recipes file themselves.
  const CHAPTERS = [
    { key: "starters", name: "Appetizers & Beverages", tags: ["appetizer", "beverage", "drink"] },
    { key: "soups", name: "Soups & Salads", tags: ["soup", "salad"], unless: ["dessert"] },
    { key: "sides", name: "Vegetables & Side Dishes", tags: ["side dish", "side", "vegetable"] },
    { key: "mains", name: "Main Dishes", tags: ["main dish", "main", "dinner", "lunch", "supper"] },
    { key: "desserts", name: "Desserts", tags: ["dessert", "frosting", "candy", "cookie", "cake", "pie"], },
    { key: "breads", name: "Breads & Breakfasts", tags: ["bread", "breakfast", "brunch"] },
    { key: "starters", name: "Appetizers & Beverages", tags: ["snack"] },
    { key: "misc", name: "Miscellaneous", tags: [] },
  ];
  const CHAPTER_ORDER = ["starters", "soups", "sides", "mains", "breads", "desserts", "misc"];
  const chapterName = (key) => CHAPTERS.find((c) => c.key === key).name;

  function chapterOf(r) {
    const tags = (r.tags || []).map((t) => String(t).trim().toLowerCase());
    const has = (word) => tags.some((t) => t === word || t === `${word}s` || t === `${word}es`);
    const found = CHAPTERS.find((c) => c.tags.some(has) && !(c.unless || []).some(has));
    return (found || { key: "misc" }).key;
  }

  // "Krissy Campbell, Jo Garbini" is two cooks.
  const cooksOf = (r) => String(r.source || "").split(",").map((c) => c.trim()).filter(Boolean);

  // ---------- Storage ----------
  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      // Older versions also copied account recipes here; those have an owner
      // and belong to the account, not to this device.
      return raw ? JSON.parse(raw).filter((r) => !r.ownerId) : [];
    } catch { return []; }
  }
  function save() {
    if (cloudMode) return;
    localStorage.setItem(STORE_KEY, JSON.stringify(recipes));
  }
  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  // ---------- Whose recipes ----------
  // Friends' recipes stay apart from `recipes`, so nothing that edits, backs up
  // or imports the user's own cookbook can touch them.
  const shelves = new Map(); // friend uid -> { recipes, loaded, stop }
  let friendsKnown = false; // the friends list itself has arrived

  const friendRecipes = () => [...shelves.values()].flatMap((s) => s.recipes);
  const isMine = (r) => recipes.includes(r);
  const findRecipe = (id) => recipes.find((r) => r.id === id) || friendRecipes().find((r) => r.id === id);
  const friendName = (uid) => (friendsCache.find((f) => f.uid === uid) || {}).username || "A friend";
  const hasAccount = () => cloudMode && !!(Cloud.getCurrentUser() || Cloud.rememberedUser() || {}).username;
  const currentScope = () => (hasAccount() ? scope : "mine");
  const friendsLoaded = () => !hasAccount() || (friendsKnown && [...shelves.values()].every((s) => s.loaded));

  // feedAt is set when the owner posts a recipe. Only posts reach the feed, so
  // sharing a whole cookbook does not pour every recipe into it.
  const isPosted = (r) => !!r.feedAt && ["friends", "public"].includes(r.visibility);

  function pool() {
    if (person) return (shelves.get(person) || { recipes: [] }).recipes;
    if (currentScope() === "mine") return recipes;
    const everything = [...recipes, ...friendRecipes()];
    return currentScope() === "feed"
      ? everything.filter(isPosted).sort((a, b) => b.feedAt - a.feedAt)
      : everything.sort(byNewest);
  }
  function poolLoaded() {
    if (person) return friendsLoaded();
    return recipesLoaded && (currentScope() === "mine" || friendsLoaded());
  }

  function setScope(next) {
    scope = next;
    try { localStorage.setItem(SCOPE_KEY, next); } catch { /* only forgets the choice */ }
  }

  // ---------- Cloud sync (via cloud.js) ----------
  let unsubMyRecipes = null;
  let syncMeta = null; // { fromCache, pending } from the last recipe snapshot

  // Firestore keeps a write made offline and sends it later, but its promise
  // only resolves once the server has it. Waiting on that would freeze the
  // editor in a kitchen with no signal, so stop waiting after a few seconds.
  // Resolves "saved" or "queued"; rejects if the server refuses in time.
  async function settle(write) {
    let moved = false;
    write.catch((err) => {
      if (!moved) return;
      console.error(err);
      toast("A change couldn't be synced. Please check that recipe.");
    });
    if (!navigator.onLine) { moved = true; return "queued"; }
    const result = await Promise.race([
      write.then(() => "saved"),
      new Promise((resolve) => setTimeout(() => resolve("queued"), 4000)),
    ]);
    moved = result === "queued";
    return result;
  }

  // Friends, collections and share links need the server to answer.
  function needsConnection() {
    if (navigator.onLine) return false;
    toast("You're offline. Try this again when you're connected.");
    return true;
  }

  function refreshSyncStatus() {
    if (!cloudMode || !syncMeta) return;
    if (!navigator.onLine) setSyncStatus("offline", syncMeta.pending ? "Offline, will sync later" : "Offline");
    else if (syncMeta.pending) setSyncStatus("syncing", "Saving…");
    else if (syncMeta.fromCache) setSyncStatus("syncing", "Syncing…");
    else setSyncStatus("synced", "Synced");
  }

  function setSyncStatus(state, label) {
    const el = $("#syncStatus");
    if (!el) return;
    if (!state) { el.hidden = true; return; }
    el.hidden = false;
    el.dataset.state = state;
    const icons = { syncing: "sync", synced: "cloud", error: "alert", offline: "offline", "signed-out": "account" };
    el.innerHTML = `${icon(icons[state])} <span class="sync-label">${esc(label)}</span>`;
    el.title = label;
    el.setAttribute("aria-label", label);
  }

  function cloudInit() {
    if (!window.Cloud || !Cloud.ready()) return;
    Cloud.init();
    Cloud.onAuthChange((user) => {
      updateAuthUI(user);
      if (unsubMyRecipes) { unsubMyRecipes(); unsubMyRecipes = null; }
      syncMeta = null;
      updateStorageUI(!!user);
      if (!user) {
        // Also tear down the friends/requests/collections listeners on
        // sign-out — otherwise they keep streaming Firestore updates for
        // the just-signed-out user indefinitely, since initFriendsUI()/
        // initCollectionsUI() only clean up their OWN previous subscription
        // on the next sign-in, not on sign-out itself.
        if (unsubFriends) { unsubFriends(); unsubFriends = null; }
        if (unsubRequests) { unsubRequests(); unsubRequests = null; }
        if (unsubCollections) { unsubCollections(); unsubCollections = null; }
        if (unsubShareAll) { unsubShareAll(); unsubShareAll = null; }
        shareAll = false;
        clearShelves();
        person = "";
        cloudMode = false;
        recipes = load();
        recipesLoaded = true;
        setSyncStatus("signed-out", "Sign in");
        // Leave an account recipe on sign-out, but not one kept on this device.
        if (!viewingId || !recipes.some((r) => r.id === viewingId)) goHome();
        openLinkedRecipe();
        return;
      }
      if (!cloudMode) {
        // Coming from the signed-out view: this device's own recipes step aside
        // (still stored) while the account's are fetched.
        cloudMode = true;
        recipes = [];
        recipesLoaded = false;
        if (viewingId) goHome();
        renderFilters();
        renderGrid();
      }
      if (user.unreachable) {
        // No connection and nothing remembered: cloud.js retries by itself.
        recipes = [];
        recipesLoaded = false;
        setSyncStatus("offline", "Offline");
        renderFilters();
        renderGrid();
        return;
      }
      // Auth session exists but there's no users/{uid} profile doc. This is a
      // permanent dead end, not a slow load — signUp() can create the Auth
      // account and then fail to write the profile, leaving an account that
      // signs in fine but can never sync. Surface it and offer the repair
      // instead of returning silently (which stranded the user on an
      // indefinite "Syncing..." with a "(loading...)" name and no way out).
      if (!user.username) {
        recipes = [];
        recipesLoaded = true;
        renderFilters();
        renderGrid();
        setSyncStatus("error", "Finish account setup");
        openAccountSettings();
        return;
      }

      setSyncStatus("syncing", "Syncing…");
      unsubMyRecipes = Cloud.watchMyRecipes(
        (myRecipes, meta) => {
          syncMeta = meta;
          refreshSyncStatus();
          // An empty offline copy says nothing about what the account holds.
          if (!myRecipes.length && meta.fromCache && !recipesLoaded) { renderGrid(); return; }
          recipesLoaded = true;
          updateRecipes(myRecipes);
          if (myRecipes.length && window.PWA) PWA.keepStorage();
        },
        (err) => { console.error(err); setSyncStatus("error", "Sync error"); }
      );
      initFriendsUI();
      initCollectionsUI();
    });
  }

  // Newest first; recipes with no date (older imports) follow, by name.
  function byNewest(a, b) {
    return (Number(b.created) || 0) - (Number(a.created) || 0) ||
      String(a.title).localeCompare(String(b.title));
  }

  function updateRecipes(next) {
    redrawAfter(() => { recipes = next.sort(byNewest); });
  }

  // Snapshots also arrive when only the sync state changed, so redraw the open
  // recipe only when it is really different: no lost place while cooking.
  function redrawAfter(change) {
    const before = viewingId && JSON.stringify(findRecipe(viewingId));
    change();
    if (viewingId) {
      const now = findRecipe(viewingId);
      if (!now) goHome();
      else if (JSON.stringify(now) !== before) renderRecipeView({ keepScroll: true });
    } else if (!$("#gridView").hidden) {
      renderFilters();
      renderGrid();
    }
    openLinkedRecipe();
  }

  function updateStorageUI(signedIn) {
    // This only ever cleared the device, so with an account it looked like it
    // deleted everything and then everything came back.
    $('[data-action="clearAll"]').hidden = signedIn;
    $("#storageNote").textContent = signedIn
      ? "Your recipes are saved to your account and on this device."
      : "Your recipes are saved right here in your browser.";
  }

  // Three states, not two: signed out, signed in with a usable profile, and
  // signed in with a missing profile doc (needsProfile) - the last of which
  // used to render as a signed-in user named "(loading...)" forever.
  function updateAuthUI(user) {
    const signedIn = !!user;
    const needsProfile = signedIn && !user.username;
    $("#authSignedOut").hidden = signedIn;
    $("#authSignedIn").hidden = !signedIn || needsProfile;
    $("#authNeedsProfile").hidden = !needsProfile;
    if (needsProfile) {
      $("#profileEmail").textContent = user.email;
      return;
    }
    if (signedIn) {
      $("#authEmail").textContent = user.email;
      $("#authUsername").textContent = user.username;
    }
  }

  const USERNAME_RE = /^[a-z0-9_]{3,20}$/i;
  const USERNAME_HINT = "Username must be 3-20 letters, numbers, or underscores.";

  async function submitProfileForm(e) {
    e.preventDefault();
    const err = $("#profileError");
    const btn = $("#profileSubmit");
    const username = e.target.username.value.trim();
    if (!USERNAME_RE.test(username)) {
      err.textContent = USERNAME_HINT;
      err.hidden = false;
      return;
    }
    err.hidden = true;
    btn.disabled = true;
    btn.textContent = "Finishing…";
    try {
      await Cloud.completeProfile(username);
      closeAccountSettings();
      toast("Account setup complete");
    } catch (e2) {
      err.textContent = e2.message;
      err.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = "Finish Setup";
    }
  }

  function showChangeUsername(show) {
    const form = $("#changeUsernameForm");
    form.hidden = !show;
    $("#changeUsernameBtn").hidden = show;
    $("#changeUsernameError").hidden = true;
    form.reset();
    if (show) {
      // Prefill with the current name so the field reads as "edit this"
      // rather than a blank box, and select it so typing replaces it.
      const user = Cloud.getCurrentUser();
      const input = $("#f-new-username");
      input.value = (user && user.username) || "";
      input.focus();
      input.select();
    }
  }

  async function submitChangeUsername(e) {
    e.preventDefault();
    const err = $("#changeUsernameError");
    const btn = $("#changeUsernameSubmit");
    const username = e.target.username.value.trim();
    const current = Cloud.getCurrentUser();
    if (!USERNAME_RE.test(username)) {
      err.textContent = USERNAME_HINT;
      err.hidden = false;
      return;
    }
    if (current && username === current.username) {
      showChangeUsername(false);
      return;
    }
    err.hidden = true;
    btn.disabled = true;
    btn.textContent = "Saving…";
    try {
      await Cloud.changeUsername(username);
      showChangeUsername(false);
      toast(`You're now ${username}`);
    } catch (e2) {
      err.textContent = e2.message;
      err.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = "Save Username";
    }
  }

  function openAccountSettings() {
    $("#authError").hidden = true;
    $("#authForm").reset();
    $("#auth-password").type = "password";
    $("#toggleAuthPassword").checked = false;
    $("#profileError").hidden = true;
    $("#profileForm").reset();
    showChangeUsername(false);
    setAuthMode("signin");
    updateAuthUI(Cloud.getCurrentUser());
    openModal("accountModal", closeAccountSettings);
  }
  function closeAccountSettings() {
    closeModal("accountModal");
  }

  function setAuthMode(mode) {
    $("#authForm").dataset.mode = mode;
    $$(".auth-tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === mode));
    $("#usernameField").hidden = mode !== "signup";
    $("#authSubmit").textContent = mode === "signup" ? "Create Account" : "Sign In";
  }

  async function submitAuthForm(e) {
    e.preventDefault();
    if (!window.Cloud || !Cloud.ready()) { showAuthError("Cloud sync isn't configured yet."); return; }
    const form = e.target;
    const email = form.email.value.trim();
    const password = form.password.value;
    const mode = form.dataset.mode;
    try {
      if (mode === "signup") {
        const username = form.username.value.trim();
        if (!USERNAME_RE.test(username)) {
          showAuthError(USERNAME_HINT);
          return;
        }
        await Cloud.signUp({ email, password, username });
        toast("Account created");
      } else {
        await Cloud.signIn({ email, password });
        toast("Signed in");
      }
      closeAccountSettings();
    } catch (err) {
      showAuthError(err.message);
    }
  }

  function showAuthError(msg) {
    const el = $("#authError");
    el.textContent = msg;
    el.hidden = false;
  }

  function signOutCloud() {
    Cloud.signOut().then(() => toast("Signed out"));
  }

  // ---------- Helpers ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const lines = (s = "") => s.split("\n").map(l => l.trim()).filter(Boolean);

  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (t.hidden = true), 2600);
  }

  // ---------- Modals ----------
  // Android's Back button closes the open modal instead of the app, where the
  // browser supports it (CloseWatcher). It also covers Esc there.
  const openModals = new Map(); // id -> { close, watcher }

  function openModal(id, close) {
    $(`#${id}`).hidden = false;
    if (openModals.has(id)) return;
    const entry = { close, watcher: null };
    openModals.set(id, entry);
    if (!window.CloseWatcher) return;
    const watch = () => {
      entry.watcher = new CloseWatcher();
      entry.watcher.onclose = () => {
        entry.watcher = null;
        close();
        if (openModals.get(id) === entry) watch(); // the user chose to stay
      };
    };
    watch();
  }

  function closeModal(id) {
    const el = $(`#${id}`);
    if (el) el.hidden = true;
    const entry = openModals.get(id);
    openModals.delete(id);
    if (entry && entry.watcher) {
      entry.watcher.onclose = null;
      entry.watcher.destroy();
    }
  }

  // ---------- Navigation ----------
  // Each recipe or friend page is a browser history entry, so the phone's
  // Back button and swipe go back a page instead of leaving the app.
  let homeScroll = 0;
  let personScroll = 0;
  let goingHome = false; // a jump back to the grid is already under way
  let sharedMode = false;
  const homeUrl = () => location.pathname + location.search;

  function pushView(state, hash = "") {
    const current = history.state || {};
    if (!$("#gridView").hidden) {
      if (person) personScroll = window.scrollY;
      else homeScroll = window.scrollY;
    }
    if (current.view === state.view && current.id === state.id && current.person === state.person) return;
    history.pushState({ ...state, depth: (current.depth || 0) + 1 }, "", homeUrl() + hash);
  }

  window.addEventListener("popstate", (e) => {
    goingHome = false;
    if (sharedMode) return;
    const state = e.state || {};
    if (person !== (state.person || "")) activeChapter = activeTag = activeCook = "";
    person = state.person || "";
    if (state.view === "recipe" && findRecipe(state.id)) {
      viewingId = state.id;
      viewMode = "card";
      renderRecipeView();
    } else {
      renderHome();
    }
  });

  // A reload, or the app being restored by the phone, lands on #recipe=<id>
  // before the recipes have arrived. Open it once they do.
  let linkedRecipe = (location.hash.match(/^#recipe=(.+)$/) || [])[1];
  function openLinkedRecipe() {
    if (!linkedRecipe || !recipesLoaded) return;
    const id = decodeURIComponent(linkedRecipe);
    const found = findRecipe(id);
    if (!found && !friendsLoaded()) return; // it may be a friend's
    linkedRecipe = null;
    person = "";
    history.replaceState(null, "", homeUrl());
    if (found) showRecipe(id);
  }

  // ---------- Rendering: grid ----------
  // Tags worth offering inside the open chapter: shared by at least two of its
  // recipes, but not by all of them.
  function chapterTags() {
    const inside = pool().filter((r) => chapterOf(r) === activeChapter);
    const counts = new Map();
    inside.forEach((r) => new Set(r.tags || []).forEach((t) => counts.set(t, (counts.get(t) || 0) + 1)));
    const own = CHAPTERS.filter((c) => c.key === activeChapter).flatMap((c) => c.tags);
    return [...counts].filter(([t, n]) => n > 1 && n < inside.length &&
      (own.length > 1 && activeChapter === "soups" || !own.includes(t.toLowerCase())))
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t);
  }

  function renderFilters() {
    const used = new Set(pool().map(chapterOf));
    if (activeChapter && !used.has(activeChapter)) activeChapter = "";
    const bar = $("#tagFilters");
    bar.innerHTML = ["", ...CHAPTER_ORDER.filter((k) => used.has(k))].map((k) =>
      `<button class="tab ch-${k || "all"}" data-chapter="${k}" aria-pressed="${k === activeChapter}">${k ? esc(chapterName(k)) : "All"}</button>`
    ).join("");
    // Tabs would be noise in a cookbook that has only one chapter so far.
    const feed = !person && currentScope() === "feed";
    $("#filterbar").style.display = used.size > 1 && !feed && !$("#gridView").hidden ? "" : "none";
    const open = $('.tab[aria-pressed="true"]', bar);
    if (open) bar.scrollLeft = open.offsetLeft - (bar.clientWidth - open.offsetWidth) / 2;
  }

  // Shows the grid narrowed to one thing, from a tag or a cook's name.
  function showOnly({ chapter = "", tag = "", cook = "" }) {
    activeChapter = chapter;
    activeTag = tag;
    activeCook = cook;
    searchTerm = "";
    $("#searchInput").value = "";
    if (person && !$("#gridView").hidden) { // stay on the friend's page
      personScroll = 0;
      renderHome();
      return;
    }
    homeScroll = 0;
    goHome();
  }

  function openScope(next) {
    setScope(next);
    if (next === "feed") feedSeenBefore = feedSeen();
    showOnly({});
  }

  // Above the grid: whose recipes these are, and the way to other people's.
  function renderScope() {
    const now = currentScope();
    const back = $("#personBack");
    back.hidden = !person;
    if (person) back.innerHTML = `${icon("back")} ${SCOPES[now]}`;

    const bar = $("#scopeSwitch");
    bar.hidden = !hasAccount() || !!person;
    const fresh = bar.hidden || now === "feed" ? 0
      : friendRecipes().filter((r) => isPosted(r) && r.feedAt > feedSeen()).length;
    bar.innerHTML = Object.entries({ mine: "Mine", all: "All", feed: "Friends' feed" }).map(([key, label]) =>
      `<button type="button" data-scope="${key}" class="${key === now ? "active" : ""}" aria-pressed="${key === now}">${label}${
        key === "feed" && fresh ? `<span class="count-dot">${fresh}<span class="sr-only"> new</span></span>` : ""}</button>`).join("");

    const people = $("#people");
    people.hidden = !!person || now !== "all" || !!searchTerm || !friendsCache.length;
    people.innerHTML = people.hidden ? "" : friendsCache.map((f) =>
      `<button type="button" class="chip" data-person="${esc(f.uid)}">${icon("friends")}${esc(f.username)}'s recipes</button>`).join("");
  }

  function filtered() {
    const term = searchTerm.toLowerCase();
    return pool().filter(r => {
      if (activeChapter && chapterOf(r) !== activeChapter) return false;
      if (activeTag && !(r.tags || []).includes(activeTag)) return false;
      if (activeCook && !cooksOf(r).includes(activeCook)) return false;
      if (!term) return true;
      const hay = [r.title, r.description, (r.tags || []).join(" "),
        (r.ingredients || []).join(" "), r.source].join(" ").toLowerCase();
      return hay.includes(term);
    });
  }

  function cardHtml(r) {
    const cooks = cooksOf(r).join(", ");
    const theirs = shelves.has(r.ownerId);
    const seenBy = !theirs && { friends: ["friends", "Friends can see this"], public: ["globe", "Anyone can see this"] }[r.visibility];
    const meta = [
      r.cookTime || r.prepTime ? `<span>${icon("clock")}${esc(r.cookTime || r.prepTime)}</span>` : "",
      seenBy ? `<span title="${seenBy[1]}">${icon(seenBy[0])}<span class="sr-only">${seenBy[1]}</span></span>` : "",
      theirs && !person ? `<span title="Shared with you by ${esc(friendName(r.ownerId))}">${icon("friends")}${esc(friendName(r.ownerId))}</span>` : "",
    ].join("");
    return `
      <article class="card ch-${chapterOf(r)}" data-id="${esc(r.id)}" tabindex="0" role="button" aria-label="${esc(r.title)}">
        ${r.image ? `<div class="card-photo"><img src="${esc(r.image)}" loading="lazy" alt="" /></div>` : ""}
        <div class="card-body">
          <h3 class="card-title">${esc(r.title)}</h3>
          <div class="card-foot">
            ${cooks ? `<p class="card-from"><span>from</span> ${esc(cooks)}</p>` : `<p class="card-desc">${esc(r.description)}</p>`}
            ${meta ? `<div class="card-meta">${meta}</div>` : ""}
          </div>
        </div>
      </article>`;
  }

  function renderGrid() {
    const grid = $("#recipeGrid");
    const empty = $("#emptyState");
    const list = filtered();
    const shelf = pool();
    const feed = !person && currentScope() === "feed";
    renderScope();

    const narrowed = activeTag || activeCook;
    $("#gridTitle").textContent =
      searchTerm ? `Results for “${searchTerm}”` :
      activeCook ? `From ${activeCook}` :
      activeChapter ? chapterName(activeChapter) :
      activeTag || (person ? `${friendName(person)}'s Recipes` : hasAccount() ? SCOPES[scope] : "All Recipes");
    const cooks = new Set(shelf.flatMap(cooksOf)).size;
    $("#gridCount").textContent = !shelf.length || feed ? "" :
      `${list.length} recipe${list.length === 1 ? "" : "s"}` +
      (cooks > 1 && list.length === shelf.length ? ` from ${cooks} cooks` : "");

    const refine = $("#refine");
    const chips = activeChapter && !searchTerm ? chapterTags() : [];
    if (activeTag && !chips.includes(activeTag)) chips.unshift(activeTag);
    refine.innerHTML = chips.map((t) =>
      `<button class="chip" data-tag="${esc(t)}" aria-pressed="${t === activeTag}">${esc(t)}${t === activeTag ? icon("close") : ""}</button>`).join("") +
      (narrowed && !activeChapter ? `<button class="chip" data-tag="">Show all recipes</button>` : "");
    refine.hidden = !refine.innerHTML || !shelf.length;

    if (!shelf.length) {
      grid.innerHTML = "";
      empty.hidden = false;
      if (!poolLoaded()) {
        empty.innerHTML = navigator.onLine
          ? `<div class="empty-icon">${icon("book")}</div><h2>Getting your recipes…</h2>`
          : `<div class="empty-icon">${icon("offline")}</div><h2>You're offline</h2>
             <p>Your recipes will show up here once you're connected. After that they work offline too.</p>`;
        return;
      }
      if (person || feed) {
        const [title, text] = person ? ["Nothing here yet", `${esc(friendName(person))} isn't sharing any recipes with you right now.`]
          : friendsCache.length ? ["No posts yet", "Open one of your recipes and choose “Post to friends”. When a friend posts one, it shows up here."]
          : ["Your feed starts with a friend", "Add someone by username. The recipes they post show up here."];
        empty.innerHTML = `<div class="empty-icon">${icon("friends")}</div><h2>${title}</h2><p>${text}</p>
          ${friendsCache.length ? "" : `<div class="actions"><button class="btn btn-primary" id="emptyFriends">Add a friend</button></div>`}`;
        if (!friendsCache.length) $("#emptyFriends").onclick = openFriendsModal;
        return;
      }
      const canSignIn = !cloudMode && window.Cloud && Cloud.ready();
      const canBrowse = currentScope() === "mine" && friendRecipes().length > 0;
      empty.innerHTML = `
        <div class="empty-icon">${icon("book")}</div>
        <h2>Your cookbook is empty</h2>
        <p>${canSignIn ? "Sign in to see your recipes, or add one on this device." : "Add your first recipe to get started."}</p>
        <div class="actions">
          ${canSignIn ? `<button class="btn btn-primary" id="emptySignIn">Sign in</button>` : ""}
          ${canBrowse ? `<button class="btn btn-ghost" id="emptyBrowse">See your friends' recipes</button>` : ""}
          <button class="btn ${canSignIn ? "btn-ghost" : "btn-primary"}" id="emptyAdd">+ Add a recipe</button>
        </div>`;
      $("#emptyAdd").onclick = () => openEditor();
      if (canSignIn) $("#emptySignIn").onclick = openAccountSettings;
      if (canBrowse) $("#emptyBrowse").onclick = () => openScope("all");
      return;
    }

    if (!list.length) {
      grid.innerHTML = "";
      empty.hidden = false;
      empty.innerHTML = `
        <div class="empty-icon">${icon("search")}</div>
        <h2>No matches</h2>
        <p>Try a different search or clear the filter.</p>
        <div class="actions"><button class="btn btn-ghost" id="clearFilters">Clear filters</button></div>`;
      $("#clearFilters").onclick = () => showOnly({});
      return;
    }

    empty.hidden = true;
    if (feed) { renderFeed(grid, list); return; }
    // The full cookbook reads chapter by chapter; anything narrower is one list.
    const whole = !searchTerm && !activeChapter && !narrowed;
    const groups = whole ? CHAPTER_ORDER.map((k) => [k, list.filter((r) => chapterOf(r) === k)]).filter(([, g]) => g.length) : [];
    grid.innerHTML = groups.length > 1
      ? groups.map(([k, group]) => `
        <section class="chapter ch-${k}">
          <h2 class="chapter-title">${esc(chapterName(k))} <span>${group.length}</span></h2>
          <div class="recipe-grid">${group.map(cardHtml).join("")}</div>
        </section>`).join("")
      : `<div class="recipe-grid">${list.map(cardHtml).join("")}</div>`;

    $$(".card", grid).forEach(c =>
      c.addEventListener("click", () => showRecipe(c.dataset.id)));
  }

  // ---------- Rendering: friends' feed ----------
  // Posts newer than the last visit are marked, and counted on the feed's tab.
  const feedSeenKey = () => `pistachio-kitchen-feed-seen-${(Cloud.getCurrentUser() || Cloud.rememberedUser() || {}).uid}`;
  const feedSeen = () => Number(localStorage.getItem(feedSeenKey())) || 0;
  let feedSeenBefore = null; // what "new" is measured from while the feed is open

  function timeAgo(ms) {
    const minutes = Math.floor((Date.now() - ms) / 60000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes} min ago`;
    if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} hr ago`;
    const days = Math.floor(minutes / (24 * 60));
    if (days < 7) return `${days} day${days === 1 ? "" : "s"} ago`;
    const date = new Date(ms);
    return date.toLocaleDateString(undefined, { month: "short", day: "numeric",
      year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
  }

  function renderFeed(grid, posts) {
    if (feedSeenBefore === null) feedSeenBefore = feedSeen();
    grid.innerHTML = `<div class="feed">${posts.map((r) => {
      const mine = isMine(r);
      const name = mine ? "You" : friendName(r.ownerId);
      const about = r.description || (r.ingredients || []).filter((x) => !/:$/.test(x)).slice(0, 5).join(", ");
      return `
        <article class="post">
          <header class="post-head">
            <span class="avatar" aria-hidden="true">${esc((mine ? Cloud.getCurrentUser() || Cloud.rememberedUser() : { username: name }).username[0].toUpperCase())}</span>
            <p>${mine ? "<strong>You</strong>" : `<button type="button" class="post-name" data-person="${esc(r.ownerId)}">${esc(name)}</button>`} posted a recipe
              <span class="post-when">${esc(timeAgo(r.feedAt))}${!mine && r.feedAt > feedSeenBefore ? ` <b class="post-new">New</b>` : ""}</span></p>
          </header>
          ${r.feedNote ? `<p class="post-note">${esc(r.feedNote)}</p>` : ""}
          <div class="card post-card ch-${chapterOf(r)}" data-id="${esc(r.id)}" tabindex="0" role="button" aria-label="${esc(r.title)}">
            ${r.image ? `<div class="card-photo"><img src="${esc(r.image)}" loading="lazy" alt="" /></div>` : ""}
            <div class="post-body">
              <span class="chapter-label">${esc(chapterName(chapterOf(r)))}</span>
              <h2 class="card-title">${esc(r.title)}</h2>
              ${about ? `<p class="post-about">${esc(about)}</p>` : ""}
            </div>
          </div>
        </article>`;
    }).join("")}</div>`;
    $$(".card", grid).forEach((c) => c.addEventListener("click", () => showRecipe(c.dataset.id)));
    $$("[data-person]", grid).forEach((b) => b.onclick = () => showFriend(b.dataset.person));
    const newest = Math.max(0, ...posts.filter((r) => !isMine(r)).map((r) => r.feedAt));
    if (newest > feedSeen()) {
      try { localStorage.setItem(feedSeenKey(), newest); } catch { /* stays marked as new */ }
    }
  }

  // ---------- Posting to friends ----------
  let postingId = null;

  function openPost(r) {
    if (!cloudReady()) return;
    const posted = isPosted(r);
    postingId = r.id;
    $("#postTitle").textContent = posted ? "In your friends' feed" : "Post to friends";
    $("#postAbout").innerHTML = `<strong>${esc(r.title)}</strong> ${posted ? `was posted ${esc(timeAgo(r.feedAt))}.`
      : `will show up in your friends' feed.${(r.visibility || "private") === "private" ? " It's private now, so posting it also lets your friends see it." : ""}`}`;
    $("#f-post-note").value = posted ? r.feedNote || "" : "";
    $("#removePost").hidden = !posted;
    $("#submitPost").textContent = posted ? "Save note" : "Post to feed";
    openModal("postModal", closePost);
  }
  function closePost() { postingId = null; closeModal("postModal"); }

  async function savePost(fields, done) {
    const buttons = $$("#postForm .modal-foot button");
    buttons.forEach((b) => (b.disabled = true));
    try {
      const result = await settle(Cloud.saveRecipe({ id: postingId, ...fields }));
      closePost();
      toast(result === "queued" ? "Saved on this device. It will sync when you're connected." : done);
    } catch (err) {
      console.error(err);
      toast("Couldn't update the feed. Please try again.");
    } finally {
      buttons.forEach((b) => (b.disabled = false));
    }
  }

  function submitPost(e) {
    e.preventDefault();
    const r = recipes.find((x) => x.id === postingId);
    if (!r) { closePost(); return; }
    const feedNote = $("#f-post-note").value.trim();
    if (isPosted(r)) savePost({ feedNote }, "Note saved");
    else savePost({ feedNote, feedAt: Date.now(), visibility: r.visibility === "public" ? "public" : "friends" }, "Posted to your friends' feed");
  }

  // ---------- Rendering: single recipe ----------
  function showRecipe(id) {
    pushView({ view: "recipe", id, person }, `#recipe=${encodeURIComponent(id)}`);
    viewingId = id;
    viewMode = "card";
    renderRecipeView();
  }

  function showPage() {
    $("#gridView").hidden = true;
    $("#filterbar").style.display = "none";
    $("#recipeView").hidden = false;
    document.body.classList.add("reading");
  }

  function renderRecipeView({ keepScroll = false } = {}) {
    const r = findRecipe(viewingId);
    if (!r) return;
    const mine = isMine(r);
    const view = $("#recipeView");
    const from = person ? `${friendName(person)}'s recipes` : hasAccount() ? SCOPES[scope] : "All recipes";

    view.innerHTML = `
      <div class="page-bar">
        <button class="back-link" id="backBtn">${icon("back")} ${esc(from)}</button>
        <div class="view-switch" id="viewSwitch">
          <button data-mode="card" class="${viewMode === "card" ? "active" : ""}">Full recipe</button>
          <button data-mode="index" class="${viewMode === "index" ? "active" : ""}">Index card</button>
        </div>
      </div>
      ${mine ? "" : `<p class="shared-by">${icon("friends")}<span>Shared with you by <button type="button" class="cook" id="ownerBtn">${esc(friendName(r.ownerId))}</button>${
        isPosted(r) && r.feedNote ? `<span class="shared-note">${esc(r.feedNote)}</span>` : ""}</span></p>`}
      <div id="recipeBody"></div>
    `;

    $("#recipeBody").innerHTML = viewMode === "index" ? recipeIndexCardHtml(r) : recipeCardHtml(r, { linked: true });
    if (!mine) {
      $("#ownerBtn").onclick = () => showFriend(r.ownerId);
      // Friends can look, cook, print and copy. Collections stay with the owner
      // too: only they may write the count a shared collection keeps on a recipe.
      $$("#editBtn, #deleteBtn, #addToCollectionBtn", view).forEach((b) => b.remove());
    }
    // Chapters, tags and cooks lead to a shelf that holds this recipe too.
    const narrow = (to) => { if (hasAccount() && (!mine || scope === "feed")) setScope("all"); showOnly(to); };
    $$("#recipeBody [data-chapter]").forEach((b) => b.onclick = () => narrow({ chapter: b.dataset.chapter }));
    $$("#recipeBody [data-tag]").forEach((b) => b.onclick = () => narrow({ tag: b.dataset.tag }));
    $$("#recipeBody [data-cook]").forEach((b) => b.onclick = () => narrow({ cook: b.dataset.cook }));
    const postBtn = $("#postBtn");
    if (postBtn) {
      postBtn.hidden = !mine || !hasAccount();
      postBtn.innerHTML = isPosted(r) ? `${icon("check")} In friends' feed` : `${icon("friends")} Post to friends`;
      postBtn.onclick = () => openPost(r);
    }

    showPage();
    if (!keepScroll) window.scrollTo({ top: 0, behavior: "instant" });
    if (viewMode === "card") bindCooking(r.id);
    else setCooking(false);

    $("#backBtn").onclick = goBack;
    $$("#viewSwitch button").forEach(b => b.onclick = () => {
      viewMode = b.dataset.mode;
      renderRecipeView();
    });

    const printBtn = $("#printBtn");
    if (printBtn) printBtn.onclick = () => window.print();
    const editBtn = $("#editBtn");
    if (editBtn) editBtn.onclick = () => openEditor(r.id);
    const deleteBtn = $("#deleteBtn");
    if (deleteBtn) deleteBtn.onclick = () => deleteRecipe(r.id);
    const shareBtn = $("#shareBtn");
    if (shareBtn) shareBtn.onclick = () => shareRecipe(r);
    const addToCollectionBtn = $("#addToCollectionBtn");
    if (addToCollectionBtn) addToCollectionBtn.onclick = () => openAddToCollection(r.id);
  }

  // ---------- Cooking ----------
  // Tapping an ingredient or step ticks it off. Ticks are kept for the last
  // recipe cooked, so they survive the phone closing the app mid-recipe.
  const TICKS_KEY = "pistachio-kitchen-ticks";
  const TICKS_LAST_MS = 12 * 60 * 60 * 1000;

  function loadTicks(id) {
    try {
      const t = JSON.parse(localStorage.getItem(TICKS_KEY));
      return new Set(t && t.id === id && Date.now() - t.at < TICKS_LAST_MS ? t.done : []);
    } catch { return new Set(); }
  }
  function saveTicks(id, done) {
    try {
      localStorage.setItem(TICKS_KEY, JSON.stringify({ id, at: Date.now(), done: [...done] }));
    } catch { /* not worth interrupting cooking */ }
  }

  function bindCooking(id) {
    const done = loadTicks(id);
    const reset = $("#resetTicks");
    const items = $$("#recipeBody .tickable");
    const draw = () => {
      items.forEach((li) => li.setAttribute("aria-checked", String(done.has(li.dataset.tick))));
      reset.hidden = !done.size;
    };
    items.forEach((li) => {
      const toggle = () => {
        const key = li.dataset.tick;
        if (!done.delete(key)) done.add(key);
        saveTicks(id, done);
        draw();
      };
      li.addEventListener("click", toggle);
      li.addEventListener("keydown", (e) => {
        if (e.key === " " || e.key === "Enter") { e.preventDefault(); toggle(); }
      });
    });
    reset.onclick = () => { done.clear(); saveTicks(id, done); draw(); };
    draw();
    $("#cookBtn").onclick = () => setCooking(!document.body.classList.contains("cooking"));
    setCooking(document.body.classList.contains("cooking"));
  }

  // Cook mode: bigger text, nothing but the recipe, and the screen stays on.
  let wakeLock = null;
  async function keepScreenOn() {
    if (!("wakeLock" in navigator) || wakeLock) return;
    try {
      const lock = await navigator.wakeLock.request("screen");
      if (wakeLock || !document.body.classList.contains("cooking")) { lock.release(); return; }
      wakeLock = lock;
      lock.addEventListener("release", () => { if (wakeLock === lock) wakeLock = null; });
    } catch { /* low battery or unsupported: cook mode still works */ }
  }
  function setCooking(on) {
    document.body.classList.toggle("cooking", on);
    const btn = $("#cookBtn");
    if (btn) {
      btn.innerHTML = on ? `${icon("check")} Done cooking` : `${icon("pot")} Cook mode`;
      btn.setAttribute("aria-pressed", String(on));
    }
    if (on) keepScreenOn();
    else if (wakeLock) { wakeLock.release(); wakeLock = null; }
  }
  // The phone drops the lock whenever the app is in the background.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && document.body.classList.contains("cooking")) keepScreenOn();
  });

  // Sets the amount apart from the ingredient, so it can be read at a glance.
  const AMOUNT = /^[\d¼½¾⅓⅔⅛⅜⅝⅞][\d¼½¾⅓⅔⅛⅜⅝⅞\s./–-]*(?:(?:to|or)\s[\d¼½¾⅓⅔⅛⅜⅝⅞][\d¼½¾⅓⅔⅛⅜⅝⅞\s./–-]*)?(?:(?:cups?|tbsp?|tsp|teaspoons?|tablespoons?|oz|ounces?|lbs?|pounds?|cloves?|cans?|sticks?|cubes?|packages?|packets?|quarts?|gallons?|g|ml)\b\.?)?/i;
  function ingredientHtml(text) {
    const amount = (String(text).match(AMOUNT) || [""])[0].trimEnd();
    return amount ? `<b>${esc(amount)}</b>${esc(text.slice(amount.length))}` : esc(text);
  }

  // linked: chapter, tags and cooks lead back into this cookbook. Off when
  // showing somebody else's recipe.
  function recipeCardHtml(r, { linked = false } = {}) {
    const tick = (key, html) =>
      `<li class="tickable" data-tick="${key}" role="checkbox" aria-checked="false" tabindex="0"><span>${html}</span></li>`;
    const link = (kind, value, label, cls) => linked
      ? `<button class="${cls}" data-${kind}="${esc(value)}">${esc(label)}</button>`
      : `<span class="${cls}">${esc(label)}</span>`;
    const chapter = chapterOf(r);
    const cooks = cooksOf(r);
    const stats = [["Prep", r.prepTime], ["Cook", r.cookTime], ["Serves", r.servings]].filter(([, v]) => v);
    return `
      <div class="sheet ch-${chapter}">
      <div class="recipe-top${r.image ? "" : " no-photo"}">
        ${r.image ? `<div class="recipe-hero"><img src="${esc(r.image)}" alt="${esc(r.title)}" /></div>` : ""}
        <div class="recipe-headline">
          ${link("chapter", chapter, chapterName(chapter), "chapter-label")}
          <h1>${esc(r.title)}</h1>
          ${cooks.length ? `<p class="from-kitchen">From the kitchen of ${cooks.map((c) => link("cook", c, c, "cook")).join(cooks.length > 2 ? ", " : " & ")}</p>` : ""}
          ${r.description ? `<p class="desc">${esc(r.description)}</p>` : ""}
          ${stats.length ? `<div class="recipe-stats">${stats.map(([label, value]) => `<div class="stat"><div class="label">${label}</div><div class="value">${esc(value)}</div></div>`).join("")}</div>` : ""}
          <div class="recipe-actions">
            <button class="btn btn-primary" id="cookBtn" aria-pressed="false">${icon("pot")} Cook mode</button>
            <button class="btn btn-ghost" id="postBtn" hidden></button>
            <button class="btn btn-ghost" id="shareBtn">${icon("share")} Share</button>
            <button class="btn btn-ghost" id="printBtn">${icon("print")} Print</button>
            <button class="btn btn-ghost" id="addToCollectionBtn">${icon("folder")} Collect</button>
            <button class="btn btn-ghost" id="editBtn">${icon("edit")} Edit</button>
            <button class="btn btn-ghost btn-danger" id="deleteBtn">${icon("trash")} Delete</button>
          </div>
        </div>
      </div>
      <div class="recipe-cols">
        <div>
          <h3>Ingredients</h3>
          <ul class="ingredients-list">
            ${(r.ingredients || []).map((x, n) => /:$/.test(x) ? `<li class="ingredient-heading">${esc(x)}</li>` : tick(`i${n}`, ingredientHtml(x))).join("") || "<li>No ingredients listed</li>"}
          </ul>
          <button class="btn btn-ghost btn-inline" id="resetTicks" hidden>Clear ticks</button>
        </div>
        <div>
          <h3>Steps</h3>
          <ol class="steps-list">
            ${(r.steps || []).map((x, n) => tick(`s${n}`, esc(x))).join("") || "<li>No steps listed</li>"}
          </ol>
        </div>
      </div>
      ${r.notes ? `<div class="recipe-notes"><h3>Notes</h3><p>${esc(r.notes)}</p></div>` : ""}
      ${(r.tags || []).length ? `<div class="card-tags">${r.tags.map((t) => link("tag", t, t, "tag")).join("")}</div>` : ""}
      </div>
    `;
  }

  function recipeIndexCardHtml(r) {
    const procedure = (r.steps || []).join(" ");
    return `
      <div class="index-card ch-${chapterOf(r)}">
        <div class="ic-head">
          <h1 class="ic-title">${esc(r.title)}</h1>
          ${r.source ? `<span class="ic-source">(${esc(r.source)})</span>` : ""}
        </div>
        ${r.image ? `<div class="ic-photo"><img src="${esc(r.image)}" loading="lazy" alt="${esc(r.title)}" /></div>` : ""}
        <div class="ic-cols">
          <div class="ic-ingredients">
            <h3>Ingredients:</h3>
            <ul>
              ${(r.ingredients || []).map(i => `<li>${esc(i)}</li>`).join("") || "<li>No ingredients listed</li>"}
            </ul>
          </div>
          <div class="ic-procedure">
            <div class="ic-proc-box">
              <p><strong class="ic-proc-label">Procedure:</strong> ${procedure ? esc(procedure) : "No procedure listed."}</p>
            </div>
          </div>
        </div>
        ${r.notes ? `<div class="ic-notes">${esc(r.notes)}</div>` : ""}
        <div class="recipe-actions" style="margin-top:26px">
          <button class="btn btn-primary" id="printBtn">${icon("print")} Print</button>
          <button class="btn btn-ghost" id="shareBtn">${icon("share")} Share</button>
          <button class="btn btn-ghost" id="editBtn">${icon("edit")} Edit</button>
          <button class="btn btn-ghost btn-danger" id="deleteBtn">${icon("trash")} Delete</button>
        </div>
      </div>
    `;
  }

  function renderHome() {
    viewingId = null;
    setCooking(false);
    $("#recipeView").hidden = true;
    $("#gridView").hidden = false;
    document.body.classList.remove("reading");
    renderFilters();
    renderGrid();
    window.scrollTo({ top: person ? personScroll : homeScroll, behavior: "instant" });
  }

  function goBack() {
    if ((history.state || {}).depth) history.back();
    else goHome();
  }

  function goHome() {
    const depth = (history.state || {}).depth || 0;
    person = "";
    renderHome();
    if (depth && !goingHome) { goingHome = true; history.go(-depth); }
  }

  // ---------- Share ----------
  async function shareRecipe(r) {
    const text = recipeToText(r);
    if (navigator.share) {
      try { await navigator.share({ title: r.title, text }); return; } catch (err) { if (err.name === "AbortError") return; }
    }
    try {
      await navigator.clipboard.writeText(text);
      toast("Recipe copied to clipboard");
    } catch {
      // fallback: download as .txt
      downloadFile(`${r.title}.txt`, text, "text/plain");
    }
  }

  function recipeToText(r) {
    const parts = [r.title.toUpperCase() + (r.source ? ` (${r.source})` : ""), ""];
    if (r.description) parts.push(r.description, "");
    const meta = [r.prepTime && `Prep: ${r.prepTime}`, r.cookTime && `Cook: ${r.cookTime}`, r.servings && `Serves: ${r.servings}`].filter(Boolean);
    if (meta.length) parts.push(meta.join("  |  "), "");
    if ((r.ingredients || []).length) parts.push("INGREDIENTS", ...r.ingredients.map(i => "• " + i), "");
    if ((r.steps || []).length) parts.push("STEPS", ...r.steps.map((s, i) => `${i + 1}. ${s}`), "");
    if (r.notes) parts.push("NOTES", r.notes);
    return parts.join("\n");
  }

  // ---------- Editor modal ----------
  function openEditor(id = null) {
    editingId = id;
    const form = $("#recipeForm");
    form.reset();
    $("#imagePreview").hidden = true;
    delete form.dataset.image;

    if (id) {
      const r = recipes.find(x => x.id === id);
      $("#editorTitle").textContent = "Edit Recipe";
      form.title.value = r.title || "";
      form.source.value = r.source || "";
      form.visibility.value = r.visibility || "private";
      form.description.value = r.description || "";
      form.prepTime.value = r.prepTime || "";
      form.cookTime.value = r.cookTime || "";
      form.servings.value = r.servings || "";
      form.tags.value = (r.tags || []).join(", ");
      form.ingredients.value = (r.ingredients || []).join("\n");
      form.steps.value = (r.steps || []).join("\n");
      form.notes.value = r.notes || "";
      if (r.image) {
        form.dataset.image = r.image;
        $("#imagePreviewImg").src = r.image;
        $("#imagePreview").hidden = false;
      }
    } else {
      $("#editorTitle").textContent = "Add a Recipe";
      form.visibility.value = shareAll ? "friends" : "private";
    }
    // A new recipe friends can see is news; older ones are posted on purpose.
    form.inFeed.checked = id ? isPosted(recipes.find((x) => x.id === id)) : true;
    showFeedField();
    $("#removeImage").hidden = !form.dataset.image;
    openModal("editorModal", closeEditor);
    savedForm = formState();
    if (!id) setTimeout(() => form.title.focus(), 50);
  }

  function showFeedField() {
    $("#feedField").hidden = !hasAccount() || $("#recipeForm").visibility.value === "private";
  }

  // What the form held when it was opened, to notice unsaved typing.
  let savedForm = null;
  function formState() {
    const form = $("#recipeForm");
    const fields = [...new FormData(form)].filter(([name]) => name !== "image");
    return JSON.stringify([...fields, ["photo", form.dataset.image || ""]]);
  }
  const hasUnsavedRecipe = () => savedForm !== null && !!$("#recipeForm") && savedForm !== formState();

  function closeEditor() {
    if (hasUnsavedRecipe() && !confirm("Discard what you've typed?")) return;
    finishEditor();
  }
  function finishEditor() {
    savedForm = null;
    closeModal("editorModal");
    editingId = null;
  }
  window.addEventListener("beforeunload", (e) => { if (hasUnsavedRecipe()) e.preventDefault(); });

  function handleImage(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      // downscale big photos to keep localStorage happy
      const img = new Image();
      img.onload = () => {
        const max = 1000;
        let { width, height } = img;
        if (width > max || height > max) {
          const s = Math.min(max / width, max / height);
          width = Math.round(width * s); height = Math.round(height * s);
        }
        const canvas = document.createElement("canvas");
        canvas.width = width; canvas.height = height;
        canvas.getContext("2d").drawImage(img, 0, 0, width, height);
        // A whole recipe, photo included, must fit Firestore's 1 MB limit.
        let data;
        for (const quality of [0.82, 0.7, 0.55, 0.4]) {
          data = canvas.toDataURL("image/jpeg", quality);
          if (data.length < 700000) break;
        }
        setPhoto(data);
      };
      img.onerror = () => toast("That photo couldn't be opened. Try a JPG or PNG.");
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  function setPhoto(data) {
    if (data) $("#recipeForm").dataset.image = data;
    else { delete $("#recipeForm").dataset.image; $("#f-image").value = ""; }
    $("#imagePreviewImg").src = data || "";
    $("#imagePreview").hidden = !data;
    $("#removeImage").hidden = !data;
  }

  async function submitForm(e) {
    e.preventDefault();
    const form = e.target;
    const data = {
      title: form.title.value.trim(),
      source: form.source.value.trim(),
      description: form.description.value.trim(),
      prepTime: form.prepTime.value.trim(),
      cookTime: form.cookTime.value.trim(),
      servings: form.servings.value.trim(),
      visibility: form.visibility.value,
      tags: form.tags.value.split(",").map(t => t.trim()).filter(Boolean),
      ingredients: lines(form.ingredients.value),
      steps: lines(form.steps.value),
      notes: form.notes.value.trim(),
      image: form.dataset.image || "",
    };
    if (!data.title) { toast("Please add a recipe name"); return; }

    const isNew = !editingId;
    if (cloudMode) {
      const was = !isNew && isPosted(recipes.find((r) => r.id === editingId) || {});
      const post = data.visibility !== "private" && form.inFeed.checked;
      if (post && !was) Object.assign(data, { feedAt: Date.now(), feedNote: "" });
      else if (!post && was) Object.assign(data, { feedAt: null, feedNote: "" });
    }
    const id = editingId || uid();
    const button = $("#saveRecipe");
    button.disabled = true;
    try {
      let result = "saved";
      if (cloudMode) {
        // The recipe list updates itself from the account's own listener.
        if (!(Cloud.getCurrentUser() || {}).username) throw new Error("Not signed in yet");
        result = await settle(Cloud.saveRecipe(isNew ? { id, ...data, created: Date.now() } : { id, ...data }));
      } else {
        recipes = isNew
          ? [{ id, ...data, created: Date.now() }, ...recipes]
          : recipes.map((r) => (r.id === id ? { ...r, ...data } : r));
        save();
      }
      finishEditor();
      if (isNew) { homeScroll = 0; goHome(); }
      else showRecipe(id);
      toast(result === "queued" ? "Saved on this device. It will sync when you're connected."
        : isNew ? "Recipe saved" : "Recipe updated");
    } catch (err) {
      console.error(err);
      if (!cloudMode) recipes = load(); // drop what could not be stored
      toast(cloudMode ? "Couldn't save. Your typing is still here, so please try again."
        : "Couldn't save. This device's storage is full.");
    } finally {
      button.disabled = false;
    }
  }

  async function deleteRecipe(id) {
    const r = recipes.find(x => x.id === id);
    if (!confirm(`Delete “${r.title}”? This can't be undone.`)) return;
    try {
      if (cloudMode) await settle(Cloud.deleteRecipeDoc(id));
      recipes = recipes.filter(x => x.id !== id);
      save();
      goHome();
      toast("Recipe deleted");
    } catch (err) {
      console.error(err);
      toast("Couldn't delete the recipe. Please try again.");
    }
  }

  // ---------- Export / Import ----------
  function downloadFile(name, content, type = "application/json") {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }

  function exportAll() {
    if (!recipes.length) { toast("No recipes to back up yet"); return; }
    const stamp = new Date().toISOString().slice(0, 10);
    downloadFile(`pistachio-cookbook-${stamp}.json`, JSON.stringify(recipes, null, 2));
    toast("Backup downloaded");
  }

  // Account bookkeeping that must not travel with a backup.
  function withoutAccountFields({ ownerId, ownerUsername, sharedViaCount, collectionIds, feedAt, feedNote, ...recipe }) {
    return recipe;
  }
  const sameRecipe = (r) => JSON.stringify([r.title, r.ingredients || [], r.steps || []]);

  async function importAll(e) {
    const input = e.target;
    const file = input.files[0];
    if (!file) return;
    let data;
    try {
      data = JSON.parse(await file.text());
      if (!Array.isArray(data) && (data || {}).type !== "pistachio-corrections") throw new Error("bad format");
    } catch (err) {
      console.error(err);
      toast("That file didn't look like a cookbook backup");
      return;
    } finally {
      input.value = "";
    }
    if (!recipesLoaded) { toast("Your recipes are still loading. Try again in a moment."); return; }
    try {
      if (Array.isArray(data)) await importRecipes(data.map(withoutAccountFields));
      else await applyCorrections(data);
    } catch (err) {
      console.error(err);
      toast("The import stopped partway. Check your connection and run it again.");
    }
    refreshSyncStatus();
  }

  async function importRecipes(incoming) {
    let replace = false;
    if (!cloudMode && recipes.length) {
      replace = !confirm("Merge with your current recipes?\n\nOK = merge / add\nCancel = replace everything");
      if (replace && !confirm("Replace every recipe on this device with the ones in this file?")) return;
    }
    // Skipping exact copies makes it safe to run a stopped import again.
    const have = new Set(replace ? [] : recipes.map(sameRecipe));
    const fresh = incoming.filter((r) => !have.has(sameRecipe(r)));

    if (cloudMode) {
      let n = 0;
      for (const { id, ...fields } of fresh) {
        if (shareAll && fields.visibility !== "public") fields.visibility = "friends";
        setSyncStatus("syncing", `Adding ${++n}/${fresh.length}…`);
        await settle(Cloud.saveRecipe(fields));
      }
    } else {
      const ids = new Set(replace ? [] : recipes.map((r) => r.id));
      const added = fresh.map((r) => (!r.id || ids.has(r.id) ? { ...r, id: uid() } : r));
      recipes = replace ? added : [...recipes, ...added];
      save();
      goHome();
    }
    const skipped = incoming.length - fresh.length;
    toast(`Added ${fresh.length} recipe${fresh.length === 1 ? "" : "s"}` +
      (skipped ? `, skipped ${skipped} you already have` : ""));
  }

  // A corrections file edits recipes in place. Each change names the value it
  // expects to find, so anything edited by hand since is left alone.
  async function applyCorrections({ remove = [], changes = [] }) {
    const same = (a, b) => JSON.stringify(a ?? "") === JSON.stringify(b ?? "");
    const renamed = new Map(changes.filter((c) => c.field === "title").map((c) => [c.from, c.to]));
    const edits = new Map();
    let skipped = 0;
    changes.forEach((c) => {
      const named = recipes.filter((r) => r.title === c.title || r.title === renamed.get(c.title));
      const matches = named.filter((r) => same(r[c.field], c.from));
      if (!matches.length && !named.some((r) => same(r[c.field], c.to))) skipped++;
      matches.forEach((r) => edits.set(r.id, { ...edits.get(r.id), [c.field]: c.to }));
    });
    // onlyIfDuplicate: a sample that shares its name with a real recipe goes
    // only when the real one is there to keep.
    const matchesSample = (x, r) => x.title === r.title && same(x.steps, r.steps);
    const removals = recipes.filter((r) => remove.some((x) => matchesSample(x, r) &&
      (!x.onlyIfDuplicate || recipes.some((o) => o.title === x.title && !matchesSample(x, o)))));
    if (!edits.size && !removals.length) {
      toast(skipped ? `Nothing changed: ${skipped} no longer match` : "Everything is already up to date");
      return;
    }
    const names = removals.map((r) => `• ${r.title}` +
      (remove.some((x) => x.onlyIfDuplicate && x.title === r.title) ? " (the sample copy, not yours)" : "")).join("\n");
    if (!confirm(`Correct ${edits.size} recipe${edits.size === 1 ? "" : "s"}` +
      (removals.length ? ` and permanently delete these ${removals.length}?\n\n${names}` : "?") +
      (skipped ? `\n\n${skipped} correction${skipped === 1 ? "" : "s"} will be skipped because the recipe is missing or was edited.` : ""))) return;

    if (cloudMode) {
      for (const [id, fields] of edits) await settle(Cloud.saveRecipe({ id, ...fields }));
      for (const r of removals) await settle(Cloud.deleteRecipeDoc(r.id));
    } else {
      const gone = new Set(removals.map((r) => r.id));
      recipes = recipes.filter((r) => !gone.has(r.id)).map((r) => ({ ...r, ...edits.get(r.id) }));
      save();
      goHome();
    }
    toast(`Corrected ${edits.size}, removed ${removals.length}`);
  }

  function clearAll() {
    if (!recipes.length) return;
    if (!confirm("Remove ALL recipes? Make sure you've exported a backup first.")) return;
    recipes = [];
    save();
    goHome();
    toast("All recipes removed");
  }

  // ---------- Friends ----------
  let unsubFriends = null;
  let unsubRequests = null;
  let friendsCache = [];
  let unsubShareAll = null;
  let shareAll = false; // new recipes start out visible to friends

  function initFriendsUI() {
    if (unsubFriends) unsubFriends();
    if (unsubRequests) unsubRequests();
    unsubFriends = Cloud.watchFriends(
      (friends) => {
        redrawAfter(() => { friendsCache = friends; friendsKnown = true; stockShelves(); });
        renderFriendsList();
      },
      (err) => console.error(err)
    );
    unsubRequests = Cloud.watchIncomingRequests(
      (requests) => renderFriendRequests(requests),
      (err) => console.error(err)
    );
    if (unsubShareAll) unsubShareAll();
    shareAll = false;
    unsubShareAll = Cloud.watchShareAll(
      (on) => { shareAll = on; if (!$("#shareAllToggle").disabled) $("#shareAllToggle").checked = on; },
      (err) => console.error(err)
    );
  }

  async function changeShareAll(e) {
    const box = e.target;
    const on = box.checked;
    if (needsConnection()) { box.checked = !on; return; }
    if (!on && !confirm("Stop sharing your cookbook?\n\nEvery recipe shared with friends becomes private again.")) {
      box.checked = true;
      return;
    }
    box.disabled = true;
    try {
      const n = await Cloud.setShareAll(on);
      shareAll = on;
      const count = `${n} recipe${n === 1 ? "" : "s"}`;
      toast(on ? `Your friends can now see your cookbook (${count} updated)` : `Your cookbook is private again (${count} updated)`);
    } catch (err) {
      console.error(err);
      toast("Couldn't update sharing. Please try again.");
    } finally {
      box.disabled = false;
      box.checked = shareAll;
    }
  }

  // Keeps one live copy of each friend's shared recipes, which Firestore also
  // stores for offline use.
  function stockShelves() {
    shelves.forEach((shelf, uid) => {
      if (friendsCache.some((f) => f.uid === uid)) return;
      shelf.stop();
      shelves.delete(uid);
    });
    friendsCache.forEach((f) => { if (!shelves.has(f.uid)) watchShelf(f.uid); });
  }

  function watchShelf(uid) {
    let retries = 0, timer = null, unsubscribe = () => {};
    const shelf = { recipes: [], loaded: false, stop: () => { clearTimeout(timer); unsubscribe(); } };
    shelves.set(uid, shelf);
    const update = (next, loaded) => {
      if (shelves.get(uid) !== shelf) return;
      redrawAfter(() => { shelf.recipes = next; shelf.loaded = loaded; });
      renderFriendsList();
    };
    const start = () => {
      unsubscribe = Cloud.watchFriendRecipes(uid, (list, { fromCache, changed }) => {
        if (shelf.loaded && !changed) return;
        update(list, shelf.loaded || list.length > 0 || !fromCache || !navigator.onLine);
      }, (err) => {
        console.error(err);
        update([], true);
        // A friendship accepted on this device is refused until the server has it.
        if (retries++ < 3) timer = setTimeout(start, 2000 * retries);
      });
    };
    start();
  }

  function clearShelves() {
    shelves.forEach((shelf) => shelf.stop());
    shelves.clear();
    friendsCache = [];
    friendsKnown = false;
    feedSeenBefore = null;
    renderFriendsList();
  }

  function recipeCount(uid) {
    const { recipes: list, loaded } = shelves.get(uid) || {};
    if (!loaded) return "See recipes";
    return list.length ? `See ${list.length} recipe${list.length === 1 ? "" : "s"}` : "Nothing shared yet";
  }

  function renderFriendsList() {
    const list = $("#friendsList");
    if (!list) return;
    list.innerHTML = friendsCache.length
      ? friendsCache.map((f) => `
          <li>
            <strong>${esc(f.username)}</strong>
            <button type="button" class="btn btn-ghost" data-uid="${esc(f.uid)}">${recipeCount(f.uid)}</button>
          </li>`).join("")
      : `<li style="color:var(--ink-soft);">No friends yet — add one above.</li>`;
    $$("[data-uid]", list).forEach((el) =>
      el.addEventListener("click", () => { closeFriendsModal(); showFriend(el.dataset.uid); }));
  }

  function renderFriendRequests(requests) {
    const section = $("#friendRequestsSection");
    const list = $("#friendRequestsList");
    if (!requests.length) { section.hidden = true; return; }
    section.hidden = false;
    list.innerHTML = requests.map((r) => `
      <li>
        <span>${esc(r.fromUsername || r.fromUid)}</span>
        <span class="friend-actions">
          <button class="btn btn-primary" data-accept="${esc(r.id)}">Accept</button>
          <button class="btn btn-ghost" data-decline="${esc(r.id)}">Decline</button>
        </span>
      </li>`).join("");
    list.querySelectorAll("[data-accept]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const req = requests.find((r) => r.id === btn.dataset.accept);
        Cloud.acceptFriendRequest(req).then(() => toast("Friend added"));
      }));
    list.querySelectorAll("[data-decline]").forEach((btn) =>
      btn.addEventListener("click", () => Cloud.declineFriendRequest(btn.dataset.decline)));
  }

  async function submitAddFriend(e) {
    e.preventDefault();
    if (needsConnection()) return;
    const username = e.target.username.value.trim();
    $("#friendAddError").hidden = true;
    if (!username) return;
    try {
      const found = await Cloud.lookupUsername(username);
      if (!found) { $("#friendAddError").textContent = "No user with that username."; $("#friendAddError").hidden = false; return; }
      if (found.uid === Cloud.getCurrentUser().uid) { $("#friendAddError").textContent = "That's you!"; $("#friendAddError").hidden = false; return; }
      await Cloud.sendFriendRequest(found.uid);
      e.target.reset();
      toast("Friend request sent");
    } catch (err) {
      // A pending request between these two users already exists (either
      // direction) — Firestore rejects the second write as permission-denied
      // since the deterministic request doc already exists and updates to
      // it are disallowed. Show a friendly message instead of the raw
      // Firestore error text.
      $("#friendAddError").textContent = err.code === "permission-denied"
        ? "You already have a pending request with this person."
        : err.message;
      $("#friendAddError").hidden = false;
    }
  }

  // Friends and collections belong to an account.
  function cloudReady() {
    const user = window.Cloud && Cloud.getCurrentUser();
    if (user && user.username) return true;
    openAccountSettings();
    return false;
  }

  function openFriendsModal() { if (cloudReady()) openModal("friendsModal", closeFriendsModal); }
  function closeFriendsModal() { closeModal("friendsModal"); }

  // ---------- Collections ----------
  let unsubCollections = null;
  let collectionsCache = [];

  function initCollectionsUI() {
    if (unsubCollections) unsubCollections();
    unsubCollections = Cloud.watchMyCollections(
      (cols) => { collectionsCache = cols; renderCollectionsList(); },
      (err) => console.error(err)
    );
  }

  function renderCollectionsList() {
    const list = $("#collectionsList");
    if (!list) return;
    list.innerHTML = collectionsCache.length
      ? collectionsCache.map((c) => {
          const shareUrl = c.shareEnabled && c.shareId
            ? `${location.origin}${location.pathname}?shared=${encodeURIComponent(c.shareId)}` : "";
          return `
        <li>
          <div class="collection-row">
            <div>
              <strong>${esc(c.name)}</strong>
              <span class="collection-visibility">${(c.recipeIds || []).length} recipe${(c.recipeIds || []).length === 1 ? "" : "s"}</span>
            </div>
            <div class="friend-actions">
              <button class="btn btn-ghost" data-share="${esc(c.id)}">${c.shareEnabled ? "Unshare" : "Share link"}</button>
              <button class="btn btn-ghost" data-delcol="${esc(c.id)}">Delete</button>
            </div>
          </div>
          ${shareUrl ? `<div class="share-link-box"><input readonly value="${esc(shareUrl)}" onclick="this.select()" /></div>` : ""}
        </li>`;
        }).join("")
      : `<li style="color:var(--ink-soft);">No collections yet — create one above.</li>`;

    list.querySelectorAll("[data-share]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        if (needsConnection()) return;
        const c = collectionsCache.find((x) => x.id === btn.dataset.share);
        try {
          if (c.shareEnabled) {
            await Cloud.disableShareLink(c.id, c.shareId);
          } else {
            await Cloud.enableShareLink(c.id);
          }
        } catch (err) {
          console.error(err);
          toast("Couldn't update sharing — please try again.");
        }
      }));
    list.querySelectorAll("[data-delcol]").forEach((btn) =>
      btn.addEventListener("click", () => {
        if (needsConnection()) return;
        if (confirm("Delete this collection? Recipes inside it are not deleted.")) {
          Cloud.deleteCollectionDoc(btn.dataset.delcol).catch((err) => {
            console.error(err);
            toast("Couldn't delete the collection — please try again.");
          });
        }
      }));
  }

  async function submitNewCollection(e) {
    e.preventDefault();
    const name = e.target.name.value.trim();
    if (!name || needsConnection()) return;
    try {
      await Cloud.saveCollection({ name, recipeIds: [] });
      e.target.reset();
      toast("Collection created");
    } catch (err) {
      console.error(err);
      toast("Couldn't create the collection — please try again.");
    }
  }

  function openCollectionsModal() { if (cloudReady()) openModal("collectionsModal", closeCollectionsModal); }
  function closeCollectionsModal() { closeModal("collectionsModal"); }

  function openAddToCollection(recipeId) {
    if (!cloudReady()) return;
    const list = $("#addToCollectionList");
    list.innerHTML = collectionsCache.length
      ? collectionsCache.map((c) => {
          const inCollection = (c.recipeIds || []).includes(recipeId);
          return `<li>
            <span>${esc(c.name)}</span>
            <button class="btn ${inCollection ? "btn-primary" : "btn-ghost"}" data-toggle="${esc(c.id)}">
              ${inCollection ? "Added" : "Add"}
            </button>
          </li>`;
        }).join("")
      : `<li style="color:var(--ink-soft);">No collections yet. Create one from the menu first.</li>`;

    list.querySelectorAll("[data-toggle]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        if (needsConnection()) return;
        const c = collectionsCache.find((x) => x.id === btn.dataset.toggle);
        const has = (c.recipeIds || []).includes(recipeId);
        const recipeIds = has
          ? c.recipeIds.filter((id) => id !== recipeId)
          : [...(c.recipeIds || []), recipeId];
        try {
          await Cloud.saveCollection({ id: c.id, recipeIds });
          openAddToCollection(recipeId); // re-render with updated state
        } catch (err) {
          console.error(err);
          toast("Couldn't update the collection — please try again.");
        }
      }));

    openModal("addToCollectionModal", closeAddToCollection);
  }
  function closeAddToCollection() { closeModal("addToCollectionModal"); }

  // ---------- Shared collection viewer (no login required) ----------
  async function checkForSharedCollectionLink() {
    const params = new URLSearchParams(location.search);
    const shareId = params.get("shared");
    if (!shareId || !window.Cloud) return false;
    if (!Cloud.ready()) return false;
    Cloud.init();
    const result = await Cloud.fetchSharedCollection(shareId);
    if (!result) { toast("That share link is no longer valid."); return false; }
    renderSharedCollectionView(result);
    return true;
  }

  function renderSharedCollectionView(result) {
    const { collection, recipes: sharedRecipes } = result;
    sharedMode = true;
    document.body.innerHTML = `
      <main class="wrap" style="padding:40px 20px;">
        <div class="grid-head">
          <h1>${esc(collection.name)}</h1>
          <p class="grid-count">${sharedRecipes.length} recipe${sharedRecipes.length === 1 ? "" : "s"} shared with you</p>
        </div>
        <div class="recipe-grid" id="sharedGrid"></div>
      </main>`;
    const grid = $("#sharedGrid");
    grid.innerHTML = sharedRecipes.map(cardHtml).join("");
    $$(".card", grid).forEach((c) => c.addEventListener("click", () => {
      const r = sharedRecipes.find((x) => x.id === c.dataset.id);
      $("main").innerHTML = "";
      const wrap = document.createElement("div");
      wrap.className = "wrap";
      wrap.innerHTML = `<button class="back-link">${icon("back")} Back to the collection</button><div id="recipeBody">${recipeCardHtml(r)}</div>`;
      $("main").appendChild(wrap);
      wrap.querySelectorAll(".recipe-actions .btn:not(#cookBtn)").forEach((b) => b.remove());
      wrap.querySelector(".back-link").onclick = () => { setCooking(false); renderSharedCollectionView(result); };
      bindCooking(r.id);
      window.scrollTo({ top: 0, behavior: "instant" });
    }));
  }

  // ---------- Friend's page ----------
  // The ordinary grid, with its chapters, tags and search, on one friend's recipes.
  function showFriend(uid) {
    pushView({ view: "friend", person: uid });
    person = uid;
    personScroll = 0;
    activeChapter = activeTag = activeCook = searchTerm = "";
    $("#searchInput").value = "";
    renderHome();
  }

  // ---------- Install ----------
  async function installApp() {
    if (window.PWA && await PWA.install()) return;
    openModal("installModal", closeInstallHelp);
  }
  function closeInstallHelp() { closeModal("installModal"); }

  // ---------- Wire up ----------
  function init() {
    $$("[data-icon]").forEach((el) => el.insertAdjacentHTML("afterbegin", icon(el.dataset.icon)));
    $("#addRecipeBtn").onclick = () => openEditor();
    $("#homeLink").onclick = (e) => { e.preventDefault(); goHome(); showOnly({}); };
    $("#personBack").onclick = goBack;
    $("#scopeSwitch").addEventListener("click", (e) => {
      const button = e.target.closest("[data-scope]");
      if (button) openScope(button.dataset.scope);
    });
    $("#people").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-person]");
      if (chip) showFriend(chip.dataset.person);
    });
    $("#f-visibility").addEventListener("change", showFeedField);
    $("#closeEditor").onclick = closeEditor;
    $("#cancelEditor").onclick = closeEditor;
    $("#recipeForm").addEventListener("submit", submitForm);
    $("#f-image").addEventListener("change", handleImage);
    $("#removeImage").onclick = () => setPhoto("");
    $("#syncStatus").onclick = openAccountSettings;
    window.addEventListener("online", refreshSyncStatus);
    window.addEventListener("offline", refreshSyncStatus);
    history.scrollRestoration = "manual";
    document.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.classList && e.target.classList.contains("card")) e.target.click();
    });

    $("#searchInput").addEventListener("input", (e) => {
      searchTerm = e.target.value.trim();
      if (!$("#recipeView").hidden) goHome();
      // The feed only holds posts, and people search for any recipe.
      const leaveFeed = searchTerm && !person && currentScope() === "feed";
      if (leaveFeed) setScope("all");
      // Search the whole book, not only the open tab.
      if (searchTerm && (leaveFeed || activeChapter || activeTag || activeCook)) {
        activeChapter = activeTag = activeCook = "";
        renderFilters();
      }
      renderGrid();
    });

    $("#tagFilters").addEventListener("click", (e) => {
      const tab = e.target.closest(".tab");
      if (tab) showOnly({ chapter: tab.dataset.chapter });
    });
    $("#refine").addEventListener("click", (e) => {
      const chip = e.target.closest(".chip");
      if (!chip) return;
      const tag = chip.dataset.tag === activeTag ? "" : chip.dataset.tag;
      showOnly({ chapter: activeChapter, tag });
    });

    // menu
    const menuBtn = $("#menuBtn"), menuList = $("#menuList");
    menuBtn.onclick = (e) => { e.stopPropagation(); const open = menuList.hidden; menuList.hidden = !open; menuBtn.setAttribute("aria-expanded", String(open)); };
    document.addEventListener("click", () => { menuList.hidden = true; menuBtn.setAttribute("aria-expanded", "false"); });
    menuList.addEventListener("click", (e) => {
      const { action } = (e.target.closest("[data-action]") || { dataset: {} }).dataset;
      if (!action) return;
      ({ export: exportAll, import: () => $("#importFile").click(), clearAll, install: installApp, account: openAccountSettings, friends: openFriendsModal, collections: openCollectionsModal }[action] || (() => {}))();
    });
    $("#importFile").addEventListener("change", importAll);

    // close modal on backdrop / Esc
    $("#editorModal").addEventListener("click", (e) => { if (e.target.id === "editorModal") closeEditor(); });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || window.CloseWatcher) return;
      const top = [...openModals.values()].pop();
      if (top) top.close();
    });
    $("#closeInstallModal").onclick = closeInstallHelp;
    $("#installModal").addEventListener("click", (e) => { if (e.target.id === "installModal") closeInstallHelp(); });

    // Account / cloud sync modal
    $("#closeAccountModal").onclick = closeAccountSettings;
    $("#authForm").addEventListener("submit", submitAuthForm);
    $("#authSignOut").onclick = signOutCloud;
    $("#profileForm").addEventListener("submit", submitProfileForm);
    $("#profileSignOut").onclick = signOutCloud;
    $("#changeUsernameBtn").onclick = () => showChangeUsername(true);
    $("#cancelChangeUsername").onclick = () => showChangeUsername(false);
    $("#changeUsernameForm").addEventListener("submit", submitChangeUsername);
    $$(".auth-tab").forEach((tab) => tab.onclick = () => setAuthMode(tab.dataset.tab));
    $("#accountModal").addEventListener("click", (e) => { if (e.target.id === "accountModal") closeAccountSettings(); });
    $("#toggleAuthPassword").addEventListener("change", (e) => {
      $("#auth-password").type = e.target.checked ? "text" : "password";
    });

    $("#closeFriendsModal").onclick = closeFriendsModal;
    $("#addFriendForm").addEventListener("submit", submitAddFriend);
    $("#shareAllToggle").addEventListener("change", changeShareAll);
    $("#friendsModal").addEventListener("click", (e) => { if (e.target.id === "friendsModal") closeFriendsModal(); });

    $("#closePostModal").onclick = closePost;
    $("#postForm").addEventListener("submit", submitPost);
    $("#removePost").onclick = () => savePost({ feedAt: null, feedNote: "" }, "Out of the feed. Friends can still see the recipe.");
    $("#postModal").addEventListener("click", (e) => { if (e.target.id === "postModal") closePost(); });

    $("#closeCollectionsModal").onclick = closeCollectionsModal;
    $("#newCollectionForm").addEventListener("submit", submitNewCollection);
    $("#collectionsModal").addEventListener("click", (e) => { if (e.target.id === "collectionsModal") closeCollectionsModal(); });
    $("#closeAddToCollectionModal").onclick = closeAddToCollection;
    $("#addToCollectionModal").addEventListener("click", (e) => { if (e.target.id === "addToCollectionModal") closeAddToCollection(); });

    // A failed share link (offline, or deleted) must still open the app.
    checkForSharedCollectionLink().catch((err) => {
      console.error(err);
      toast("That shared collection couldn't be opened.");
      return false;
    }).then((handled) => {
      if (handled) return;
      updateStorageUI(cloudMode);
      renderFilters();
      renderGrid();
      cloudInit();
      openLinkedRecipe();
      // "Add a recipe" from the installed app's long-press menu.
      if (new URLSearchParams(location.search).get("action") === "add") {
        history.replaceState(null, "", location.pathname);
        openEditor();
      }
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
