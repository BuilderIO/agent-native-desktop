// oxlint-disable effecttsgo/node-builtin-import -- Private local settings fixtures.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, test } from "vite-plus/test";
import { SettingsError, type Session } from "./SettingsBackend.ts";
import type { FeatureConfig } from "./SettingsServices.ts";
import { createLocalFeatureConfigServices } from "./LocalFeatureConfigServices.ts";

const session = {} as Session;

async function stateDir() {
  return NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "local-feature-config-"));
}

test("feature config defaults to empty when absent", async () => {
  const services = createLocalFeatureConfigServices({ stateDir: await stateDir() });
  expect(await services.getFeatureConfig(session)).toEqual({});
});

test("feature config round-trips", async () => {
  const services = createLocalFeatureConfigServices({ stateDir: await stateDir() });
  const config: FeatureConfig = {
    configVersion: 2,
    localRecordingMode: "separate",
    voiceEnabled: false,
  };
  await services.setFeatureConfig(session, config);
  expect(await services.getFeatureConfig(session)).toEqual(config);
});

test("feature config rejects an invalid patch and keeps the old config", async () => {
  const services = createLocalFeatureConfigServices({ stateDir: await stateDir() });
  await expect(
    services.setFeatureConfig(session, { localRecordingMode: "bogus" } as never),
  ).rejects.toEqual(new SettingsError("invalid"));
  expect(await services.getFeatureConfig(session)).toEqual({});
});

test("feature config treats a corrupt file as the default", async () => {
  const dir = await stateDir();
  await NodeFSP.mkdir(NodePath.join(dir, "clips-recorder"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(dir, "clips-recorder", "feature-config.json"), "{ nope");
  const services = createLocalFeatureConfigServices({ stateDir: dir });
  expect(await services.getFeatureConfig(session)).toEqual({});
});

test("feature config is written owner-only", async () => {
  const dir = await stateDir();
  const services = createLocalFeatureConfigServices({ stateDir: dir });
  await services.setFeatureConfig(session, { clipsEnabled: true });
  const stat = await NodeFSP.stat(NodePath.join(dir, "clips-recorder", "feature-config.json"));
  expect(stat.mode & 0o777).toBe(0o600);
});

test("remote services report typed unavailable", async () => {
  const services = createLocalFeatureConfigServices({ stateDir: await stateDir() });
  await expect(services.readSnapshot(session)).rejects.toEqual(new SettingsError("unavailable"));
  await expect(services.readSignIn(session)).rejects.toEqual(new SettingsError("unavailable"));
  await expect(services.chooseRewindExcludedApps(session)).rejects.toEqual(
    new SettingsError("unavailable"),
  );
  await expect(services.update(session, "check")).rejects.toEqual(new SettingsError("unavailable"));
  await expect(services.action(session, "logs.open")).rejects.toEqual(
    new SettingsError("unavailable"),
  );
});

test("readStoredPreferences reads settings.json and defaults to empty", async () => {
  const dir = await stateDir();
  await NodeFSP.mkdir(NodePath.join(dir, "clips-recorder"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(dir, "clips-recorder", "settings.json"),
    JSON.stringify({ voiceShortcut: "both", voiceCustomShortcut: "" }),
  );
  const { readStoredPreferences } = await import("./LocalFeatureConfigServices.ts");
  expect(await readStoredPreferences(dir)).toEqual({
    voiceShortcut: "both",
    voiceCustomShortcut: "",
  });
});

test("readStoredPreferences defaults to empty when settings.json is absent or corrupt", async () => {
  const { readStoredPreferences } = await import("./LocalFeatureConfigServices.ts");
  expect(await readStoredPreferences(await stateDir())).toEqual({});
  const dir = await stateDir();
  await NodeFSP.mkdir(NodePath.join(dir, "clips-recorder"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(dir, "clips-recorder", "settings.json"), "{ nope");
  expect(await readStoredPreferences(dir)).toEqual({});
});
