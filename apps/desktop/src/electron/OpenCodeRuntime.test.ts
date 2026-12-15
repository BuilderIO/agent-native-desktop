import { expect, it } from "vite-plus/test";
import { serverEnv } from "./OpenCodeRuntime.ts";

it("keeps the server inside its own profile and off the person's configuration", () => {
  const env = serverEnv("/profile", "secret");
  expect(env.HOME).toBe("/profile/home");
  for (const key of [
    "XDG_DATA_HOME",
    "XDG_CONFIG_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
    "TMPDIR",
  ])
    expect(env[key]?.startsWith("/profile/")).toBe(true);
  expect(env.OPENCODE_PASSWORD).toBe("secret");
  expect(env.OPENCODE_DISABLE_AUTOUPDATE).toBe("1");
  expect(env.OPENCODE_DISABLE_CLAUDE_CODE).toBe("1");
  // Nothing is inherited, so no token, API key or OpenCode setting of the person's reaches it.
  expect(
    Object.keys(env)
      .filter((key) => !/^(XDG_|OPENCODE_)/.test(key))
      .toSorted(),
  ).toEqual(["HOME", "LANG", "PATH", "SHELL", "TMPDIR"]);
});
