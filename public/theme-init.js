// Generated from scripts/boot/ by `pnpm deploy:build`. Do not edit by hand.
// Sets data-theme before first paint so there is no flash of the wrong theme.
// Blocking on purpose; the CSP allows no inline script. Reads one localStorage
// key (coffer:theme), no network, no dynamic code.
(function () {
  var setting;
  try {
    setting = window.localStorage.getItem("coffer:theme");
  } catch {
    setting = undefined;
  }
  if (setting !== "light" && setting !== "dark") setting = "system";
  var dark =
    setting === "dark" ||
    (setting === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
})();

// The boot watchdog (ADR-012): a message and a Reload button instead of a blank page when the app never starts. It is
// disarmed for good as soon as anything is inside #root. No request, no storage.
(function () {
  var copy = {"title":"Coffer didn’t start","body":"Part of the app didn’t load, or it is taking too long.","reload":"Reload","help":"If this keeps happening, clear your browser’s cached files. Don’t clear cookies or site data: they hold your saved connections."};
  var css = "body{margin:0}#coffer-boot{box-sizing:border-box;display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:16px;min-height:100vh;max-width:360px;margin:0 auto;padding:24px;font-family:'IBM Plex Sans', ui-sans-serif, system-ui, sans-serif;font-size:15px;line-height:22px}#coffer-boot div{display:flex;flex-direction:column;gap:8px}#coffer-boot h1,#coffer-boot p{margin:0}#coffer-boot h1{font-size:22px;line-height:28px;font-weight:600}#coffer-boot button{min-height:44px;padding:0 20px;border:0;border-radius:8px;font:inherit;font-weight:600;cursor:pointer}:root body{background:#EFEDE9}:root #coffer-boot{color:#171614}:root #coffer-boot p:last-child{color:#625E57}:root #coffer-boot button{background:#1D6B86;color:#FFFFFF}:root #coffer-boot button:hover{background:#175A71}:root #coffer-boot button:active{background:#13485B}:root #coffer-boot button:focus-visible{outline:2px solid #1D6B86;outline-offset:2px}[data-theme=\"dark\"] body{background:#121110}[data-theme=\"dark\"] #coffer-boot{color:#EFEDE9}[data-theme=\"dark\"] #coffer-boot p:last-child{color:#A7A198}[data-theme=\"dark\"] #coffer-boot button{background:#78B8CE;color:#0B2832}[data-theme=\"dark\"] #coffer-boot button:hover{background:#A9D2E0}[data-theme=\"dark\"] #coffer-boot button:active{background:#D3E8EF}[data-theme=\"dark\"] #coffer-boot button:focus-visible{outline:2px solid #78B8CE;outline-offset:2px}";
  var wait = 8000;
  var panel = null;
  var sheet = null;
  var timer;
  var observer;

  function mounted() {
    var root = document.getElementById("root");
    return root !== null && root.firstChild !== null;
  }

  function element(tag, text) {
    var node = document.createElement(tag);
    node.textContent = text;
    return node;
  }

  function show() {
    if (panel !== null || mounted()) return;
    // A script can fail while the page is still being read.
    if (document.body === null) {
      document.addEventListener("DOMContentLoaded", show, { once: true });
      return;
    }
    // A constructed style sheet: the CSP allows no style element and no style attribute.
    try {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      document.adoptedStyleSheets = document.adoptedStyleSheets.concat(sheet);
    } catch {
      sheet = null;
    }
    panel = document.createElement("main");
    panel.id = "coffer-boot";
    var message = document.createElement("div");
    message.setAttribute("role", "alert");
    message.append(element("h1", copy.title), element("p", copy.body));
    var button = element("button", copy.reload);
    button.type = "button";
    button.addEventListener("click", function () {
      window.location.reload();
    });
    panel.append(message, button, element("p", copy.help));
    document.body.append(panel);
  }

  function disarm() {
    window.clearTimeout(timer);
    window.removeEventListener("error", failed, true);
    if (observer) observer.disconnect();
    if (panel !== null) panel.remove();
    if (sheet !== null) {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(function (other) {
        return other !== sheet;
      });
    }
    panel = null;
    sheet = null;
  }

  // The entry, or a module it needs, did not load: no reason to wait.
  function failed(event) {
    var target = event.target;
    if (target && target.tagName === "SCRIPT" && target.type === "module") show();
  }

  window.addEventListener("error", failed, true);
  timer = window.setTimeout(show, wait);
  observer = new MutationObserver(function () {
    if (mounted()) disarm();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
})();
