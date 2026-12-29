import { useAtomValue } from "@effect/atom-react";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { useGT } from "gt-react";
import {
  FolderOpenIcon,
  MessageSquareIcon,
  XIcon,
  ChevronDownIcon,
  CheckIcon,
  PanelsTopLeftIcon,
  BotIcon,
  FileCode2Icon,
} from "lucide-react";
import {
  lazy,
  Suspense,
  type CSSProperties,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { cn, randomUUID } from "~/lib/utils";
import { primaryServerProvidersAtom } from "~/state/server";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { composerMainSurfaceClassName, ComposerSurface } from "../chat/ComposerSurface";
import { ComposerSelectControl } from "../chat/ComposerControl";
import { ComposerSubmitButton, ComposerSubmitIcon } from "../chat/ComposerSubmitButton";
import { sidebarAppearance } from "./sidebarAppearance";
import "./sidebarAppearance.css";
import { RenderErrorBoundary } from "../RenderErrorBoundary";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import {
  codeServerAssistantRoster,
  readCodeDraft,
  reviewReplacement,
  type CodeReview,
  readCodeTheme,
  withCodeSelection,
  MAX_PROMPT,
  deliverCodeServerMention,
  folderBasename,
  formatCodeServerSelectionPrompt,
  subscribeCodeServerAssistants,
  subscribeCodeServerSelection,
  type CodeServerAssistantOption,
} from "./codeServerMention";
import { formatLauncherError } from "./launcherError";
import { source } from "./sourceClient";

const ChatMarkdown = lazy(() => import("../ChatMarkdown"));
type CodeContext = { location: string; code: string; route?: CodeReview | undefined };

function replyToReview(review: CodeReview, reviewedPatch: string) {
  return source({ action: "codeServerReview", requestId: review.requestId, reviewedPatch });
}

function cancelReview(review?: CodeReview) {
  if (review) void replyToReview(review, "").catch(() => {});
}

interface Turn {
  readonly id: string;
  readonly handle: string;
  readonly question: string;
  readonly context: CodeContext | undefined;
  readonly answer?: string;
}

const CodeServerSnippet = lazy(() => import("./CodeServerSnippet"));

const EMPTY_ASSISTANTS: readonly CodeServerAssistantOption[] = [];
const getAssistants = () => codeServerAssistantRoster();
const getServerAssistants = () => EMPTY_ASSISTANTS;

export function CodeServerActions({
  modern = false,
  actionsHost,
  visible,
  onReload,
}: {
  readonly modern?: boolean;
  readonly actionsHost: HTMLDivElement | null;
  readonly visible: boolean;
  readonly onReload: () => void;
}) {
  const gt = useGT();
  const [project, setProject] = useState<string | undefined>();
  const [switching, setSwitching] = useState(false);
  const rejectionToast = useRef<ReturnType<typeof toastManager.add>>(undefined);
  const [focused, setFocused] = useState(false);
  const [turns, setTurns] = useState<readonly Turn[]>([]);
  const answers = useRef(new Set<AbortController>());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release host reply subscriptions when the project tab closes or changes edition.
  useEffect(() => {
    const pending = answers.current;
    return () => {
      for (const request of pending) request.abort();
    };
  }, []);
  const [askOpen, setAskOpen] = useState(false);
  const [selectedHandle, setSelectedHandle] = useState("");
  const [question, setQuestion] = useState("");
  const [context, setContext] = useState<CodeContext>();
  const promptText = withCodeSelection(question, context);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  const assistants = useSyncExternalStore(
    subscribeCodeServerAssistants,
    getAssistants,
    getServerAssistants,
  );
  const providers = useAtomValue(primaryServerProvidersAtom);
  function driverFor(entry: CodeServerAssistantOption | undefined) {
    if (!entry?.editorProvider) return;
    return (
      providers.find((provider) => provider.instanceId === entry.editorProvider)?.driver ??
      ProviderDriverKind.make(entry.editorProvider)
    );
  }
  const route = context?.route;
  const chosenAssistant = route
    ? assistants.find(
        (entry) => driverFor(entry) === (route.provider === "Claude" ? "claudeAgent" : "codex"),
      )
    : (assistants.find((entry) => entry.handle === selectedHandle) ?? assistants[0]);

  function completeReview(review: CodeReview, answer: string) {
    const replacement = reviewReplacement(answer);
    void replyToReview(review, replacement).catch(() =>
      toastManager.add({ type: "error", title: gt`This review expired. Run Quick Fix again.` }),
    );
    if (answer && !replacement)
      toastManager.add({
        type: "error",
        title: gt`No single replacement was returned. Check the conversation.`,
      });
  }

  function removeContext() {
    cancelReview(route);
    setContext(undefined);
  }
  function closePanel() {
    if (route && !sending) {
      removeContext();
      setQuestion("");
    }
    setAskOpen(false);
  }

  const driver = driverFor(chosenAssistant);
  const { appearance } = sidebarAppearance("auto", driver);
  const [theme, setTheme] = useState<ReturnType<typeof readCodeTheme>>();
  const hostAppearance = useRenderedAppearance();
  const mode = theme ? (theme.dark ? "dark" : "light") : hostAppearance;
  const editorStyle = theme
    ? ({ "--editor-canvas": theme.background, "--foreground": theme.foreground } as CSSProperties)
    : undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the explicitly chosen project folder from the desktop host when Code OSS becomes visible.
  useEffect(() => {
    if (!visible) return;
    let live = true;
    void source({ action: "codeServerStatus" }).then(
      (reply) => {
        if (live) setProject(reply.path);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [visible]);

  const hasAssistants = assistants.length > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Host context-menu selections from the shared local-web selection channel pre-fill the user-confirmed Ask dialog.
  useEffect(() => {
    return subscribeCodeServerSelection(({ action, selection }) => {
      if (action === "theme") {
        const colors = readCodeTheme(selection);
        if (colors) setTheme(colors);
        return;
      }
      if (!visible) return;
      if (action === "inline" || action === "route-comment") {
        const draft = readCodeDraft(selection, action === "route-comment");
        if (!draft) return;
        if (sending) {
          cancelReview(draft.route);
          return;
        }
        cancelReview(route);
        setFocused(false);
        setContext({ location: draft.location, code: draft.code, route: draft.route });
        setQuestion(draft.question);
        setError("");
        setAskOpen(true);
        return;
      }
      if (!hasAssistants || sending) return;
      const prompt = formatCodeServerSelectionPrompt(action, selection);
      if (!prompt) return;
      cancelReview(route);
      setContext(undefined);
      setError("");
      setQuestion(prompt);
      setAskOpen(true);
    });
  }, [visible, hasAssistants, sending, route]);

  function dismissRejection() {
    if (rejectionToast.current === undefined) return;
    toastManager.close(rejectionToast.current);
    rejectionToast.current = undefined;
  }

  function switchFolder() {
    if (switching) return;
    setSwitching(true);
    dismissRejection();
    void source({ action: "codeServerPickProject" })
      .then(
        (reply) => {
          if (!reply.cancelled && reply.path) {
            for (const request of answers.current) request.abort();
            answers.current.clear();
            setTurns([]);
            setContext(undefined);
            setQuestion("");
            setAskOpen(false);
            setProject(reply.path);
            onReload();
          }
        },
        (cause: unknown) => {
          // A rejected selection leaves the active project untouched but says why.
          dismissRejection();
          rejectionToast.current = toastManager.add({
            type: "error",
            title: formatLauncherError(
              cause,
              gt`Could not switch to that folder. Choose another folder.`,
            ),
          });
        },
      )
      .finally(() => {
        setSwitching(false);
      });
  }

  function submitQuestion() {
    if (
      !chosenAssistant ||
      !question.trim() ||
      sending ||
      (context && promptText.length > MAX_PROMPT)
    )
      return;
    setSending(true);
    setError("");
    const id = randomUUID();
    const request = new AbortController();
    if (modern || route) {
      answers.current.add(request);
      setTurns((previous) => [
        ...previous,
        { id, handle: chosenAssistant.handle, question, context },
      ]);
    }
    function failed() {
      request.abort();
      answers.current.delete(request);
      setTurns((previous) => previous.filter((turn) => turn.id !== id));
      setError(gt`Could not send this question to the assistant. Try again.`);
    }
    void deliverCodeServerMention(chosenAssistant, promptText, {
      deliveryId: id,
      ...(project ? { projectPath: project } : {}),
      ...(modern || route
        ? {
            response: {
              signal: request.signal,
              send: (answer: string) => {
                answers.current.delete(request);
                if (route) completeReview(route, answer);
                setTurns((previous) =>
                  previous.map((turn) => (turn.id === id ? { ...turn, answer } : turn)),
                );
              },
            },
          }
        : {}),
    })
      .then((ok) => {
        if (!ok) return failed();
        setContext(undefined);
        setQuestion("");
        if (!focused || route) setAskOpen(false);
      }, failed)
      .finally(() => {
        setSending(false);
      });
  }

  if (!visible) return null;
  const folderLabel = folderBasename(project);
  const picker = (
    <nav aria-label={gt`Chats`} className={cn("flex gap-1.5", focused ? "flex-col" : "flex-wrap")}>
      {assistants.map((entry) => {
        const kind = driverFor(entry);
        const previous = turns.findLast((turn) => turn.handle === entry.handle);
        return (
          <Button
            className={focused ? "w-full justify-start" : undefined}
            key={entry.handle}
            size={focused ? "multiline" : "compact"}
            variant={entry === chosenAssistant ? "outline" : "ghost-muted"}
            aria-pressed={entry === chosenAssistant}
            disabled={sending || !!route}
            onClick={() => setSelectedHandle(entry.handle)}
          >
            {kind ? (
              <ProviderInstanceIcon
                driverKind={kind}
                displayName={entry.name}
                size="compact"
                showBadge={false}
              />
            ) : (
              <BotIcon />
            )}
            <span className="min-w-0 truncate text-left">
              {entry.name}
              {focused && (
                <span className="block truncate text-xs font-normal text-muted-foreground">
                  {previous?.question ??
                    (entry === chosenAssistant && context ? context.location : gt`New chat`)}
                </span>
              )}
            </span>
            {entry === chosenAssistant && <CheckIcon />}
          </Button>
        );
      })}
      {!hasAssistants && <p className="text-sm text-muted-foreground">{gt`No assistants yet`}</p>}
    </nav>
  );

  return (
    <>
      {actionsHost &&
        createPortal(
          <>
            <Button
              size="sm"
              variant="ghost"
              disabled={switching}
              title={project ?? gt`Open a project folder`}
              onClick={switchFolder}
            >
              <FolderOpenIcon className="size-4" />
              {folderLabel ? gt`Folder: ${{ name: folderLabel }}` : gt`Open folder`}
            </Button>
            {assistants.length > 0 ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setError("");
                  setFocused(modern);
                  setAskOpen(true);
                }}
              >
                <MessageSquareIcon className="size-4" />
                {modern ? gt`Agents` : gt`Ask @Agent`}
              </Button>
            ) : null}
          </>,
          actionsHost,
        )}
      {modern || context ? (
        askOpen && (
          <aside
            data-code-agents=""
            data-provider={driver}
            style={editorStyle}
            aria-label={gt`Agents`}
            data-code-mode={focused ? "agents" : "ide"}
            className={cn(
              "order-last flex h-full shrink-0 flex-col border-l bg-sidebar text-foreground",
              focused
                ? "w-full"
                : route
                  ? "w-[min(100%,clamp(360px,42%,540px))]"
                  : "w-[min(380px,100%)]",
            )}
          >
            <header className="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-sm font-medium">
              <div className="flex gap-1 rounded-lg bg-accent/60 p-0.5">
                <Button
                  size="xs"
                  variant={!focused ? "outline" : "ghost-muted"}
                  aria-pressed={!focused}
                  onClick={() => setFocused(false)}
                >
                  <PanelsTopLeftIcon />
                  IDE
                </Button>
                <Button
                  size="xs"
                  variant={focused ? "outline" : "ghost-muted"}
                  aria-pressed={focused}
                  onClick={() => setFocused(true)}
                >
                  <MessageSquareIcon />
                  {gt`Agents`}
                </Button>
              </div>
              <span className="min-w-0 grow truncate text-center text-xs text-muted-foreground">
                {folderLabel}
              </span>
              <Button size="icon-xs" variant="ghost" aria-label={gt`Close`} onClick={closePanel}>
                <XIcon />
              </Button>
            </header>
            <div className="flex min-h-0 flex-1">
              {focused && (
                <div className="flex w-1/4 max-w-64 min-w-36 shrink-0 flex-col gap-3 overflow-auto border-r p-3">
                  <h2 className="flex items-center gap-2 px-2 pt-2 text-sm font-medium">
                    <FolderOpenIcon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">{folderLabel || gt`Workspace`}</span>
                  </h2>
                  {picker}
                </div>
              )}
              <div className="flex min-w-0 flex-1 flex-col">
                <div
                  className={cn(
                    "min-h-0 flex-1 overflow-auto p-3",
                    focused && "mx-auto w-full max-w-3xl px-6 pt-10",
                  )}
                >
                  {(focused || route) && chosenAssistant && (
                    <div className="mb-5 flex items-center gap-2.5">
                      {driver ? (
                        <ProviderInstanceIcon
                          driverKind={driver}
                          displayName={chosenAssistant.name}
                          showBadge={false}
                        />
                      ) : (
                        <BotIcon className="size-5" />
                      )}
                      <h2 className="text-lg font-semibold">{chosenAssistant.name}</h2>
                      <span className="truncate text-sm text-muted-foreground">
                        {route ? gt`Route comments` : (context?.location ?? folderLabel)}
                      </span>
                    </div>
                  )}
                  {!focused && !route && picker}
                  {route && !chosenAssistant && (
                    <p role="alert" className="text-sm">
                      {gt`${{ host: route.provider }} is not connected.`}
                    </p>
                  )}
                  {turns
                    .filter((turn) => turn.handle === chosenAssistant?.handle)
                    .map((turn) => (
                      <div className="my-4 space-y-4 text-sm" key={turn.id}>
                        {turn.context && (
                          <SelectionCard context={turn.context} focused={focused} mode={mode} />
                        )}
                        <div className="ml-auto w-fit max-w-[90%] rounded-2xl bg-accent px-4 py-2 whitespace-pre-wrap wrap-anywhere">
                          {turn.question}
                        </div>
                        <div className="flex items-center gap-2 text-xs font-medium">
                          {driver && chosenAssistant && (
                            <ProviderInstanceIcon
                              driverKind={driver}
                              displayName={chosenAssistant.name}
                              size="compact"
                              showBadge={false}
                            />
                          )}
                          {chosenAssistant?.name}
                        </div>
                        {turn.answer ? (
                          <Suspense fallback={turn.answer}>
                            <ChatMarkdown text={turn.answer} cwd={undefined} parseRawHtml={false} />
                          </Suspense>
                        ) : (
                          <p role="status" className="text-muted-foreground">
                            {gt`Working…`}
                          </p>
                        )}
                      </div>
                    ))}
                  {context && <SelectionCard context={context} focused={focused} mode={mode} />}
                </div>
                <div
                  className={cn(
                    "m-3",
                    focused && "mx-auto mb-6 w-[calc(100%-3rem)] max-w-(--chat-content-max-width)",
                  )}
                >
                  <div data-code-composer={mode} data-sidebar-style={appearance ?? undefined}>
                    <ComposerSurface.Shell>
                      <ComposerSurface.Host>
                        <form
                          onSubmit={(event) => {
                            event.preventDefault();
                            submitQuestion();
                          }}
                        >
                          <div
                            data-chat-composer-main-surface="true"
                            className={composerMainSurfaceClassName()}
                          >
                            <div
                              data-chat-composer-body="true"
                              className="relative px-4 pb-2 pt-3.5 sm:pt-4"
                            >
                              <div className="min-h-[2lh] font-(family-name:--font-composer,var(--font-sans)) text-(length:--font-size-prompt,var(--text-sm)) leading-relaxed">
                                <Textarea
                                  unstyled
                                  rows={1}
                                  value={question}
                                  disabled={sending}
                                  aria-label={gt`New chat`}
                                  placeholder={gt`Paste selected code or ask a question…`}
                                  onChange={(event) => setQuestion(event.target.value)}
                                  onKeyDown={(event) => {
                                    if (event.nativeEvent.isComposing) return;
                                    if (event.key === "Escape") closePanel();
                                    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                                      event.preventDefault();
                                      submitQuestion();
                                    }
                                  }}
                                />
                              </div>
                              {error && (
                                <p role="alert" className="text-xs text-destructive">
                                  {error}
                                </p>
                              )}
                            </div>
                            <div
                              data-chat-composer-footer="true"
                              className="flex min-w-0 items-center justify-end gap-2 px-2 pb-2"
                            >
                              {context && (
                                <div className="mr-auto flex min-w-0 items-center gap-1.5 rounded-lg border bg-card px-1.5 py-0.5 text-xs text-muted-foreground">
                                  <FileCode2Icon className="size-3.5 shrink-0" />
                                  <span className="truncate">@{context.location}</span>
                                  <Button
                                    size="icon-micro"
                                    variant="ghost"
                                    disabled={sending}
                                    aria-label={gt`Remove`}
                                    onClick={removeContext}
                                  >
                                    <XIcon />
                                  </Button>
                                </div>
                              )}
                              {context && promptText.length > MAX_PROMPT && (
                                <span className="mr-auto text-xs text-destructive">
                                  {promptText.length} / {MAX_PROMPT}
                                </span>
                              )}
                              {chosenAssistant && (
                                <Select
                                  value={chosenAssistant.handle}
                                  disabled={sending || !!route}
                                  onValueChange={(value) => {
                                    if (value) setSelectedHandle(value);
                                  }}
                                >
                                  <ComposerSelectControl
                                    aria-label={gt`Assistant`}
                                    className="min-w-0 max-w-[75%]"
                                  >
                                    {driver && (
                                      <ProviderInstanceIcon
                                        driverKind={driver}
                                        displayName={chosenAssistant.name}
                                        size="compact"
                                        showBadge={false}
                                      />
                                    )}
                                    <span className="truncate">{chosenAssistant.name}</span>
                                    <ChevronDownIcon className="size-3.5" />
                                  </ComposerSelectControl>
                                  <SelectPopup>
                                    {assistants.map((entry) => (
                                      <SelectItem key={entry.handle} value={entry.handle}>
                                        {entry.name}
                                      </SelectItem>
                                    ))}
                                  </SelectPopup>
                                </Select>
                              )}
                              <ComposerSubmitButton
                                aria-label={sending ? gt`Sending…` : gt`Send`}
                                disabled={
                                  sending ||
                                  !question.trim() ||
                                  !chosenAssistant ||
                                  (!!context && promptText.length > MAX_PROMPT)
                                }
                              >
                                <ComposerSubmitIcon />
                              </ComposerSubmitButton>
                            </div>
                          </div>
                        </form>
                      </ComposerSurface.Host>
                    </ComposerSurface.Shell>
                  </div>
                </div>
              </div>
            </div>
          </aside>
        )
      ) : (
        <Dialog open={askOpen} onOpenChange={setAskOpen}>
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>{gt`Ask a local assistant`}</DialogTitle>
              <DialogDescription>
                {folderLabel
                  ? gt`Send a question about ${{ name: folderLabel }} to open a side chat beside the editor.`
                  : gt`Send a question to open a side chat beside the editor.`}
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-3">
                {assistants.length > 1 && chosenAssistant ? (
                  <Select
                    value={chosenAssistant.handle}
                    onValueChange={(value) => {
                      if (value) setSelectedHandle(value);
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Assistant`}>
                      <SelectValue>{`@${chosenAssistant.name}`}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {assistants.map((entry) => (
                        <SelectItem key={entry.handle} value={entry.handle}>
                          {`@${entry.name}`}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                ) : null}
                <Textarea
                  rows={5}
                  value={question}
                  placeholder={gt`Paste selected code or ask a question…`}
                  onChange={(event) => setQuestion(event.target.value)}
                />
                {error ? (
                  <p role="alert" className="text-xs text-destructive">
                    {error}
                  </p>
                ) : null}
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" size="sm" onClick={closePanel}>
                {gt`Cancel`}
              </Button>
              <Button
                size="sm"
                disabled={sending || !question.trim() || !chosenAssistant}
                onClick={submitQuestion}
              >
                {sending ? gt`Sending…` : gt`Ask`}
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}

function SelectionCard({
  context,
  focused,
  mode,
}: {
  readonly context: CodeContext;
  readonly focused: boolean;
  readonly mode: "dark" | "light";
}) {
  return (
    <div className="mt-5 overflow-hidden rounded-lg border bg-background">
      <div className="flex items-center gap-2 border-b px-3 py-2 text-xs font-medium">
        <FileCode2Icon className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{context.location}</span>
      </div>
      <div
        className={cn(
          "select-text overflow-auto p-3 font-mono text-xs/5 whitespace-pre-wrap wrap-anywhere",
          focused && "p-5 text-sm/6",
        )}
      >
        <RenderErrorBoundary fallback={context.code}>
          <Suspense fallback={context.code}>
            <CodeServerSnippet
              mode={mode}
              numbered={focused}
              code={context.code}
              location={context.location}
            />
          </Suspense>
        </RenderErrorBoundary>
      </div>
    </div>
  );
}
