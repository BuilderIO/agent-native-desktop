/**
 * Runs in the hosted app's page. Hermes cannot serialize functions, so the desktop reader is
 * repeated here as plain source with the same output shape; it never reads passwords.
 */
export const WORKSPACE_APP_SCREEN_LIMIT = 8000;

export const WORKSPACE_APP_GUEST_SCRIPT = String.raw`(function () {
  window.__AGENT_NATIVE_MOBILE_APP__ = true;
  try {
    if (document.documentElement) document.documentElement.dataset.agentNativeHost = "mobile";
  } catch (e) {}
  if (window.__anWorkspace) return;
  if (/\/(sign-in|signin|login)(\/|$)/i.test(location.pathname)) {
    // The sign-in page opens Google in a popup, which this view would load into itself and wait on
    // forever. Without window.open the page falls back to a redirect the panel hands to the system browser.
    window.open = function () { return null; };
  }
  var clean = function (text) { return (text == null ? "" : String(text)).replace(/\s+/g, " ").trim(); };
  var screen = function (baseUrl, limit) {
    var base = new URL(baseUrl);
    var mount = base.pathname.replace(/\/$/, "");
    var visible = function (el) {
      if (el.closest('[hidden], [aria-hidden="true"], [inert], script, style, noscript, template')) return false;
      var style = getComputedStyle(el);
      var box = el.getBoundingClientRect();
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
      return style.display === "contents" || (box.width > 0 && box.height > 0 && box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth);
    };
    var loading = false;
    var lines = [];
    var eventLines = [];
    var seen = new Set();
    var size = 0;
    var add = function (line) {
      if (line && !seen.has(line)) { seen.add(line); lines.push(line); size += line.length + 1; }
    };
    var walk = function (el, depth) {
      if (!visible(el) || size >= limit) return;
      var role = el.getAttribute("role") || el.tagName.toLowerCase();
      var id = ["data-thread-id", "data-mail-thread-id", "data-event-id", "data-draft-id"].map(function (attr) {
        var value = el.getAttribute(attr);
        return value ? attr + "=" + value : "";
      }).filter(Boolean).join(" ");
      var selected = el.matches('[aria-selected="true"], [aria-current="page"], [aria-current="true"], [data-selected="true"], [data-highlighted="true"]');
      var prefix = "  ".repeat(Math.min(depth, 3)) + role + (selected ? " [selected]" : "") + (id ? " [" + id + "]" : "");
      var href = "";
      if (el instanceof HTMLAnchorElement) {
        var url = new URL(el.href, location.href);
        if (url.origin === base.origin && (url.pathname === mount || url.pathname.indexOf(mount + "/") === 0))
          href = " -> " + (url.pathname.slice(mount.length) || "/") + url.search + url.hash;
      }
      if (id || ["listitem", "row", "option"].indexOf(role) >= 0) {
        var line = prefix + ": " + clean(el.getAttribute("aria-label") || el.innerText).slice(0, 950) + href;
        add(line);
        if (el.hasAttribute("data-event-id")) eventLines.push(line);
        return;
      }
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el.isContentEditable) {
        if (el instanceof HTMLInputElement && el.type === "password") return;
        add(prefix + " " + clean(el.getAttribute("aria-label") || el.getAttribute("placeholder")) + ": " + clean("value" in el ? String(el.value) : el.innerText).slice(0, 1800));
        return;
      }
      if (/^h[1-6]$/.test(role) || ["button", "a", "tab", "dialog", "alert", "status"].indexOf(role) >= 0) {
        var text = clean(el.getAttribute("aria-label") || el.innerText);
        if (["status", "alert"].indexOf(role) >= 0 && /^(loading|connecting)\b/i.test(text)) loading = true;
        if (text) add(prefix + ": " + text.slice(0, role === "dialog" ? 1200 : 300) + href);
        if (role !== "dialog") return;
      }
      var nodes = el.childNodes;
      for (var i = 0; i < nodes.length; i++) {
        var node = nodes[i];
        if (node instanceof Element) walk(node, depth + (role === "dialog" ? 1 : 0));
        else if (node.nodeType === Node.TEXT_NODE) {
          var t = clean(node.textContent);
          if (/^(connecting|loading)(?:…|\.\.\.)?$/i.test(t)) loading = true;
          add(t);
        }
      }
    };
    walk(document.body, 0);
    var text = lines.join("\n");
    var truncated = text.length > limit ? text.slice(0, limit - 30) + "\n[screen truncated]" : text;
    var bodyText = clean(document.body.innerText);
    return {
      url: location.href,
      title: document.title,
      screen: "<untrusted_app_content>\n" + truncated + "\n</untrusted_app_content>",
      contentKey: eventLines.length ? eventLines.join("\n") : text,
      busy: loading || !!document.querySelector('[aria-busy="true"]') || /^(loading|loading…|loading\.\.\.)$/i.test(bodyText),
      signIn: /\/(sign-in|signin|login)(\/|\?|$)/i.test(location.href),
      textLength: text.length
    };
  };
  var settle = function (baseUrl, limit, previous, timeoutMs) {
    return new Promise(function (resolve) {
      var quiet;
      var readyContent;
      var finish = function () { clearTimeout(quiet); clearTimeout(deadline); observer.disconnect(); resolve(); };
      var ready = function () {
        var current = screen(baseUrl, limit);
        if (current.busy || current.textLength < 40 || current.contentKey === previous) { clearTimeout(quiet); quiet = undefined; return; }
        if (quiet !== undefined && current.contentKey === readyContent) return;
        clearTimeout(quiet);
        readyContent = current.contentKey;
        quiet = setTimeout(finish, 80);
      };
      var observer = new MutationObserver(ready);
      var deadline = setTimeout(finish, timeoutMs || 2500);
      observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["aria-busy", "aria-hidden", "hidden", "aria-selected", "data-selected"] });
      ready();
    });
  };
  var toolDone = function (tool) {
    window.dispatchEvent(new CustomEvent("agent-native:tool-done", { detail: { tool: tool, completedSideEffect: true, isError: false } }));
  };
  window.__anWorkspace = { screen: screen, settle: settle, toolDone: toolDone };
})(); true;`;
