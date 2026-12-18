import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { GhosttyHudBridge, GhosttyHudStatePayload } from "../../../ghostty-hud-preload.ts";

declare global {
  interface Window {
    readonly ghosttyHud?: GhosttyHudBridge;
  }
}

function ClaudeMark({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 256 257"
      preserveAspectRatio="xMidYMid"
      aria-hidden="true"
      className={className}
      fill="#d97757"
    >
      <path d="m50.228 170.321 50.357-28.257.843-2.463-.843-1.361h-2.462l-8.426-.518-28.775-.778-24.952-1.037-24.175-1.296-6.092-1.297L0 125.796l.583-3.759 5.12-3.434 7.324.648 16.202 1.101 24.304 1.685 17.629 1.037 26.118 2.722h4.148l.583-1.685-1.426-1.037-1.101-1.037-25.147-17.045-27.22-18.017-14.258-10.37-7.713-5.25-3.888-4.925-1.685-10.758 7-7.713 9.397.649 2.398.648 9.527 7.323 20.35 15.75L94.817 91.9l3.889 3.24 1.555-1.102.195-.777-1.75-2.917-14.453-26.118-15.425-26.572-6.87-11.018-1.814-6.61c-.648-2.723-1.102-4.991-1.102-7.778l7.972-10.823L71.42 0 82.05 1.426l4.472 3.888 6.61 15.101 10.694 23.786 16.591 32.34 4.861 9.592 2.592 8.879.973 2.722h1.685v-1.556l1.36-18.211 2.528-22.36 2.463-28.776.843-8.1 4.018-9.722 7.971-5.25 6.222 2.981 5.12 7.324-.713 4.73-3.046 19.768-5.962 30.98-3.889 20.739h2.268l2.593-2.593 10.499-13.934 17.628-22.036 7.778-8.749 9.073-9.657 5.833-4.601h11.018l8.1 12.055-3.628 12.443-11.342 14.388-9.398 12.184-13.48 18.147-8.426 14.518.778 1.166 2.01-.194 30.46-6.481 16.462-2.982 19.637-3.37 8.88 4.148.971 4.213-3.5 8.62-20.998 5.184-24.628 4.926-36.682 8.685-.454.324.519.648 16.526 1.555 7.065.389h17.304l32.21 2.398 8.426 5.574 5.055 6.805-.843 5.184-12.962 6.611-17.498-4.148-40.83-9.721-14-3.5h-1.944v1.167l11.666 11.406 21.387 19.314 26.767 24.887 1.36 6.157-3.434 4.86-3.63-.518-23.526-17.693-9.073-7.972-20.545-17.304h-1.36v1.814l4.73 6.935 25.017 37.59 1.296 11.536-1.814 3.76-6.481 2.268-7.13-1.297-14.647-20.544-15.1-23.138-12.185-20.739-1.49.843-7.194 77.448-3.37 3.953-7.778 2.981-6.48-4.925-3.436-7.972 3.435-15.749 4.148-20.544 3.37-16.333 3.046-20.285 1.815-6.74-.13-.454-1.49.194-15.295 20.999-23.267 31.433-18.406 19.702-4.407 1.75-7.648-3.954.713-7.064 4.277-6.286 25.47-32.405 15.36-20.092 9.917-11.6-.065-1.686h-.583L44.07 198.125l-12.055 1.555-5.185-4.86.648-7.972 2.463-2.593 20.35-13.999-.064.065Z" />
    </svg>
  );
}

