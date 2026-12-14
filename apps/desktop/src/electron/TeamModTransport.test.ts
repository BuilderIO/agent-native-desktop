import { describe, expect, it, vi } from "vite-plus/test";
import { createLabsTeamTransport, teamFetchScript } from "./TeamModTransport.ts";

const PAGE = "https://labs.agent-native.com/dispatch/_agent-native/auth/session";

function fakeView(reply: unknown, url = PAGE) {
  const close = vi.fn();
  const run = vi.fn(async () => reply);
  const webContents = {
    setWindowOpenHandler: vi.fn(),
    on: vi.fn(),
    loadURL: vi.fn(async () => undefined),
    getURL: () => url,
    executeJavaScriptInIsolatedWorld: run,
    isDestroyed: () => false,
    close,
  };
  return { view: { webContents: webContents as never }, close, run };
}

describe("team mods Labs transport", () => {
  it("embeds variable data as JSON and never as code", () => {
    const script = teamFetchScript({
      method: "POST",
      path: "/submit",
      headers: { "X-Agent-Native-CSRF": "1" },
      body: { title: `"});alert(1);//` },
    });
    expect(script).toContain("/dispatch/_agent-native/team-mods/submit");
    expect(script).toContain(`credentials":"same-origin"`);
    expect(script).toContain(`redirect":"error"`);
    expect(script.match(/alert\(1\)/g)?.length).toBe(1);
    expect(script).toContain(JSON.stringify(JSON.stringify({ title: `"});alert(1);//` })));
  });

  it("returns the parsed reply and always closes the hidden view", async () => {
    const { view, close, run } = fakeView({ status: 201, text: `{"key":"k"}` });
    const transport = createLabsTeamTransport(
      async () => ({}) as never,
      () => view,
    );
    await expect(transport({ method: "GET", path: "/list" })).resolves.toEqual({
      status: 201,
      json: { key: "k" },
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("refuses a page that was redirected off the first-party page, and a traversal path", async () => {
    const off = fakeView({ status: 200, text: "{}" }, "https://example.com/");
    const transport = createLabsTeamTransport(
      async () => ({}) as never,
      () => off.view,
    );
    await expect(transport({ method: "GET", path: "/list" })).rejects.toThrow();
    expect(off.run).not.toHaveBeenCalled();
    expect(off.close).toHaveBeenCalledTimes(1);
    await expect(transport({ method: "GET", path: "/../x" })).rejects.toThrow("Bad path");
  });
});
