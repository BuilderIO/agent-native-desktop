// The deploy configs are part of the brand and host surface, and the bundle guard never sees them: they are
// source files for a Vercel project, not code that lands in the asar. Both of them named another project's
// production hosts (`app.t3.codes`, the latest/nightly channel origins, and a permanent /app redirect there),
// which nobody in this repo deploys but which would publish that router for anyone who ran `vercel deploy`
// here. This puts them inside the guard's scan: the same classifier the bundle guard uses, over the two
// configs, so a foreign host cannot come back into either file without this going red.
// oxlint-disable effecttsgo/node-builtin-import -- boundary requires this outside Effect
import * as NodeFS from "node:fs";

import { expect, it } from "vite-plus/test";

// @ts-expect-error -- plain .mjs module, no types shipped
import { classify, findLeaks } from "./brand-url-guard.mjs";

const CONFIGS = ["apps/web/vercel.ts", "apps/marketing/vercel.ts"];

const readConfig = (file: string) => {
  // A missing file would make this test pass for the wrong reason, so absence is its own failure.
  const text = NodeFS.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  expect(text.trim().length).toBeGreaterThan(0);
  return text;
};

it("scans both deploy configs, not just the bundle", () => {
  expect(CONFIGS.length).toBe(2);
  for (const file of CONFIGS) {
    const { foreign } = classify(findLeaks(readConfig(file), file));
    expect({ file, foreign }).toEqual({ file, foreign: [] });
  }
});
