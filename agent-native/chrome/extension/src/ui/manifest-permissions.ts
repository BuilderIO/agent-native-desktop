import type { UserManifest } from "wxt";
// Adapted from Nanobrowser 19dc8e8a9be6ed06c0ef9ec7de8d84bf6a88c458, Apache-2.0.
export function permissionLists(): Pick<UserManifest, "permissions" | "optional_permissions"> {
  return {
    permissions: [
      "activeTab",
      "nativeMessaging",
      "debugger",
      "tabs",
      "sidePanel",
      "storage",
      "webNavigation",
      "alarms",
      "offscreen",
      "contextMenus",
      "scripting",
    ],
    optional_permissions: [
      "tabCapture",
      "tabGroups",
      "notifications",
      "downloads",
      "downloads.open",
      "clipboardWrite",
    ],
  };
}
