import { describe, expect, it } from "vite-plus/test";
import { createLayoutStorage, LAYOUT_PREFERENCES_KEY, savedAppPage } from "./layoutPreferences";

function storage(seed: Record<string, string> = {}) {
  const items = new Map(Object.entries(seed));
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      items.set(key, value);
    },
    get length() {
      return items.size;
    },
    key: (index: number) => [...items.keys()][index] ?? null,
    removeItem: (key: string) => {
      items.delete(key);
    },
  };
}

describe("durable shell layout", () => {
  it("never restores a device authorization request as an app page", () => {
    for (const app of ["mail-2", "calendar-2"]) {
      const base = `https://labs.agent-native.com/${app}`;
      expect(savedAppPage(base + "/mcp/connect?user_code=ABCD-1234", base)).toBeNull();
      expect(savedAppPage(base + "/mcp/connect", base)).toBe(base + "/mcp/connect");
    }
  });

  it("migrates old choices together and restores writes and resets in a new instance", () => {
    const disk = storage({
      chat_thread_sidebar_open: "false",
      chat_thread_sidebar_width: "310",
      "agent-native:workspace-app-mode": "fullPage",
      "agent-native.chat-width:main": "440",
      "agent-native.chat-width:aux": "410",
      'agent-native.app-settings:["workspace","mail"]': "true",
      "agent-native.workspace-app": '["workspace","mail"]',
      "t3code:ui-state:v1": '{"appsSectionCollapsed":true}',
      "t3code:right-panel-state:v2": '{"state":{"byThreadKey":{}}}',
    });
    const first = createLayoutStorage(disk);
    expect(first.getItem("chat_thread_sidebar_open")).toBe("false");
    first.setItem("agent-native.chat-width:main", "460");
    first.removeItem("agent-native.workspace-app");
    const updatedBuild = createLayoutStorage(disk);
    expect(updatedBuild.getItem("agent-native:workspace-app-mode")).toBe("fullPage");
    expect(updatedBuild.getItem("agent-native.chat-width:main")).toBe("460");
    expect(updatedBuild.getItem("chat_thread_sidebar_width")).toBe("310");
    expect(updatedBuild.getItem("agent-native.chat-width:aux")).toBe("410");
    expect(updatedBuild.getItem('agent-native.app-settings:["workspace","mail"]')).toBe("true");
    expect(updatedBuild.getItem("t3code:ui-state:v1")).toBe('{"appsSectionCollapsed":true}');
    expect(updatedBuild.getItem("agent-native.workspace-app")).toBeNull();
    expect(JSON.parse(disk.getItem(LAYOUT_PREFERENCES_KEY)!)).toMatchObject({ version: 1 });
    disk.setItem("chat_thread_sidebar_open", "true");
    expect(updatedBuild.getItem("chat_thread_sidebar_open")).toBe("false");
  });

  it("uses defaults for absent or corrupt entries and preserves unrelated storage", () => {
    const disk = storage({
      [LAYOUT_PREFERENCES_KEY]: '{"version":1,"entries":{"chat_thread_sidebar_open":false}}',
    });
    const layout = createLayoutStorage(disk);
    expect(layout.getItem("chat_thread_sidebar_open")).toBeNull();
    layout.setItem("theme", "dark");
    expect(disk.getItem("theme")).toBe("dark");
    disk.setItem(LAYOUT_PREFERENCES_KEY, "broken");
    expect(layout.getItem("agent-native:workspace-app-mode")).toBeNull();
  });

  it("does not reopen a canceled Desktop signup when Dispatch is opened after restart", () => {
    const dispatch = "https://labs.agent-native.com/dispatch";
    const resume = dispatch + "/connect-agent?step=resume";
    expect(savedAppPage(resume, dispatch)).toBeNull();
    expect(savedAppPage(dispatch + "/connect-agent?step=connect", dispatch)).toBe(
      dispatch + "/connect-agent?step=connect",
    );
    const custom = "https://workspace.example.test/dispatch";
    const page = custom + "/connect-agent?step=resume";
    expect(savedAppPage(page, custom)).toBe(page);
  });

  it("lets Mail resolve the current mailbox before opening an account-bound page again", () => {
    const base = "https://labs.example.test/mail-2";
    for (const path of [
      "/home?account=one%40example.test",
      "/home?account=one%40example.test&folder=all&filters=unread",
      "/one%40example.test/inbox",
    ]) {
      expect(savedAppPage(base + path, base)).toBe(base + "/home");
    }
    expect(savedAppPage(base + "/home?split=other", base)).toBe(base + "/home?split=other");
    const docs = "https://labs.example.test/content-2";
    expect(savedAppPage(docs + "/home?account=qa", docs)).toBe(docs + "/home?account=qa");
  });

  it("restores only app pages within the current app, rebased onto its deployment", () => {
    expect(
      savedAppPage("https://old.example/app/inbox?q=hello#today", "https://new.example/app"),
    ).toBe("https://new.example/app/inbox?q=hello#today");
    expect(
      savedAppPage(
        "https://identity.example/oauth/callback?code=secret",
        "https://app.example/app",
      ),
    ).toBeNull();
    expect(savedAppPage("javascript:alert(1)", "https://app.example/")).toBeNull();
    expect(savedAppPage("https://app.example/sign-in", "https://app.example/")).toBeNull();
  });
});
