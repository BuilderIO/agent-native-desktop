(() => {
  const browser = globalThis.browser ?? globalThis.chrome;
  const tools = globalThis.browserTools;
  const enabled = globalThis.browserToolsEnabled;
  const root = document.querySelector("#root");
  const title = document.querySelector("h1");
  const backButton = document.querySelector("#back");
  const status = document.querySelector("#status");
  const zen = Boolean(browser.runtime.getManifest().sidebar_action);
  const chat = "https://labs.agent-native.com/";
  const done = (message) => {
    status.textContent = message;
  };
  const fail = (error) => done(error?.message || "Couldn't complete that action. Try again.");
  function isEnabled(key) {
    if (!enabled || typeof enabled !== "object") return true;
    return enabled[key] !== false;
  }
  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function button(label, action, className) {
    const node = element("button", label, className);
    node.addEventListener("click", () => {
      try {
        Promise.resolve(action()).catch(fail);
      } catch (error) {
        fail(error);
      }
    });
    return node;
  }
  function screen(name, home = false) {
    root.replaceChildren();
    root.className = "stack";
    title.textContent = name;
    backButton.hidden = home;
    done("");
  }
  function review(text) {
    screen("Review before sharing");
    const field = element("textarea");
    field.setAttribute("aria-label", "Editable message");
    field.value = text.replace(/https?:\/\/[^\s<>()]+/gi, (value) => {
      try {
        const url = new URL(value);
        return url.origin + url.pathname;
      } catch {
        return value;
      }
    });
    const copy = button(
      "Copy message",
      async () => {
        await navigator.clipboard.writeText(field.value);
        done("Copied. Paste into the chat you choose.");
      },
      "primary",
    );
    root.append(
      element(
        "p",
        "Check for private details. Link parameters are omitted. Nothing is sent automatically.",
        "muted",
      ),
      field,
      copy,
      button("Open Agent Native", () => browser.tabs.create({ url: chat })),
    );
    if (zen && browser.sidebarAction) root.append(button("Open beside this page", openPanel));
    field.focus();
  }
  function openPanel() {
    return browser.sidebarAction.open();
  }
  async function home() {
    const showPalette = zen || isEnabled("commandCenter");
    screen(showPalette ? "Browser Command Center" : "Browser tools", true);
    const search = element("input");
    search.type = "search";
    search.placeholder = showPalette ? "Find a command or switch tabs" : "Find a command";
    search.setAttribute("aria-label", search.placeholder);
    const list = element("div", null, "list");
    root.append(search, list);
    search.focus();
    const tabs = await browser.tabs.query(
      showPalette ? { currentWindow: true } : { currentWindow: true, active: true },
    );
    if (!search.isConnected) return;
    const tab = tabs.find((item) => item.active);
    if (!tab || tab.incognito) return done("Open a regular browser window to use these tools.");
    const commands = [];
    function register(key, name, hint) {
      if (!isEnabled(key) || typeof tools[key] !== "function") return;
      commands.push([
        name,
        hint,
        () => {
          screen(name);
          return tools[key]({ browser, root, done, fail, tab, back: home, review });
        },
      ]);
    }
    register("ask", "Ask My Tabs", "Compare pages you choose");
    if (zen || isEnabled("redesign")) {
      register("redesign", "Website Redesign", "Change how this site looks");
    }
    if (zen) {
      if (browser.sidebarAction && isEnabled("splitView"))
        commands.push(["Agent Split View", "Open Agent Native beside this page", openPanel]);
      register("lasso", "AI Lasso", "Draw around text to ask about it");
      register("handle", "Handle with Agent", "Start a draft from a message or selection");
      register("little", "Little Browser", "Open a compact window");
      register("cleanup", "Tab Cleanup", "Review duplicates and inactive tabs");
      register("history", "Smart History", "Find pages by title, address or date");
    }
    if (showPalette) {
      for (const item of tabs) {
        if (!item.active && !item.incognito && /^https?:/.test(item.url ?? "")) {
          commands.push([
            item.title || item.url,
            new URL(item.url).hostname,
            () => browser.tabs.update(item.id, { active: true }),
          ]);
        }
      }
    }
    function render() {
      list.replaceChildren();
      const words = search.value.toLowerCase().trim().split(/\s+/);
      for (const [name, hint, run] of commands) {
        if (!words.every((word) => (name + " " + hint).toLowerCase().includes(word))) continue;
        const row = button("", run, "command");
        row.append(element("span", name), element("small", hint));
        list.append(row);
      }
      if (!list.childElementCount) list.append(element("p", "No matches", "muted"));
    }
    search.oninput = render;
    search.onkeydown = (e) => {
      if (e.key === "Enter" && !e.isComposing) list.querySelector("button")?.click();
      if (e.key === "ArrowDown") {
        e.preventDefault();
        list.querySelector("button")?.focus();
      }
    };
    list.onkeydown = (e) => {
      if (!["ArrowUp", "ArrowDown"].includes(e.key)) return;
      e.preventDefault();
      (e.key === "ArrowUp"
        ? (e.target.previousElementSibling ?? search)
        : (e.target.nextElementSibling ?? list.firstElementChild)
      )?.focus();
    };
    render();
    if (!showPalette && commands.length === 1) await commands[0][2]();
  }
  backButton.onclick = () => home().catch(fail);
  if (location.hash === "#review") {
    browser.runtime
      .sendMessage({ type: "take-selection" })
      .then((text) => {
        if (text) review(text);
        else done("This selection expired. Select it again on the original page.");
      })
      .catch(fail);
  } else home().catch(fail);
})();