function OpenAiMark({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="100 100 411 411"
      preserveAspectRatio="xMidYMid"
      aria-hidden="true"
      className={className}
      fill="currentColor"
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M252.794 108.802C289.191 99.0484 326.265 110.305 351.148 135.135C385.113 126.072 422.85 134.862 449.492 161.505C476.136 188.149 484.925 225.888 475.862 259.85V259.854C500.696 284.735 511.95 321.81 502.198 358.207C492.447 394.602 464.161 421.084 430.215 430.217C421.083 464.162 394.603 492.448 358.206 502.199C321.812 511.951 284.734 500.693 259.852 475.864C225.887 484.927 188.15 476.137 161.507 449.495C134.864 422.851 126.073 385.111 135.136 351.149C110.304 326.266 99.0496 289.192 108.801 252.795C118.552 216.4 146.84 189.918 180.784 180.785C189.917 146.841 216.396 118.553 252.794 108.802ZM374.292 407.145C374.292 411.271 372.092 415.086 368.517 417.148L283.723 466.102C302.487 480.585 327.555 486.459 352.217 479.852C386.997 470.532 410.068 439.312 410.555 405.006V317.717C410.555 315.08 409.125 312.621 406.843 311.303L374.292 292.509V407.145ZM251.868 415.897C248.296 417.959 243.893 417.959 240.317 415.897L155.526 366.942C152.366 390.436 159.811 415.08 177.866 433.136H177.863C203.325 458.594 241.896 462.962 271.85 446.232L347.449 402.586C349.735 401.268 351.148 398.8 351.148 396.163V358.579L251.868 415.897ZM368.602 220.628C366.319 219.309 363.474 219.318 361.191 220.637L328.641 239.431L427.921 296.749C431.496 298.811 433.697 302.627 433.697 306.752V404.661C455.622 395.654 473.244 376.881 479.851 352.218C489.169 317.442 473.668 281.85 444.201 264.274L368.602 220.628ZM177.303 206.34C155.377 215.348 137.756 234.122 131.148 258.783C121.832 293.561 137.331 329.153 166.799 346.727L242.398 390.373C244.68 391.692 247.525 391.684 249.807 390.366L282.357 371.572L183.078 314.253C179.504 312.189 177.303 308.375 177.303 304.251V206.34ZM259.849 279.145V331.858L305.5 358.213L351.15 331.858V279.145L305.5 252.789L259.849 279.145ZM327.276 144.9C308.512 130.418 283.445 124.543 258.782 131.15C224.002 140.471 200.931 171.691 200.445 205.995V293.286C200.445 295.923 201.875 298.381 204.158 299.7L236.707 318.493V203.856C236.707 199.731 238.909 195.916 242.483 193.853L327.276 144.9ZM433.137 177.867C407.675 152.407 369.103 148.038 339.149 164.769L263.55 208.415C261.265 209.734 259.852 212.202 259.852 214.838V252.423L359.132 195.105C362.703 193.041 367.108 193.041 370.682 195.105L455.473 244.06C458.635 220.567 451.189 195.922 433.135 177.867H433.137Z"
      />
    </svg>
  );
}

