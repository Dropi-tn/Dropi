/* global window */
// Signed-in visitors skip the landing page (#653). The app keeps a non-personal hint while
// Firebase has a session (artifacts/web/src/shared/session-hint.ts); `?home` keeps this page.
// A plain blocking script in <head>, so the landing never flashes before the redirect.
(function () {
  try {
    if (localStorage.getItem("dropi.session") === "1" && !new URLSearchParams(window.location.search).has("home")) {
      window.location.replace("/app/");
    }
  } catch {
    // storage blocked: stay on the landing page
  }
})();
