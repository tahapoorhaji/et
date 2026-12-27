// MV3 isolated-world bootstrapper that imports our zero-bundler ESM shell.
(function () {
  if (location.hostname !== "web.eitaa.com" || window !== window.top) return;
  const entry = chrome.runtime.getURL("shell/shell-entry.js");
  import(entry).catch((err) => console.error("[EitaaShell] Loader error:", err));
})();
