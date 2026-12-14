import sidebar from "./reviewed-t3/simple-sidebar.json" with { type: "json" };
import picker from "./reviewed-t3/browser-element-picker.json" with { type: "json" };
import inbox from "./reviewed-t3/inbox.json" with { type: "json" };
import { T3_GUEST_PREVIEW_CAPABILITY } from "./T3GuestPreviewContract.ts";

// Snapshot of BuilderIO/agent-native@49ec10287caa7ebaaea593bb4ee27a5d447a917e
// community-mods/t3/manifest.json. Trust the reviewed SHA-256 of base + patch,
// never a display name or a digest derived from the payload at runtime.
export const reviewedT3Mods = new Map<
  string,
  {
    name: string;
    payload: unknown;
    capability?: string;
  }
>([
  [
    "4a3008eb62bf76e4f0ca95a1c4abf3e26062bbca679b81e6251fa34243dca5e6",
    { name: "Simple Sidebar", payload: sidebar },
  ],
  [
    "3adcd452d74a45e6d3a9bb069ca6b8f90212ecf4aa179420bcd1d485d41e38f6",
    { name: "Browser Element Picker", payload: picker, capability: T3_GUEST_PREVIEW_CAPABILITY },
  ],
  [
    "dc35d30fe5ef2fc18b3c6039b8ca224edc5ae21f58c09d5cc1add6c3829aba2b",
    { name: "Inbox", payload: inbox },
  ],
]);
