import { expect, it } from "vite-plus/test";

import {
  APP_ICON_KEYS,
  APP_ICON_TONES,
  FALLBACK_APP_ICON_KEYS,
  fallbackAppIconKey,
  resolveAppIconKey,
} from "./appIconKeys";

const NEW_KEYS = [
  "article",
  "trending-up",
  "radar",
  "git-pull-request",
  "heartbeat",
  "lifebuoy",
  "signature",
  "qrcode",
  "arrows-exchange",
  "sitemap",
];

it("assigns a tone to every key and includes the new keys", () => {
  for (const key of APP_ICON_KEYS) expect(APP_ICON_TONES[key]).toBeTruthy();
  for (const key of NEW_KEYS) expect(APP_ICON_KEYS).toContain(key);
});

it("keeps every fallback key known", () => {
  for (const key of FALLBACK_APP_ICON_KEYS) expect(APP_ICON_KEYS).toContain(key);
});

it("derives a deterministic fallback per seed and spreads seeds across the pool", () => {
  expect(fallbackAppIconKey("fleet")).toBe(fallbackAppIconKey("fleet"));
  const seeds = ["fleet", "community", "ledger", "atlas", "pulse", "orbit", "vault", "forge"];
  expect(new Set(seeds.map(fallbackAppIconKey)).size).toBeGreaterThan(3);
});

it("keeps known keys and replaces unknown or missing ones", () => {
  expect(resolveAppIconKey("radar", "x")).toBe("radar");
  expect(FALLBACK_APP_ICON_KEYS).toContain(resolveAppIconKey("nope", "x"));
  expect(FALLBACK_APP_ICON_KEYS).toContain(resolveAppIconKey(undefined, "x"));
});
