import { useId, useState } from "react";
import { IconCopy, IconCheck } from "@tabler/icons-react";
import "./voice.css";
export type VoiceHistoryRow = { id: string; text: string; createdAt: string };
export function VoiceHistory({
  entries,
  onCopy,
}: {
  entries: readonly VoiceHistoryRow[];
  onCopy(id: string): Promise<void>;
}) {
  const id = useId();
  const [copying, setCopying] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function copy(row: VoiceHistoryRow) {
    if (copying) return;
    setCopying(row.id);
    setCopied(null);
    setError(null);
    try {
      await onCopy(row.id);
      setCopied(row.id);
    } catch {
      setError("Could not copy this dictation. Try again.");
    } finally {
      setCopying(null);
    }
  }
  return (
    <section className="voice-settings" aria-labelledby={`${id}-heading`}>
      <header className="voice-settings__header">
        <h2 id={`${id}-heading`}>Dictation history</h2>
        <p>
          Your last 100 dictations are saved on this Mac for this account. Practice samples and
          audio are not saved here.
        </p>
      </header>
      {error && (
        <p className="voice-error" role="alert">
          {error}
        </p>
      )}
      {entries.length === 0 ? (
        <p>No dictations yet. Hold your shortcut to speak, then release to write.</p>
      ) : (
        <ol className="voice-history">
          {entries.map((row) => (
            <li key={row.id}>
              <time dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleString()}</time>
              <p>{row.text}</p>
              <button
                type="button"
                disabled={copying !== null}
                onClick={() => {
                  void copy(row);
                }}
                aria-label={`Copy dictation from ${new Date(row.createdAt).toLocaleString()}`}
              >
                {copied === row.id ? (
                  <IconCheck size={16} aria-hidden="true" />
                ) : (
                  <IconCopy size={16} aria-hidden="true" />
                )}
                {copying === row.id ? "Copying…" : copied === row.id ? "Copied" : "Copy"}
              </button>
            </li>
          ))}
        </ol>
      )}
      {copied && <p role="status">Dictation copied.</p>}
    </section>
  );
}
