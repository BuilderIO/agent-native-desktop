import { useGT } from "gt-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  applyChange,
  FORMAT,
  MAX_HANDY_JSON_BYTES,
  MAX_SNIPPET_LENGTH,
  previewChange,
  readHandyExport,
  SNIPPETS,
  triggerKey,
  type Snippet,
  type TranscriptChange,
} from "../../../../../agent-native/upstream/packages/mods/desktop/handyTranscript.ts";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import {
  nativeExternalHandySnippets,
  nativeExternalStatus,
  type NativeExternalAppStatus,
} from "./nativeExternalClient";
import { nativeInstallRefusal, nativeInstallRefusalMessage } from "./launcherError";

function ownsHandy(status: NativeExternalAppStatus) {
  return (
    status.id === "handy" &&
    status.installed &&
    status.verified &&
    status.source === "managed" &&
    status.teamId === "UWFLB4GC25" &&
    status.version === "0.10.3" &&
    status.pinnedVersion === status.version &&
    !!status.appPath &&
    !!status.profileDir
  );
}

export function HandyTranscriptTools({ status }: { status: NativeExternalAppStatus }) {
  const modes = [FORMAT, SNIPPETS].filter((id) => status.enabledMods.includes(id));
  if (!ownsHandy(status) || !modes.length) return null;
  return (
    <TranscriptSession
      key={JSON.stringify([status.appPath, status.profileDir])}
      status={status}
      format={modes.includes(FORMAT)}
      snippets={modes.includes(SNIPPETS)}
    />
  );
}

function LiveSnippets({
  state,
  problem,
  busy,
  unread,
  empty,
  onChange,
}: {
  state: string;
  problem: string;
  busy: boolean;
  unread: boolean;
  empty: boolean;
  onChange: (on: boolean) => void;
}) {
  const gt = useGT();
  const refusal = nativeInstallRefusal("handy", problem);
  const messages: Record<string, string> = {
    on: gt`On. Say only a saved phrase and Handy types its replacement.`,
    broken: gt`Snippets aren’t running, so dictation is typed unchanged.`,
    "other-hook": gt`Handy already runs its own transcription script, so it was left unchanged.`,
    "edited-snippets": gt`The saved snippet file was edited, so it was left unchanged.`,
    "off-edited": gt`Snippets are off. The edited snippet file was left as it is.`,
    running: gt`Quit Handy, then try again.`,
    personal: gt`You also have your own copy of Handy, so snippets were left unchanged.`,
    "no-data": gt`Open Handy once, then try again.`,
    none: gt`Save a phrase first.`,
    "too-many": gt`Only 100 phrases can run while you dictate. Remove some, then try again.`,
    duplicate: gt`Two saved phrases are the same. Remove one, then try again.`,
    phrase: gt`A phrase or its replacement is empty or too long. Remove it and save it again.`,
    value: gt`A phrase or its replacement is empty or too long. Remove it and save it again.`,
    multiline: gt`Snippets used while dictating must be one line.`,
    unread: gt`Couldn’t read your saved snippets.`,
    damaged: gt`Your saved snippets were damaged. A copy was kept and the list starts empty.`,
    unsaved: gt`That change wasn’t saved. Try again.`,
    failed: gt`Couldn’t change snippets. Try again.`,
  };
  return (
    <div className="space-y-2 border-t pt-3">
      <h4 className="font-medium">{gt`While you dictate`}</h4>
      <p role="status" className="text-muted-foreground">
        {refusal
          ? nativeInstallRefusalMessage(refusal)
          : (messages[problem || state] ??
            gt`Say only a saved phrase to type its replacement. Phrases stay on this Mac.`)}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy || unread || empty}
          onClick={() => onChange(true)}
        >
          {state === "on" ? gt`Update phrases` : gt`Turn on`}
        </Button>
        {(state === "on" || state === "broken") && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onChange(false)}>
            {gt`Turn off`}
          </Button>
        )}
      </div>
    </div>
  );
}

