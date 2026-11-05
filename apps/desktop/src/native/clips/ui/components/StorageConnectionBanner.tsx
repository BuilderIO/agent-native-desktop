import { IconExternalLink, IconUpload } from "@tabler/icons-react";
import { agentNativeNaming } from "../lib/recorder-error.ts";

// The source's storage setup help (app.tsx 499); only the product name is renamed for the host.
const HELP_TEXT = agentNativeNaming(
  "Clips is 100% free and open source, so you need to hook up a way to store your clips. Connect storage with Builder.io for free-tier storage and AI, or use S3-compatible object storage and your own LLM keys.",
);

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
