// Adapted from Nanobrowser 19dc8e8a9be6ed06c0ef9ec7de8d84bf6a88c458, Apache-2.0.
export function permissionLists() {
  return {
    permissions: [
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
      "tabGroups",
      "notifications",
      "downloads",
      "downloads.open",
      "clipboardWrite",
    ],
  };
}
