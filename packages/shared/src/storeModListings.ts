import { msg } from "gt-i18n";
import { createStoreModListings } from "../../../agent-native/upstream/packages/mods/desktop/store/storeModListings.ts";
export const {
  nativeToolListings,
  immichModListings,
  staticEditorListings,
  localWebModListings,
  hasLocalWebListings,
  guestModListings,
} = createStoreModListings(msg);