function ArrowUpIcon({ className }: { readonly className?: string }) {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 14 14"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M7 11.2V2.8M7 2.8L3.2 6.6M7 2.8L10.8 6.6"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function StopIcon({ className }: { readonly className?: string }) {
  return (
    <svg
      width="9"
      height="9"
      viewBox="0 0 10 10"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <rect x="1.5" y="1.5" width="7" height="7" rx="1.5" />
    </svg>
  );
}

function CopyIcon({ className }: { readonly className?: string }) {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect
        x="5.5"
        y="5.5"
        width="8"
        height="8"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <path
        d="M3.5 10.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  );
}

function CheckIcon({ className }: { readonly className?: string }) {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M3.5 8.5 6.5 11.5 12.5 4.5"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const DEFAULT_STATE: GhosttyHudStatePayload = {
  mode: "natural-language-terminal",
  theme: "dark",
  providers: [
    { provider: "claude", displayName: "Claude", connected: true, model: "claude-sonnet-4-6" },
    { provider: "chatgpt", displayName: "ChatGPT", connected: true, model: "gpt-5.4" },
  ],
  activeProvider: "claude",
  selectedError: null,
  redactedCount: 0,
  cwd: "",
  canPaste: true,
  status: "idle",
  prompt: "",
  command: "",
  explanation: "",
  needsEditor: false,
  errorMessage: null,
  sessionId: 0,
};

export function GhosttyHudApp() {
  const [state, setState] = useState<GhosttyHudStatePayload>(DEFAULT_STATE);
  const [draftPrompt, setDraftPrompt] = useState("");
  const [attachedError, setAttachedError] = useState<string | null>(null);
  const [errorExpanded, setErrorExpanded] = useState(false);
  const [copiedLocal, setCopiedLocal] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const lastSessionRef = useRef<number>(-1);

  useEffect(() => {
    const api = window.ghosttyHud;
    if (!api) return;
    let active = true;
    const handleIncoming = (next: GhosttyHudStatePayload | null | undefined) => {
      if (!active || !next) return;
      setState(next);
      if (next.sessionId !== lastSessionRef.current) {
        lastSessionRef.current = next.sessionId;
        setDraftPrompt(next.prompt);
        setAttachedError(next.selectedError);
        setErrorExpanded(false);
        setCopiedLocal(false);
        requestAnimationFrame(() => {
          const input = inputRef.current;
          if (input) {
            input.focus();
            const len = input.value.length;
            input.setSelectionRange(len, len);
          }
          const rect = rootRef.current?.getBoundingClientRect();
          if (rect && rect.height > 0) api.resize(Math.ceil(rect.height));
        });
      } else {
        requestAnimationFrame(() => {
          const rect = rootRef.current?.getBoundingClientRect();
          if (rect && rect.height > 0) api.resize(Math.ceil(rect.height));
        });
      }
    };
    void api.getInitialState().then(handleIncoming);
    const unsubscribe = api.onState(handleIncoming);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useLayoutEffect(() => {
    const node = rootRef.current;
    const api = window.ghosttyHud;
    if (!node || !api) return;
    const report = () => {
      const rect = node.getBoundingClientRect();
      const nextHeight = Math.ceil(rect.height);
      if (nextHeight > 0) api.resize(nextHeight);
    };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const connectedProviders = state.providers.filter((p) => p.connected);
  const hasAnyProvider = connectedProviders.length > 0;
  const activeProviderInfo =
    state.providers.find((p) => p.provider === state.activeProvider && p.connected) ??
    connectedProviders[0] ??
    null;
  const activeProvider: "claude" | "chatgpt" = activeProviderInfo?.provider ?? state.activeProvider;
  const isClaude = activeProvider === "claude";
  const isFixMode = state.mode === "fix-this-error";
  const hasResult = Boolean(state.command || state.explanation || state.status === "streaming");
  const isResultReady = state.status === "ready" && state.command.trim().length > 0;
  const isPromptModified = draftPrompt.trim() !== state.prompt.trim();
  const canSubmit =
    hasAnyProvider &&
    state.status !== "streaming" &&
    (draftPrompt.trim().length > 0 || Boolean(attachedError?.trim()));

  const handleSubmit = () => {
    if (!canSubmit) return;
    setCopiedLocal(false);
    window.ghosttyHud?.submit({
      prompt: draftPrompt.trim(),
      provider: activeProvider,
      selectedError: attachedError,
    });
  };

  const handleInsert = () => {
    if (!state.command.trim()) return;
    if (state.canPaste) {
      window.ghosttyHud?.insertCommand(state.command);
    } else {
      window.ghosttyHud?.copyCommand(state.command);
      setCopiedLocal(true);
    }
  };

  const handleCopy = () => {
    if (!state.command.trim()) return;
    window.ghosttyHud?.copyCommand(state.command);
    setCopiedLocal(true);
  };

  const handleToggleProvider = () => {
    const other: "claude" | "chatgpt" = activeProvider === "claude" ? "chatgpt" : "claude";
    const otherInfo = state.providers.find((p) => p.provider === other);
    if (otherInfo?.connected) {
      window.ghosttyHud?.setProvider(other);
    } else {
      window.ghosttyHud?.connectProvider(other);
    }
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (state.status === "streaming") {
          window.ghosttyHud?.cancelStream();
        } else {
          window.ghosttyHud?.dismiss();
        }
        return;
      }
      if (event.metaKey && event.key.toLowerCase() === "c" && isResultReady) {
        const selection = window.getSelection()?.toString();
        if (!selection) {
          event.preventDefault();
          handleCopy();
        }
        return;
      }
      if (
        event.metaKey &&
        event.shiftKey &&
        event.key.toLowerCase() === "p" &&
        connectedProviders.length > 1
      ) {
        event.preventDefault();
        handleToggleProvider();
        return;
      }
      if (
        event.key === "Enter" &&
        !event.shiftKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        isResultReady &&
        !isPromptModified
      ) {
        event.preventDefault();
        handleInsert();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const errorLines = attachedError
    ? attachedError.split("\n").filter((l) => l.trim().length > 0)
    : [];
  const firstErrorLine = errorLines[0]?.trim() ?? "";
  // Show the top submit button only while empty, streaming, or editing the prompt.
  // Once a command is ready, Insert is the single clear primary action.
  const showTopSubmit = !isResultReady || isPromptModified;

  return (
    <div
      ref={rootRef}
      data-hud-theme={state.theme}
      data-hud-provider={activeProvider}
      className="w-full"
    >
      <div className="hud-shell rounded-[13px] overflow-hidden">
        {!hasAnyProvider ? (
          <div className="min-h-[50px] px-3.5 py-2.5 flex items-center justify-between gap-3">
            <span className="text-[13px] text-[var(--hud-ink-muted)] truncate">
              Connect Claude or ChatGPT in Agent Native
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => window.ghosttyHud?.connectProvider("claude")}
                className="h-7 px-2.5 rounded-[7px] inline-flex items-center gap-1.5 text-[12px] font-medium cursor-pointer transition-colors border border-[var(--hud-border)] bg-[var(--hud-pill-bg)] text-[var(--hud-ink)] hover:bg-[var(--hud-pill-hover)]"
              >
                <ClaudeMark className="w-3 h-3 shrink-0" />
                <span>Claude</span>
              </button>
              <button
                type="button"
                onClick={() => window.ghosttyHud?.connectProvider("chatgpt")}
                className="h-7 px-2.5 rounded-[7px] inline-flex items-center gap-1.5 text-[12px] font-medium cursor-pointer transition-colors border border-[var(--hud-border)] bg-[var(--hud-pill-bg)] text-[var(--hud-ink)] hover:bg-[var(--hud-pill-hover)]"
              >
                <OpenAiMark className="w-3 h-3 shrink-0" />
                <span>ChatGPT</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            {attachedError ? (
              <div className="px-3.5 pt-2.5 pb-0 flex flex-col gap-1.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  <button
                    type="button"
                    onClick={() => setErrorExpanded((prev) => !prev)}
                    aria-label="Inspect attached terminal error"
                    className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer group"
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ background: "var(--hud-error-dot)" }}
                    />
                    <span
                      className="hud-mono text-[11.5px] truncate group-hover:opacity-90"
                      style={{ color: "var(--hud-error-ink)" }}
                    >
                      {firstErrorLine}
                    </span>
                    {errorLines.length > 1 ? (
                      <span className="text-[11px] text-[var(--hud-ink-subtle)] shrink-0">
                        {errorLines.length} lines
                      </span>
                    ) : null}
                    {state.redactedCount > 0 ? (
                      <span className="text-[10.5px] text-[var(--hud-ink-subtle)] shrink-0">
                        · {state.redactedCount} redacted
                      </span>
                    ) : null}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAttachedError(null);
                      setErrorExpanded(false);
                    }}
                    aria-label="Remove attached error"
                    className="w-5 h-5 rounded-md flex items-center justify-center text-[var(--hud-ink-subtle)] hover:text-[var(--hud-ink)] hover:bg-[var(--hud-surface-hover)] cursor-pointer shrink-0 text-[13px] leading-none"
                  >
                    ×
                  </button>
                </div>
                {errorExpanded ? (
                  <pre className="hud-mono text-[11px] leading-[1.45] m-0 py-1.5 px-2 rounded-[7px] max-h-24 overflow-y-auto whitespace-pre-wrap break-all select-text bg-[var(--hud-pill-bg)] text-[var(--hud-ink-muted)]">
                    {attachedError}
                  </pre>
                ) : null}
              </div>
            ) : null}

            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (isResultReady && !isPromptModified) {
                  handleInsert();
                } else {
                  handleSubmit();
                }
              }}
              className={`px-3.5 flex items-center gap-2 ${
                hasResult || attachedError ? "min-h-[42px] py-2" : "min-h-[48px] py-2"
              }`}
            >
              <input
                ref={inputRef}
                type="text"
                value={draftPrompt}
                onChange={(event) => setDraftPrompt(event.target.value)}
                placeholder={
                  isFixMode
                    ? attachedError
                      ? "Add context or press Return to fix..."
                      : "Describe the error to fix..."
                    : "Describe a command..."
                }
                className={`hud-input flex-1 min-w-0 bg-transparent border-0 outline-none leading-[1.35] tracking-[-0.01em] ${
                  isResultReady && !isPromptModified
                    ? "text-[13px] text-[var(--hud-ink-muted)]"
                    : "text-[14px] text-[var(--hud-ink)]"
                }`}
                autoFocus
              />

              <button
                type="button"
                onClick={handleToggleProvider}
                aria-label={`Switch AI provider (currently ${isClaude ? "Claude" : "ChatGPT"})`}
                className="h-7 px-2 rounded-[7px] inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--hud-ink-muted)] hover:text-[var(--hud-ink)] hover:bg-[var(--hud-surface-hover)] transition-colors cursor-pointer shrink-0"
              >
                {isClaude ? (
                  <ClaudeMark className="w-3 h-3 shrink-0" />
                ) : (
                  <OpenAiMark className="w-3 h-3 shrink-0" />
                )}
                <span>{isClaude ? "Claude" : "ChatGPT"}</span>
              </button>

              {state.status === "streaming" ? (
                <button
                  type="button"
                  onClick={() => window.ghosttyHud?.cancelStream()}
                  aria-label="Stop generating"
                  className={`w-[26px] h-[26px] shrink-0 flex items-center justify-center cursor-pointer transition-opacity hover:opacity-90 ${
                    isClaude
                      ? "rounded-[7px] bg-[#d97757] text-white"
                      : "rounded-full bg-[var(--hud-chatgpt-action-bg)] text-[var(--hud-chatgpt-action-ink)]"
                  }`}
                >
                  <StopIcon />
                </button>
              ) : showTopSubmit ? (
                <button
                  type="submit"
                  disabled={!canSubmit}
                  aria-label={isFixMode ? "Suggest fix" : "Suggest command"}
                  className={`w-[26px] h-[26px] shrink-0 flex items-center justify-center transition-all ${
                    isClaude ? "rounded-[7px]" : "rounded-full"
                  } ${
                    !canSubmit
                      ? "bg-[var(--hud-pill-bg)] text-[var(--hud-ink-subtle)] cursor-default"
                      : isClaude
                        ? "bg-[#d97757] text-white hover:brightness-105 cursor-pointer"
                        : "bg-[var(--hud-chatgpt-action-bg)] text-[var(--hud-chatgpt-action-ink)] hover:opacity-90 cursor-pointer"
                  }`}
                >
                  <ArrowUpIcon />
                </button>
              ) : null}
            </form>

            {state.status === "error" && state.errorMessage ? (
              <div className="px-3.5 py-2 border-t border-[var(--hud-border-subtle)] flex items-center justify-between gap-2">
                <span className="text-[12px] text-[var(--hud-error-ink)] leading-[1.35]">
                  {state.errorMessage}
                </span>
                <button
                  type="button"
                  onClick={handleSubmit}
                  className="text-[12px] font-medium text-[var(--hud-ink-muted)] hover:text-[var(--hud-ink)] cursor-pointer shrink-0"
                >
                  Retry
                </button>
              </div>
            ) : null}

            {hasResult ? (
              <div className="px-3.5 pt-2.5 pb-2.5 border-t border-[var(--hud-border-subtle)] flex flex-col gap-2">
                <div className="flex items-start justify-between gap-2.5">
                  <div className="min-w-0 flex-1 flex flex-col gap-1">
                    {state.command ? (
                      <code className="hud-mono text-[13.5px] font-medium leading-[1.4] tracking-[-0.01em] text-[var(--hud-ink)] break-all select-text">
                        {state.command}
                      </code>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-[12.5px] text-[var(--hud-ink-muted)] py-0.5">
                        <span
                          className="w-1.5 h-1.5 rounded-full hud-streaming-dot"
                          style={{ background: isClaude ? "#d97757" : "var(--hud-ink)" }}
                        />
                        <span>{isFixMode ? "Finding fix..." : "Generating command..."}</span>
                      </span>
                    )}

                    {state.explanation ? (
                      <p className="text-[12px] leading-[1.4] text-[var(--hud-ink-muted)] m-0">
                        {state.explanation}
                      </p>
                    ) : null}
                  </div>

                  {state.command ? (
                    <button
                      type="button"
                      onClick={handleCopy}
                      aria-label={
                        copiedLocal || state.status === "copied" ? "Copied" : "Copy command"
                      }
                      className="w-6 h-6 mt-0.5 rounded-[6px] flex items-center justify-center text-[var(--hud-ink-subtle)] hover:text-[var(--hud-ink)] hover:bg-[var(--hud-surface-hover)] cursor-pointer shrink-0 transition-colors"
                    >
                      {copiedLocal || state.status === "copied" ? <CheckIcon /> : <CopyIcon />}
                    </button>
                  ) : null}
                </div>

                {state.command ? (
                  <div className="flex items-center justify-between gap-3 pt-0.5">
                    <span className="text-[11.5px] text-[var(--hud-ink-subtle)]">
                      {copiedLocal || state.status === "copied"
                        ? "Copied · ⌘V to paste"
                        : "Esc · ⌘C Copy"}
                    </span>

                    <div className="flex items-center gap-3 shrink-0">
                      {isFixMode ? (
                        <button
                          type="button"
                          onClick={() =>
                            window.ghosttyHud?.openInAgentNative({
                              prompt: draftPrompt.trim(),
                              selectedError: attachedError,
                              command: state.command,
                            })
                          }
                          className="text-[12px] font-medium text-[var(--hud-ink-muted)] hover:text-[var(--hud-ink)] transition-colors cursor-pointer bg-transparent border-0 p-0 inline-flex items-center gap-0.5"
                        >
                          <span>Open in Agent Native</span>
                          <span aria-hidden="true" className="text-[11px] opacity-75">
                            ↗
                          </span>
                        </button>
                      ) : null}

                      <button
                        type="button"
                        onClick={handleInsert}
                        className={`h-[26px] px-2.5 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-all ${
                          isClaude
                            ? "rounded-[7px] bg-[#d97757] text-white hover:brightness-105"
                            : "rounded-full bg-[var(--hud-chatgpt-action-bg)] text-[var(--hud-chatgpt-action-ink)] hover:opacity-90"
                        }`}
                      >
                        <span>{state.canPaste ? "Insert" : "Copy"}</span>
                        <span aria-hidden="true" className="text-[11px] opacity-80">
                          ↵
                        </span>
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
