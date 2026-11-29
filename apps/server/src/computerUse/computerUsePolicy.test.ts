import { describe, expect, it } from "vite-plus/test";

import { classifyComputerUseCommand, collectRefs, type RefInfo } from "./computerUsePolicy.ts";

const refs = (entries: Record<string, RefInfo>) => new Map(Object.entries(entries));
const classify = (
  args: string[],
  known: Record<string, RefInfo> = {},
  currentApp: string | null = null,
) => classifyComputerUseCommand({ args, refs: refs(known), currentApp });

describe("classifyComputerUseCommand", () => {
  it("lets status and permissions run before the thread is armed, and nothing else", () => {
    expect(classify(["status"])).toMatchObject({ action: "allow", needsArm: false });
    expect(classify(["permissions"])).toMatchObject({ action: "allow", needsArm: false });
    expect(classify(["snapshot", "--app", "Notes", "-i"])).toMatchObject({
      action: "allow",
      needsArm: true,
      mutates: false,
    });
  });

  it.each([
    [["permissions", "--request"]],
    [["permissions", "--guide"]],
    [["sandbox", "list"]],
    [["mcp"]],
    [["batch", "[]"]],
    [["clipboard-get"]],
    [["snapshot", "--session", "x"]],
    [["snapshot", "--screenshot", "/tmp/a.html"]],
    [["snapshot", "--trace=/tmp/t"]],
  ])("refuses %j", (args) => {
    expect(classify(args).action).toBe("deny");
  });

  it("refuses credential apps for reads, launches and quits", () => {
    expect(classify(["snapshot", "--app", "1Password"]).action).toBe("deny");
    expect(classify(["launch", "Keychain Access"]).action).toBe("deny");
    expect(classify(["screenshot"], {}, "Bitwarden").action).toBe("deny");
  });

  it("never types into password fields or payment card numbers", () => {
    const known = {
      "@s1:e1": { role: "securetextfield", name: "Field" },
      "@s1:e2": { role: "textfield", name: "Password" },
      "@s1:e3": { role: "textfield", name: "Notes" },
    };
    expect(classify(["type", "@s1:e1", "hunter2"], known).action).toBe("deny");
    expect(classify(["set-value", "@s1:e2", "hunter2"], known).action).toBe("deny");
    expect(classify(["type", "@s1:e3", "4242 4242 4242 4242"], known).action).toBe("deny");
    expect(classify(["type", "@s1:e3", "hello"], known)).toMatchObject({ action: "allow" });
  });

  it("asks before clicking something that sends, deletes or spends", () => {
    const known = {
      "@s1:e1": { role: "button", name: "Send" },
      "@s1:e2": { role: "button", name: "Cancel" },
    };
    const send = classify(["click", "@s1:e1"], known, "Mail");
    expect(send).toMatchObject({ action: "allow", confirm: { summary: 'Click "Send" in Mail' } });
    expect(classify(["click", "@s1:e2"], known, "Mail")).toMatchObject({
      action: "allow",
      confirm: undefined,
    });
  });

  it("asks before Return in a messaging app but not in a text editor", () => {
    expect(classify(["press", "return"], {}, "Slack")).toMatchObject({
      confirm: { summary: "Press return in Slack" },
    });
    expect(classify(["press", "return"], {}, "TextEdit")).toMatchObject({ confirm: undefined });
    expect(classify(["press", "cmd+q"], {}, "TextEdit")).toMatchObject({
      confirm: { summary: "Press cmd+q in TextEdit" },
    });
  });

  it("asks once per class for physical input and always before quitting an app", () => {
    expect(classify(["double-click", "@s1:e1"])).toMatchObject({ confirm: { key: "headed" } });
    expect(classify(["click", "@s1:e1", "--headed"])).toMatchObject({ confirm: { key: "headed" } });
    expect(classify(["close-app", "Notes"])).toMatchObject({
      confirm: { summary: "Quit Notes" },
    });
  });

  it("reads the target app from --app and ignores flag values when finding the command", () => {
    expect(classify(["--headed", "snapshot", "--app", "Notes"])).toMatchObject({
      app: "Notes",
      confirm: { key: "headed" },
    });
  });
});

describe("collectRefs", () => {
  it("indexes every addressable node of a snapshot tree", () => {
    const into = new Map<string, RefInfo>();
    collectRefs(
      {
        data: {
          tree: {
            children: [
              { ref_id: "@s1:e1", role: "button", name: "Send", children: [] },
              { children: [{ ref_id: "@s1:e2", role: "textfield" }] },
            ],
          },
        },
      },
      into,
    );
    expect(into.get("@s1:e1")).toEqual({ role: "button", name: "Send" });
    expect(into.get("@s1:e2")).toEqual({ role: "textfield" });
  });
});