function TranscriptSession({
  status,
  format,
  snippets,
}: {
  status: NativeExternalAppStatus;
  format: boolean;
  snippets: boolean;
}) {
  const gt = useGT();
  const [text, setText] = useState("");
  const [dictation, setDictation] = useState("");
  const [previous, setPrevious] = useState<string[]>([]);
  const [range, setRange] = useState<[number, number] | null>(null);
  const [change, setChange] = useState<TranscriptChange | null>(null);
  const [message, setMessage] = useState("");
  const [retry, setRetry] = useState<(() => void) | null>(null);
  const [phrases, setPhrases] = useState<Snippet[]>([]);
  const [phrase, setPhrase] = useState("");
  const [value, setValue] = useState("");
  const [tools, setTools] = useState({ format, snippets });
  // The saved list is read before it can be edited, so an edit never overwrites it unseen.
  const [live, setLive] = useState({ state: "", problem: "", read: false, busy: true });

  /** Resolves false when the change did not reach the stored list. */
  async function sync(change: { snippets?: Snippet[]; on?: boolean }) {
    setLive((current) => ({ ...current, busy: true }));
    const reply = await nativeExternalHandySnippets(change).catch(() => null);
    // A save that failed goes back to the list as it is stored.
    if (!reply && change.on === undefined) setPhrases(phrases);
    setLive((current) =>
      reply
        ? {
            state: reply.state,
            problem: reply.problem ?? "",
            read: reply.snippets !== null,
            busy: false,
          }
        : { ...current, problem: change.on === undefined ? "unsaved" : "failed", busy: false },
    );
    return !!reply;
  }
  async function keep(next: Snippet[]) {
    setPhrases(next);
    if (live.read) return sync({ snippets: next });
    setLive((current) => ({ ...current, problem: "unsaved" }));
    return true;
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads files on disk, which no atom holds.
  useEffect(() => {
    if (!snippets) return;
    void nativeExternalHandySnippets().then(
      (reply) => {
        if (reply.snippets) setPhrases([...reply.snippets]);
        const read = reply.snippets !== null;
        setLive({ state: reply.state, problem: reply.problem ?? "", read, busy: false });
      },
      () => setLive({ state: "", problem: "unread", read: false, busy: false }),
    );
  }, [snippets]);
  const active = useRef<typeof tools | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // Keep the copy, undo history and phrases. A pending operation belongs to the old tools.
  if (tools.format !== format || tools.snippets !== snippets) {
    setTools({ format, snippets });
    setChange(null);
    setMessage("");
    setRetry(null);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Drop outstanding reads when their tool set leaves the panel.
  useLayoutEffect(
    () => () => {
      if (active.current?.format === format && active.current.snippets === snippets) {
        active.current = null;
      }
    },
    [format, snippets],
  );

  function cancel() {
    active.current = null;
    setRetry(null);
    setChange(null);
    setMessage("");
  }
  function clear() {
    cancel();
    setText("");
    setDictation("");
    setPrevious([]);
    setRange(null);
  }
  // Keep pasted text, files and snippets local. Only request the managed app’s status.
  async function verified(task: () => void) {
    const request = { format, snippets };
    active.current = request;
    setRetry(null);
    setMessage("");
    const next = await nativeExternalStatus("handy").catch(() => null);
    if (request !== active.current) return;
    if (!next) {
      setRetry(() => task);
      return;
    }
    if (
      !ownsHandy(next) ||
      next.appPath !== status.appPath ||
      next.profileDir !== status.profileDir ||
      !next.enabledMods.some((id) => id === FORMAT || id === SNIPPETS)
    ) {
      clear();
      // Unread again, so nothing typed into this stale panel can overwrite the saved list.
      setLive((current) => ({ ...current, problem: "", read: false }));
      setPhrases([]);
      setPhrase("");
      setValue("");
      setMessage(gt`Handy changed. Reopen Handy’s tools to continue.`);
      return;
    }
    if (
      next.enabledMods.includes(FORMAT) !== format ||
      next.enabledMods.includes(SNIPPETS) !== snippets
    ) {
      cancel();
      setMessage(gt`Handy changed. Reopen Handy’s tools to continue.`);
      return;
    }
    task();
  }
  function startCopy(transcript: string) {
    return verified(() => {
      clear();
      setText(transcript);
    });
  }
  async function choose(file: File) {
    cancel();
    const request = { format, snippets };
    active.current = request;
    const content =
      file.size <= MAX_HANDY_JSON_BYTES && /\.json$/i.test(file.name)
        ? await file.text().catch(() => "")
        : "";
    if (request !== active.current) return;
    const transcript = readHandyExport(content);
    if (!transcript) {
      setMessage(gt`Choose a Handy transcript in JSON format, up to 1 MB.`);
      return;
    }
    await startCopy(transcript);
  }
  function preview(operation: typeof FORMAT | typeof SNIPPETS) {
    const node = area.current;
    if (
      !range ||
      !node ||
      node.value !== text ||
      node.selectionStart !== range[0] ||
      node.selectionEnd !== range[1]
    )
      return;
    const result = previewChange(text, range[0], range[1], operation, phrases);
    void verified(() => {
      setChange(result);
      setMessage(
        result
          ? ""
          : operation === FORMAT
            ? gt`Select a passage containing a separate “New paragraph.” or “New line.” sentence.`
            : gt`Select just the words of a saved phrase.`,
      );
    });
  }
  function apply() {
    if (!change) return;
    void verified(() => {
      const next = applyChange(text, change);
      if (next === null) return cancel();
      setPrevious([...previous.slice(-9), text]);
      setText(next);
      setRange(null);
      cancel();
    });
  }
  const key = triggerKey(phrase);
  const duplicate = phrases.some((s) => triggerKey(s.phrase) === key);
  return (
    <section
      aria-label={gt`Handy transcript`}
      className="my-4 space-y-3 rounded-xl border bg-card p-4 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{gt`Handy transcript`}</h3>
        <input
          ref={input}
          hidden
          type="file"
          accept=".json,application/json"
          disabled={!!dictation}
          aria-label={gt`Handy JSON file`}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void choose(file);
          }}
        />
        <Button
          size="sm"
          variant="outline"
          disabled={!!dictation}
          onClick={() => input.current?.click()}
        >
          {text ? gt`Change transcript` : gt`Choose Handy JSON`}
        </Button>
      </div>
      {text ? (
        <p className="text-muted-foreground">
          {gt`Select text to edit. Changes stay in this panel until you close it. The original stays intact.`}
        </p>
      ) : (
        <div className="space-y-2">
          <p className="text-muted-foreground">
            {gt`Copy a transcript from Handy’s History or the text you dictated in another app. Paste it here to edit a copy.`}
          </p>
          <Textarea
            aria-label={gt`Handy dictation`}
            placeholder={gt`Paste your dictation here`}
            rows={4}
            spellCheck={false}
            autoComplete="off"
            value={dictation}
            onChange={(event) => {
              cancel();
              const next = event.currentTarget.value;
              if (
                next.includes("\0") ||
                next.length > MAX_HANDY_JSON_BYTES ||
                new TextEncoder().encode(next).byteLength > MAX_HANDY_JSON_BYTES
              ) {
                setMessage(gt`Paste plain text up to 1 MB.`);
                return;
              }
              setDictation(next);
            }}
          />
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={!dictation.trim()}
              onClick={() => void startCopy(dictation)}
            >{gt`Edit a copy`}</Button>
            {dictation && <Button size="sm" variant="ghost" onClick={clear}>{gt`Clear`}</Button>}
          </div>
        </div>
      )}
      {text && (
        <>
          <Textarea
            ref={area}
            aria-label={gt`Transcript text`}
            rows={5}
            readOnly
            value={text}
            spellCheck={false}
            autoComplete="off"
            onSelect={(event) => {
              const { selectionStart: start, selectionEnd: end } = event.currentTarget;
              if (range && range[0] === start && range[1] === end) return;
              cancel();
              setRange(start < end ? [start, end] : null);
            }}
          />
          <div className="flex flex-wrap gap-2">
            {format && (
              <Button
                size="sm"
                variant="outline"
                disabled={!range}
                onClick={() => preview(FORMAT)}
              >{gt`Format selection`}</Button>
            )}
            {snippets && (
              <Button
                size="sm"
                variant="outline"
                disabled={!range || !phrases.length}
                onClick={() => preview(SNIPPETS)}
              >{gt`Expand selection`}</Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={!previous.length}
              onClick={() => {
                cancel();
                setText(previous.at(-1)!);
                setPrevious(previous.slice(0, -1));
                setRange(null);
              }}
            >
              {gt`Undo`}
            </Button>
            <Button size="sm" variant="ghost" onClick={clear}>{gt`Clear transcript`}</Button>
          </div>
          {change && (
            <div className="space-y-2 rounded-lg bg-muted p-3">
              <p className="font-medium">{gt`Replace selection with`}</p>
              <output className="block max-h-48 overflow-auto whitespace-pre-wrap break-words">
                {change.after}
              </output>
              <div className="flex gap-2">
                <Button size="sm" onClick={apply}>{gt`Apply to copy`}</Button>
                <Button size="sm" variant="outline" onClick={cancel}>{gt`Cancel`}</Button>
              </div>
            </div>
          )}
        </>
      )}
      {retry && (
        <div className="flex flex-wrap items-center gap-2">
          <p
            role="status"
            className="text-muted-foreground"
          >{gt`Could not read the mods for this app.`}</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void verified(retry)}
          >{gt`Try again`}</Button>
        </div>
      )}
      {message && (
        <p role="status" className="text-muted-foreground">
          {message}
        </p>
      )}
      {snippets && (
        <div className="space-y-2 border-t pt-3">
          <h4 className="font-medium">{gt`Snippets`}</h4>
          {phrases.map((s) => (
            <div key={triggerKey(s.phrase)} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{s.phrase}</span>
              <Button
                size="sm"
                variant="ghost"
                disabled={live.busy}
                onClick={() => {
                  cancel();
                  void keep(phrases.filter((item) => item !== s));
                }}
              >{gt`Remove phrase`}</Button>
            </div>
          ))}
          <Input
            aria-label={gt`Spoken phrase`}
            placeholder={gt`Spoken phrase`}
            autoComplete="off"
            maxLength={100}
            value={phrase}
            onChange={(e) => {
              cancel();
              setPhrase(e.target.value);
            }}
          />
          <Textarea
            aria-label={gt`Replacement text`}
            rows={2}
            placeholder={gt`Replacement text`}
            maxLength={MAX_SNIPPET_LENGTH}
            spellCheck={false}
            autoComplete="off"
            value={value}
            onChange={(e) => {
              cancel();
              setValue(e.target.value);
            }}
          />
          {duplicate && <p role="status">{gt`This phrase is already saved.`}</p>}
          <Button
            size="sm"
            variant="outline"
            disabled={live.busy || !key || duplicate || !value.trim()}
            onClick={() => {
              cancel();
              const added = { phrase: phrase.trim(), value };
              void keep([...phrases, added]).then((kept) => {
                if (kept) return;
                // Give the typing back, unless something new has been typed since.
                setPhrase((current) => current || added.phrase);
                setValue((current) => current || added.value);
              });
              setPhrase("");
              setValue("");
            }}
          >{gt`Save phrase`}</Button>
          <LiveSnippets
            state={live.state}
            problem={live.problem}
            busy={live.busy}
            unread={!live.read}
            empty={!phrases.length}
            onChange={(on) => void sync(on ? { snippets: phrases, on } : { on })}
          />
        </div>
      )}
    </section>
  );
}
