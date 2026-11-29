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
  var copy = __BOOT_COPY__;
  var css = __BOOT_CSS__;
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
