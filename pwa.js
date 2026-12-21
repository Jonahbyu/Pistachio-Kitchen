/* ===== Install, updates and connection state ===== */
(() => {
  "use strict";
  const $ = (sel) => document.querySelector(sel);

  // ---------- Updates ----------
  // A new worker takes over by itself. The page is never reloaded without
  // asking, because that would throw away a half-typed recipe.
  function askVersion(worker) {
    return new Promise((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = (e) => resolve(e.data);
      setTimeout(() => resolve(null), 3000);
      worker.postMessage("VERSION", [channel.port2]);
    });
  }

  async function checkForNewerVersion() {
    const worker = navigator.serviceWorker.controller;
    if (!worker) return;
    const version = await askVersion(worker);
    const bar = $("#updateBar");
    if (bar && version && version !== window.APP_VERSION) bar.hidden = false;
  }

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("controllerchange", checkForNewerVersion);
    window.addEventListener("load", async () => {
      try {
        const reg = await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
        // An installed app can stay open for days, so look again on return.
        let lastCheck = Date.now();
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState !== "visible" || Date.now() - lastCheck < 60 * 60 * 1000) return;
          lastCheck = Date.now();
          reg.update().catch(() => {});
        });
      } catch (err) {
        console.warn("Service worker registration failed:", err);
      }
    });
  }

  // ---------- Install ----------
  const isInstalled = () =>
    window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  let installPrompt = null;

  function refreshInstallItem() {
    const item = $('[data-action="install"]');
    if (item) item.hidden = isInstalled() || !(installPrompt || isIos);
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    installPrompt = e;
    refreshInstallItem();
  });
  window.addEventListener("appinstalled", () => {
    installPrompt = null;
    refreshInstallItem();
  });

  window.PWA = {
    // Returns false when the browser has no install prompt (iPhone and iPad),
    // so the caller can show the manual steps instead.
    async install() {
      if (!installPrompt) return false;
      const prompt = installPrompt;
      installPrompt = null;
      await prompt.prompt();
      refreshInstallItem();
      return true;
    },
    // Asks the browser not to clear the offline recipe copy when space is low.
    keepStorage() {
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    },
  };

  document.addEventListener("DOMContentLoaded", () => {
    refreshInstallItem();
    const refresh = $("#updateRefresh");
    if (refresh) refresh.onclick = () => window.location.reload();
  });
})();
