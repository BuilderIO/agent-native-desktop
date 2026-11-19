import { describe, expect, it } from "vite-plus/test";
import { surfaceVisibilityScript } from "./workspaceAppSurfaceVisibility";

describe("pane surface visibility", () => {
  it("can precede a hosted-page bootstrap without calling its boolean result", () => {
    const target = new EventTarget() as EventTarget & Record<string, unknown>;
    new Function(
      "window",
      surfaceVisibilityScript(true) + "\n(function(){window.bootstrapped = true;})();",
    )(target);
    expect(target.__agentNativeSurfaceHidden).toBe(true);
    expect(target.bootstrapped).toBe(true);
  });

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
