import { IconExternalLink, IconUpload } from "@tabler/icons-react";

// Source app.tsx:500, verbatim: this sentence is about the product's storage, not about the macOS app the person has
// to find in System Settings, so it keeps the product name the rest of this app's copy uses ("Open Clips automatically
// on login", "Close the Clips window..."). The Agent-Native rename stays where it has a job - permission panes and the
// quit-and-reopen sentence, whose OS-level row is named Agent-Native.
const HELP_TEXT =
  "Clips is 100% free and open source, so you need to hook up a way to store your clips. Connect storage with Builder.io for free-tier storage and AI, or use S3-compatible object storage and your own LLM keys.";

export function StorageConnectionBanner({ onConnect }: { onConnect: () => void }) {
  return (
    <div className="storage-flow-banner">
      <div className="storage-flow-icon" aria-hidden>
        <IconUpload size={17} stroke={1.8} />
      </div>
      <div className="storage-flow-copy">
        <div className="storage-flow-title">Connect storage to upload your clips</div>
        <div className="storage-flow-sub">{HELP_TEXT}</div>
      </div>
      <button type="button" className="storage-flow-connect" onClick={onConnect}>
        <IconExternalLink size={14} stroke={2} />
        Connect
      </button>
    </div>
  );
}
