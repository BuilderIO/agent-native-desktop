import { describe, expect, it } from "vite-plus/test";
import { surfaceVisibilityScript } from "./workspaceAppSurfaceVisibility";

describe("pane surface visibility", () => {
  it("sets the core hidden flag and announces each change once", () => {
    const target = new EventTarget() as EventTarget & Record<string, unknown>;
    let events = 0;
    target.addEventListener("agentnative:surfacevisibilitychange", () => events++);
    const run = (hidden: boolean) =>
      new Function("window", `return ${surfaceVisibilityScript(hidden)}`)(target);
    expect(run(true)).toBe(true);
    expect(target.__agentNativeSurfaceHidden).toBe(true);
    expect(run(true)).toBe(true);
    expect(events).toBe(1);
    expect(run(false)).toBe(false);
    expect(target.__agentNativeSurfaceHidden).toBe(false);
    expect(events).toBe(2);
  });
});
