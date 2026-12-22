// oxlint-disable effecttsgo/node-builtin-import -- Main owns the scoped local feature-config file.
// Local Clips feature-config store.
//
// Mirrors the source tray app's `app_data_dir/feature-config.json`
// (config.rs get_feature_config/set_feature_config). While the server-synced
// settings services are not yet wired, this is the only real service: feature
// config reads and writes a local atomic file, and every remote method returns a
// typed `unavailable` rather than inventing an off/saved value.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  SettingsError,
  safeFeatureConfig,
  type Preferences,
  type Session,
} from "./SettingsBackend.ts";
import type { FeatureConfig, SettingsServices } from "./SettingsServices.ts";

// The popover's Dictate hint needs the voice shortcut preference (source app.tsx:1105/1120),
// which lives in clips-recorder/settings.json. Read it without widening the SettingsServices
// contract: the settings backend owns the same file for the settings window.
export async function readStoredPreferences(stateDir: string): Promise<Preferences> {
  const file = NodePath.join(stateDir, "clips-recorder", "settings.json");
  let raw: string;
  try {
    raw = await NodeFS.promises.readFile(file, "utf8");
  } catch {
    // A missing file is the source default: no saved shortcut, so "fn" applies.
    return {};
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return {};
  return data as Preferences;
}

export function createLocalFeatureConfigServices(options: { stateDir: string }): SettingsServices {
  const file = NodePath.join(options.stateDir, "clips-recorder", "feature-config.json");
  const unavailable = async (): Promise<never> => {
    throw new SettingsError("unavailable");
  };
  return {
    async getFeatureConfig(_session: Session): Promise<FeatureConfig> {
      let text: string;
      try {
        text = await NodeFS.promises.readFile(file, "utf8");
      } catch {
        // A missing file is the source default (empty config; the caller's
        // component fallbacks apply), never an error.
        return {};
      }
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        return {};
      }
      return safeFeatureConfig(value) ? (value as FeatureConfig) : {};
    },
    async setFeatureConfig(_session: Session, config: FeatureConfig): Promise<void> {
      if (!safeFeatureConfig(config)) throw new SettingsError("invalid");
      const dir = NodePath.dirname(file);
      await NodeFS.promises.mkdir(dir, { recursive: true, mode: 0o700 });
      const temp = `${file}.${NodeCrypto.randomUUID()}.tmp`;
      await NodeFS.promises.writeFile(temp, JSON.stringify(config), { mode: 0o600 });
      await NodeFS.promises.rename(temp, file);
    },
    readSnapshot: unavailable,
    readSignIn: unavailable,
    chooseRewindExcludedApps: unavailable,
    native: unavailable,
    update: unavailable,
    action: unavailable,
  };
}
