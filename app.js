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
  let activeTag = "All";
  let searchTerm = "";
  let editingId = null;
  let viewingId = null;
  let viewMode = "card"; // "card" | "index"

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
    const icons = { syncing: "🔄", synced: "☁️", error: "⚠️", offline: "📴", "signed-out": "🔒" };
    el.innerHTML = `<span aria-hidden="true">${icons[state] || ""}</span> <span class="sync-label">${esc(label)}</span>`;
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

  // Snapshots also arrive when only the sync state changed, so redraw the open
  // recipe only when it is really different: no lost place while cooking.
  function updateRecipes(next) {
    const before = viewingId && JSON.stringify(recipes.find((r) => r.id === viewingId));
    recipes = next.sort(byNewest);
    if (viewingId) {
      const now = recipes.find((r) => r.id === viewingId);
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
      toast("Account setup complete 🌱");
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
      toast(`You're now ${username} 🌱`);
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
        toast("Account created 🌱");
      } else {
        await Cloud.signIn({ email, password });
        toast("Signed in ✅");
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
  let goingHome = false; // a jump back to the grid is already under way
  let sharedMode = false;
  const homeUrl = () => location.pathname + location.search;

  function pushView(state, hash = "") {
    const current = history.state || {};
    if (!$("#gridView").hidden) homeScroll = window.scrollY;
    if (current.view === state.view && current.id === state.id && current.uid === state.uid) return;
    history.pushState({ ...state, depth: (current.depth || 0) + 1 }, "", homeUrl() + hash);
  }

  window.addEventListener("popstate", (e) => {
    goingHome = false;
    if (sharedMode) return;
    const state = e.state || {};
    if (state.view === "recipe" && recipes.some((r) => r.id === state.id)) {
      viewingId = state.id;
      viewMode = "card";
      renderRecipeView();
    } else if (state.view === "friend") {
      renderFriendProfile(state.uid, state.username);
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
    linkedRecipe = null;
    history.replaceState(null, "", homeUrl());
    if (recipes.some((r) => r.id === id)) showRecipe(id);
  }

  // ---------- Rendering: grid ----------
  function allTags() {
    const set = new Set();
    recipes.forEach(r => (r.tags || []).forEach(t => set.add(t)));
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  function renderFilters() {
    const bar = $("#tagFilters");
    const tags = ["All", ...allTags()];
    bar.innerHTML = tags.map(t =>
      `<button class="chip ${t === activeTag ? "active" : ""}" data-tag="${esc(t)}">${esc(t)}</button>`
    ).join("");
    // hide filter bar entirely if there are no custom tags
    $("#filterbar").style.display = allTags().length && !$("#gridView").hidden ? "" : "none";
  }

  function filtered() {
    const term = searchTerm.toLowerCase();
    return recipes.filter(r => {
      const tagOk = activeTag === "All" || (r.tags || []).includes(activeTag);
      if (!tagOk) return false;
      if (!term) return true;
      const hay = [r.title, r.description, (r.tags || []).join(" "),
        (r.ingredients || []).join(" "), r.source].join(" ").toLowerCase();
      return hay.includes(term);
    });
  }

  function renderGrid() {
    const grid = $("#recipeGrid");
    const empty = $("#emptyState");
    const list = filtered();

    $("#gridTitle").textContent =
      searchTerm ? `Results for “${searchTerm}”` :
      activeTag === "All" ? "All Recipes" : activeTag;
    $("#gridCount").textContent =
      recipes.length ? `${list.length} recipe${list.length === 1 ? "" : "s"}` : "";

    if (!recipes.length) {
      grid.innerHTML = "";
      empty.hidden = false;
      if (!recipesLoaded) {
        empty.innerHTML = navigator.onLine
          ? `<div class="emoji">🌿</div><h2>Getting your recipes…</h2>`
          : `<div class="emoji">📴</div><h2>You're offline</h2>
             <p>Your recipes will show up here once you're connected. After that they work offline too.</p>`;
        return;
      }
      const canSignIn = !cloudMode && window.Cloud && Cloud.ready();
      empty.innerHTML = `
        <div class="emoji">🌱</div>
        <h2>Your cookbook is empty</h2>
        <p>${canSignIn ? "Sign in to see your recipes, or add one on this device." : "Add your first recipe to get started."}</p>
        <div class="actions">
          ${canSignIn ? `<button class="btn btn-primary" id="emptySignIn">Sign in</button>` : ""}
          <button class="btn ${canSignIn ? "btn-ghost" : "btn-primary"}" id="emptyAdd">+ Add a recipe</button>
        </div>`;
      $("#emptyAdd").onclick = () => openEditor();
      if (canSignIn) $("#emptySignIn").onclick = openAccountSettings;
      return;
    }

    if (!list.length) {
      grid.innerHTML = "";
      empty.hidden = false;
      empty.innerHTML = `
        <div class="emoji">🔍</div>
        <h2>No matches</h2>
        <p>Try a different search or clear the filter.</p>
        <div class="actions"><button class="btn btn-ghost" id="clearFilters">Clear filters</button></div>`;
      $("#clearFilters").onclick = () => { searchTerm = ""; activeTag = "All"; $("#searchInput").value = ""; renderFilters(); renderGrid(); };
      return;
    }

    empty.hidden = true;
    grid.innerHTML = list.map(r => `
      <article class="card" data-id="${esc(r.id)}" tabindex="0" role="button" aria-label="${esc(r.title)}">
        <div class="card-photo${r.image ? "" : " no-photo"}">
          ${r.image ? `<img src="${esc(r.image)}" loading="lazy" alt="${esc(r.title)}" />` : `<span class="placeholder">🍽️</span>`}
        </div>
        <div class="card-body">
          <h3 class="card-title">${esc(r.title)}</h3>
          ${r.description ? `<p class="card-desc">${esc(r.description)}</p>` : ""}
          ${(r.tags || []).length ? `<div class="card-tags">${r.tags.map(t => `<span class="tag">${esc(t)}</span>`).join("")}</div>` : ""}
          <span class="visibility-badge visibility-${esc(r.visibility || "private")}">${{ private: "🔒 Private", friends: "👥 Friends", public: "🌍 Public" }[r.visibility] || "🔒 Private"}</span>
          <div class="card-meta">
            ${r.prepTime ? `<span>⏱️ ${esc(r.prepTime)}</span>` : ""}
            ${r.servings ? `<span>🍽️ ${esc(r.servings)}</span>` : ""}
          </div>
        </div>
      </article>`).join("");

    $$(".card", grid).forEach(c =>
      c.addEventListener("click", () => showRecipe(c.dataset.id)));
  }

  // ---------- Rendering: single recipe ----------
  function showRecipe(id) {
    pushView({ view: "recipe", id }, `#recipe=${encodeURIComponent(id)}`);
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
    const r = recipes.find(x => x.id === viewingId);
    if (!r) return;
    const view = $("#recipeView");

    view.innerHTML = `
      <button class="back-link" id="backBtn">← Back to all recipes</button>
      <div class="view-switch" id="viewSwitch" style="margin-bottom:20px">
        <button data-mode="card" class="${viewMode === "card" ? "active" : ""}">Card view</button>
        <button data-mode="index" class="${viewMode === "index" ? "active" : ""}">Index card view</button>
      </div>
      <div id="recipeBody"></div>
    `;

    $("#recipeBody").innerHTML = viewMode === "index" ? recipeIndexCardHtml(r) : recipeCardHtml(r);

    showPage();
    if (!keepScroll) window.scrollTo({ top: 0, behavior: "instant" });
    if (viewMode === "card") bindCooking(r.id);
    else setCooking(false);

    $("#backBtn").onclick = goHome;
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
      btn.textContent = on ? "✓ Done cooking" : "👩‍🍳 Cook mode";
      btn.setAttribute("aria-pressed", String(on));
    }
    if (on) keepScreenOn();
    else if (wakeLock) { wakeLock.release(); wakeLock = null; }
  }
  // The phone drops the lock whenever the app is in the background.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && document.body.classList.contains("cooking")) keepScreenOn();
  });

  function recipeCardHtml(r) {
    const tick = (key, text) =>
      `<li class="tickable" data-tick="${key}" role="checkbox" aria-checked="false" tabindex="0"><span>${esc(text)}</span></li>`;
    return `
      <div class="recipe-top">
        <div class="recipe-hero${r.image ? "" : " no-photo"}">
          ${r.image ? `<img src="${esc(r.image)}" loading="lazy" alt="${esc(r.title)}" />` : `<span class="placeholder">🍽️</span>`}
        </div>
        <div class="recipe-headline">
          ${(r.tags || []).length ? `<div class="card-tags" style="margin-bottom:12px">${r.tags.map(t => `<span class="tag">${esc(t)}</span>`).join("")}</div>` : ""}
          <h1>${esc(r.title)}${r.source ? ` <span style="font-size:16px;font-weight:400;color:var(--ink-soft)">(${esc(r.source)})</span>` : ""}</h1>
          ${r.description ? `<p class="desc">${esc(r.description)}</p>` : ""}
          ${r.prepTime || r.cookTime || r.servings ? `<div class="recipe-stats">
            ${r.prepTime ? `<div class="stat"><div class="label">Prep</div><div class="value">${esc(r.prepTime)}</div></div>` : ""}
            ${r.cookTime ? `<div class="stat"><div class="label">Cook</div><div class="value">${esc(r.cookTime)}</div></div>` : ""}
            ${r.servings ? `<div class="stat"><div class="label">Serves</div><div class="value">${esc(r.servings)}</div></div>` : ""}
          </div>` : ""}
          <div class="recipe-actions">
            <button class="btn btn-primary" id="cookBtn" aria-pressed="false">👩‍🍳 Cook mode</button>
            <button class="btn btn-ghost" id="printBtn">🖨️ Print</button>
            <button class="btn btn-ghost" id="shareBtn">🔗 Share</button>
            <button class="btn btn-ghost" id="addToCollectionBtn">📁 Add to Collection</button>
            <button class="btn btn-ghost" id="editBtn">✏️ Edit</button>
            <button class="btn btn-ghost" id="deleteBtn">🗑️ Delete</button>
          </div>
        </div>
      </div>
      <div class="recipe-cols">
        <div>
          <h3>Ingredients</h3>
          <ul class="ingredients-list">
            ${(r.ingredients || []).map((x, n) => /:$/.test(x) ? `<li class="ingredient-heading">${esc(x)}</li>` : tick(`i${n}`, x)).join("") || "<li>No ingredients listed</li>"}
          </ul>
          <button class="btn btn-ghost btn-inline" id="resetTicks" hidden>Clear ticks</button>
        </div>
        <div>
          <h3>Steps</h3>
          <ol class="steps-list">
            ${(r.steps || []).map((x, n) => tick(`s${n}`, x)).join("") || "<li>No steps listed</li>"}
          </ol>
        </div>
      </div>
      ${r.notes ? `<div class="recipe-notes"><h3>Notes</h3><p>${esc(r.notes)}</p></div>` : ""}
    `;
  }

  function recipeIndexCardHtml(r) {
    const procedure = (r.steps || []).join(" ");
    return `
      <div class="index-card">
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
          <button class="btn btn-primary" id="printBtn">🖨️ Print</button>
          <button class="btn btn-ghost" id="shareBtn">🔗 Share</button>
          <button class="btn btn-ghost" id="editBtn">✏️ Edit</button>
          <button class="btn btn-ghost" id="deleteBtn">🗑️ Delete</button>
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
    window.scrollTo({ top: homeScroll, behavior: "instant" });
  }

  function goHome() {
    const depth = (history.state || {}).depth || 0;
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
      toast("Recipe copied to clipboard 📋");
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
      form.visibility.value = "private";
    }
    $("#removeImage").hidden = !form.dataset.image;
    openModal("editorModal", closeEditor);
    savedForm = formState();
    if (!id) setTimeout(() => form.title.focus(), 50);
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
        : isNew ? "Recipe saved 🌿" : "Recipe updated ✅");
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
    toast("Backup downloaded 💾");
  }

  // Account bookkeeping that must not travel with a backup.
  function withoutAccountFields({ ownerId, ownerUsername, sharedViaCount, collectionIds, ...recipe }) {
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
      (skipped ? `, skipped ${skipped} you already have` : " ✅"));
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
      toast(skipped ? `Nothing changed: ${skipped} no longer match` : "Everything is already up to date ✅");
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
    toast(`Corrected ${edits.size}, removed ${removals.length} ✅`);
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

  function initFriendsUI() {
    if (unsubFriends) unsubFriends();
    if (unsubRequests) unsubRequests();
    unsubFriends = Cloud.watchFriends(
      (friends) => { friendsCache = friends; renderFriendsList(); },
      (err) => console.error(err)
    );
    unsubRequests = Cloud.watchIncomingRequests(
      (requests) => renderFriendRequests(requests),
      (err) => console.error(err)
    );
  }

  function renderFriendsList() {
    const list = $("#friendsList");
    if (!list) return;
    list.innerHTML = friendsCache.length
      ? friendsCache.map((f) => `
          <li>
            <span class="friend-name" data-uid="${esc(f.uid)}">${esc(f.username)}</span>
          </li>`).join("")
      : `<li style="color:var(--ink-soft);">No friends yet — add one above.</li>`;
    $$(".friend-name", list).forEach((el) =>
      el.addEventListener("click", () => showFriendProfile(el.dataset.uid, el.textContent)));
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
        Cloud.acceptFriendRequest(req).then(() => toast("Friend added 🌿"));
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
      toast("Friend request sent 📨");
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
      toast("Collection created 📁");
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
              ${inCollection ? "✓ Added" : "Add"}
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
    grid.innerHTML = sharedRecipes.map((r) => `
      <article class="card" data-id="${esc(r.id)}" tabindex="0" role="button" aria-label="${esc(r.title)}">
        <div class="card-photo${r.image ? "" : " no-photo"}">${r.image ? `<img src="${esc(r.image)}" loading="lazy" alt="${esc(r.title)}" />` : `<span class="placeholder">🍽️</span>`}</div>
        <div class="card-body">
          <h3 class="card-title">${esc(r.title)}</h3>
          ${r.description ? `<p class="card-desc">${esc(r.description)}</p>` : ""}
        </div>
      </article>`).join("");
    $$(".card", grid).forEach((c) => c.addEventListener("click", () => {
      const r = sharedRecipes.find((x) => x.id === c.dataset.id);
      $("main").innerHTML = "";
      const wrap = document.createElement("div");
      wrap.className = "wrap";
      wrap.innerHTML = `<button class="back-link">← Back to the collection</button><div id="recipeBody">${recipeCardHtml(r)}</div>`;
      $("main").appendChild(wrap);
      wrap.querySelectorAll(".recipe-actions .btn:not(#cookBtn)").forEach((b) => b.remove());
      wrap.querySelector(".back-link").onclick = () => { setCooking(false); renderSharedCollectionView(result); };
      bindCooking(r.id);
      window.scrollTo({ top: 0, behavior: "instant" });
    }));
  }

  // ---------- Friend profile page ----------
  function showFriendProfile(uid, username) {
    closeFriendsModal();
    pushView({ view: "friend", uid, username });
    renderFriendProfile(uid, username);
  }

  async function renderFriendProfile(uid, username) {
    viewingId = null;
    setCooking(false);
    let friendRecipes;
    try {
      friendRecipes = await Cloud.fetchFriendRecipes(uid);
    } catch (err) {
      console.error(err);
      toast("Couldn't load those recipes. Check your connection.");
      goHome();
      return;
    }
    if ((history.state || {}).view !== "friend") return; // moved on while loading
    const view = $("#recipeView");
    view.innerHTML = `
      <button class="back-link" id="backBtn">← Back to all recipes</button>
      <div class="grid-head">
        <h1>${esc(username)}'s Recipes</h1>
        <p class="grid-count">${friendRecipes.length} recipe${friendRecipes.length === 1 ? "" : "s"}</p>
      </div>
      <div class="recipe-grid" id="friendGrid"></div>
    `;
    showPage();
    $("#backBtn").onclick = goHome;

    const grid = $("#friendGrid");
    grid.innerHTML = friendRecipes.map((r) => `
      <article class="card" data-id="${esc(r.id)}" tabindex="0" role="button" aria-label="${esc(r.title)}">
        <div class="card-photo${r.image ? "" : " no-photo"}">
          ${r.image ? `<img src="${esc(r.image)}" loading="lazy" alt="${esc(r.title)}" />` : `<span class="placeholder">🍽️</span>`}
        </div>
        <div class="card-body">
          <h3 class="card-title">${esc(r.title)}</h3>
          ${r.description ? `<p class="card-desc">${esc(r.description)}</p>` : ""}
        </div>
      </article>`).join("") || `<p style="color:var(--ink-soft);">Nothing shared with you yet.</p>`;

    $$(".card", grid).forEach((c) => c.addEventListener("click", () => {
      const r = friendRecipes.find((x) => x.id === c.dataset.id);
      showReadOnlyRecipe(r);
    }));
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function showReadOnlyRecipe(r) {
    viewingId = null;
    pushView({ view: "friendRecipe", id: r.id });
    const view = $("#recipeView");
    view.innerHTML = `
      <button class="back-link" id="backBtn">← Back</button>
      <div id="recipeBody"></div>
    `;
    $("#recipeBody").innerHTML = recipeCardHtml(r);
    // Read-only: strip every owner-only action, including Add to Collection —
    // a viewer must never be able to add someone else's recipe into their own
    // collection (the recipe write rule only lets the recipe's actual owner
    // write the sharedViaCount field that collection membership maintains).
    const actions = $(".recipe-actions", view);
    if (actions) actions.querySelectorAll("#editBtn, #deleteBtn, #addToCollectionBtn").forEach((b) => b.remove());
    $("#printBtn").onclick = () => window.print();
    $("#shareBtn").onclick = () => shareRecipe(r);
    bindCooking(r.id);
    $("#backBtn").onclick = () => history.back();
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  // ---------- Install ----------
  async function installApp() {
    if (window.PWA && await PWA.install()) return;
    openModal("installModal", closeInstallHelp);
  }
  function closeInstallHelp() { closeModal("installModal"); }

  // ---------- Wire up ----------
  function init() {
    $("#addRecipeBtn").onclick = () => openEditor();
    $("#homeLink").onclick = (e) => { e.preventDefault(); searchTerm = ""; $("#searchInput").value = ""; activeTag = "All"; homeScroll = 0; goHome(); };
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
      renderGrid();
    });

    $("#tagFilters").addEventListener("click", (e) => {
      const chip = e.target.closest(".chip");
      if (!chip) return;
      activeTag = chip.dataset.tag;
      renderFilters();
      renderGrid();
    });

    // menu
    const menuBtn = $("#menuBtn"), menuList = $("#menuList");
    menuBtn.onclick = (e) => { e.stopPropagation(); const open = menuList.hidden; menuList.hidden = !open; menuBtn.setAttribute("aria-expanded", String(open)); };
    document.addEventListener("click", () => { menuList.hidden = true; menuBtn.setAttribute("aria-expanded", "false"); });
    menuList.addEventListener("click", (e) => {
      const action = e.target.dataset.action;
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
    $("#friendsModal").addEventListener("click", (e) => { if (e.target.id === "friendsModal") closeFriendsModal(); });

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
