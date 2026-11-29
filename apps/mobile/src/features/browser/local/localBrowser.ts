import { useSyncExternalStore } from "react";

import { uuidv4 } from "../../../lib/uuid";
import {
  createLocalBrowserStore,
  readSavedLocalBrowser,
  type LocalBrowserStorage,
} from "./localBrowserStore";

const FILE_NAME = "local-browser.json";

const diskLocalBrowserStorage: LocalBrowserStorage = {
  async load() {
    const { File, Paths } = await import("expo-file-system");
    const file = new File(Paths.document, FILE_NAME);
    if (!file.exists) return null;
    return readSavedLocalBrowser(JSON.parse(await file.text()));
  },
  async save(data) {
    const { File, Paths } = await import("expo-file-system");
    const file = new File(Paths.document, FILE_NAME);
    if (!file.exists) file.create({ intermediates: true });
    file.write(JSON.stringify({ version: 1, ...data }));
  },
};

export const localBrowserStore = createLocalBrowserStore({
  storage: diskLocalBrowserStorage,
  newId: uuidv4,
});

export function useLocalBrowser() {
  return useSyncExternalStore(
    localBrowserStore.subscribe,
    localBrowserStore.getSnapshot,
    localBrowserStore.getSnapshot,
  );
}
