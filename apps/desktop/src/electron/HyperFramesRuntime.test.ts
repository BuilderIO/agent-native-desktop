import { expect, it } from "vite-plus/test";
import { studioUrl } from "./HyperFramesRuntime.ts";

it("accepts only the ready foreground child for the requested Studio project", () => {
  const origin = "http://127.0.0.1:53782";
  const url = origin + "/#project/project";
  const expected = {
    pid: 42,
    mode: "foreground",
    state: "started",
    ready: true,
    host: "127.0.0.1",
    port: 53782,
    projectDir: "/studio/project",
    serverUrl: origin,
    studioUrl: url,
  };
  const parse = (overrides: Partial<typeof expected>) =>
    studioUrl(JSON.stringify({ result: { ...expected, ...overrides } }), 42, expected.projectDir);
  expect(parse({})).toEqual({ origin, url });
  for (const change of [
    { pid: 43 },
    { mode: "background" },
    { state: "reused" },
    { ready: false },
    { projectDir: "/other/project" },
    { host: "0.0.0.0" },
    { port: 0 },
    { port: 65536 },
    { serverUrl: origin + "/other" },
    { studioUrl: "https://example.org" },
  ])
    expect(() => parse(change)).toThrow();
});
