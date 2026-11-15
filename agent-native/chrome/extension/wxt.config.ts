import { extensionPublicKey } from "../installation.ts";
import { defineConfig } from "wxt";
import { permissionLists } from "./src/ui/manifest-permissions";

// Adapted from Nanobrowser 19dc8e8a9be6ed06c0ef9ec7de8d84bf6a88c458, Apache-2.0.
export default defineConfig({
  imports: false,
  manifest: {
    key: extensionPublicKey,
    name: "Agent-Native",
    description: "Workspace apps and chat",
    version: "0.0.1",
    minimum_chrome_version: "116",
    ...permissionLists(),
    optional_host_permissions: ["http://*/*", "https://*/*"],
    content_security_policy: {
      extension_pages:
        "script-src 'self'; object-src 'self'; frame-src https: http://localhost:* http://127.0.0.1:*",
    },
  },
});
