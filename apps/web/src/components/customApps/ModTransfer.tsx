import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  CUSTOM_APP_MOD_MAX_BYTES,
  CUSTOM_APP_MOD_SCREENSHOT_MAX_CHARS,
  CUSTOM_APP_MOD_SCREENSHOT_MAX_COUNT,
  type CustomAppModDescription,
  type CustomAppModDetails,
  type CustomAppModPrivacy,
  type CustomAppRecord,
  type CustomAppTransferModInput,
  type CustomAppTransferModResult,
  type EnvironmentId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { msg, T, useGT, Var } from "gt-react";
import { ChevronDownIcon, CopyIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { type ReactNode, useContext, useEffect, useState } from "react";

import { Alert, AlertDescription } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { MenuItem } from "~/components/ui/menu";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";
import { useAtomCommand } from "~/state/use-atom-command";

import { isPersonalMod } from "./customApp.logic";
import { customAppsState, transferCustomAppMod } from "./customAppsState";

const FILE_EXTENSION = ".anmod.json";
const MAX_LIST_ITEMS = 12;
const MAX_LINE_CHARS = 280;
const SCREENSHOT_MAX_EDGE = 960;

type Exported = Extract<CustomAppTransferModResult, { _tag: "Exported" }>;
type ExportPreview = Extract<CustomAppTransferModResult, { _tag: "Preview" }>;
type ImportReview = Extract<CustomAppTransferModResult, { _tag: "Review" }>;
type Target = { environmentId: EnvironmentId; appId: string; appName: string; commitSha?: string };

/** What the sender typed. Lists are one item per line until they are sent. */
export type Draft = {
  intent: string;
  context: string;
  author: string;
  goal: string;
  examples: string;
  preservedBehaviors: string;
  surfaces: string;
  changes: string;
  acceptanceChecks: string;
  screenshots: ReadonlyArray<string>;
};
export const EMPTY_DRAFT: Draft = {
  intent: "",
  context: "",
  author: "",
  goal: "",
  examples: "",
  preservedBehaviors: "",
  surfaces: "",
  changes: "",
  acceptanceChecks: "",
  screenshots: [],
};
const LIST_FIELDS = [
  "examples",
  "preservedBehaviors",
  "surfaces",
  "changes",
  "acceptanceChecks",
] as const;

type Step =
  | { _tag: "ChooseFile"; error?: string }
  | { _tag: "Describe" }
  | { _tag: "Loading" }
  | { _tag: "Installing" }
  | { _tag: "Failed"; message: string; reviewAgain?: string; exporting?: true }
  | ExportPreview
  | (ImportReview & { contents: string });
type Request = Target & { step: Step };

// The menu unmounts on selection. Keep the review bound to the original app and commit.
const transferAtom = Atom.make<Request | null>(null);

function isTargetReady(record: CustomAppRecord | undefined, commitSha: string | undefined) {
  return (
    !!record?.localPreview &&
    (commitSha === undefined ||
      record.installedMods?.some((mod) => mod.commitSha === commitSha && isPersonalMod(mod)))
  );
}

/** Returns null when a list is longer than the package allows, so nothing is silently dropped. */
function parseLines(text: string): string[] | null {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.length > MAX_LIST_ITEMS || lines.some((line) => line.length > MAX_LINE_CHARS)
    ? null
    : lines;
}

export function toDescription(draft: Draft): CustomAppModDescription | null {
  const intent = draft.intent.trim();
  if (intent.length === 0 || intent.length > MAX_LINE_CHARS) return null;
  const context = draft.context.trim();
  const author = draft.author.trim();
  const goal = draft.goal.trim();
  const lists: Partial<Record<(typeof LIST_FIELDS)[number], string[]>> = {};
  for (const field of LIST_FIELDS) {
    const lines = parseLines(draft[field]);
    if (lines === null) return null;
    if (lines.length > 0) lists[field] = lines;
  }
  return {
    intent,
    ...(context ? { context } : {}),
    ...(author ? { author } : {}),
    ...(goal ? { goal } : {}),
    ...lists,
    ...(draft.screenshots.length > 0 ? { screenshots: [...draft.screenshots] } : {}),
  };
}

function transferFailure(error: unknown, input: CustomAppTransferModInput): Step {
  const reason = typeof error === "object" && error !== null && "reason" in error && error.reason;
  let message: string;
  switch (reason) {
    case "invalid_input":
      message = m(msg("The mod package is invalid."));
      break;
    case "mod_scope":
    case "wrong_app":
      message = m(msg("The mod must contain only source changes for this app."));
      break;
    case "dirty":
      message = m(msg("Save or discard your local changes before transferring a mod."));
      break;
    case "already_installed":
      message = m(msg("This mod is already installed. Remove it first to install it again."));
      break;
    case "mod_conflict":
      message = m(
        msg(
          "This mod no longer fits this version of the app, so nothing was changed. Ask the sender for a new version, or have your agent adapt it.",
        ),
      );
      break;
    case "privacy_blocked":
      message = m(
        msg("This mod contains private data, so it cannot be shared. Remove it and try again."),
      );
      break;
    case "mod_changed":
      if (input._tag === "Import") {
        if (!input.confirm) {
          return {
            _tag: "Failed",
            message: m(msg("This mod needs a different version of the app.")),
          };
        }
        return {
          _tag: "Failed",
          message: m(
            msg("The app changed after this review. Review the mod again before installing."),
          ),
          reviewAgain: input.contents,
        };
      }
      message = m(msg("The selected mod changed. Open the app menu to review it again."));
      break;
    case "build_not_ready":
      message = m(msg("Wait for the app to finish building, then try again."));
      break;
    default:
      message = error instanceof Error ? error.message : m(msg("Could not transfer the mod."));
  }
  return {
    _tag: "Failed",
    message,
    ...(input._tag === "Export" ? { exporting: true as const } : {}),
  };
}

function useTransferFlow() {
  const registry = useContext(RegistryContext);
  const transfer = useAtomCommand(transferCustomAppMod, {
    reportFailure: false,
    reportDefect: false,
  });
  const canAct = (target: Target) => {
    const state = registry.get(customAppsState({ environmentId: target.environmentId, input: {} }));
    return (
      registry.get(transferCustomAppMod.permissionAtom(target.environmentId)) &&
      state._tag === "Success" &&
      isTargetReady(state.value.apps[target.appId], target.commitSha)
    );
  };
  const replace = (expected: Request | null, next: Request | null) => {
    if (registry.get(transferAtom) !== expected) return false;
    registry.set(transferAtom, next);
    return true;
  };
  const send = async (
    target: Target,
    expected: Request | null,
    input: CustomAppTransferModInput,
  ) => {
    const installing = input._tag === "Import" && input.confirm !== undefined;
    const pending: Request = { ...target, step: { _tag: installing ? "Installing" : "Loading" } };
    if (!canAct(target) || !replace(expected, pending)) return;
    const result = await transfer({ environmentId: target.environmentId, input });
    if (registry.get(transferAtom) !== pending) return;
    if (result._tag === "Failure") {
      replace(
        pending,
        isAtomCommandInterrupted(result)
          ? null
          : {
              ...target,
              step: transferFailure(squashAtomCommandFailure(result), input),
            },
      );
      return;
    }

    const value = result.value;
    if (value._tag === "Installed" && installing) {
      replace(pending, null);
      toastManager.add({
        type: "success",
        title: m(msg("Mod installed")),
        description: target.appName,
      });
    } else if (value._tag === "Review" && input._tag === "Import" && !installing) {
      replace(pending, { ...target, step: { ...value, contents: input.contents } });
    } else if (value._tag === "Preview" && input._tag === "Export" && !input.confirm) {
      replace(pending, { ...target, step: value });
    } else if (value._tag === "Exported" && input._tag === "Export" && input.confirm) {
      if (replace(pending, null)) {
        downloadMod(target.appId, value);
        toastManager.add({
          type: "success",
          title: m(msg("Mod file downloaded")),
          description: value.name,
        });
      }
    } else {
      replace(pending, {
        ...target,
        step: { _tag: "Failed", message: m(msg("Could not transfer the mod.")) },
      });
    }
  };
  return { canAct, replace, send };
}

export function ModTransferItem({ disabled, ...target }: Target & { disabled: boolean }) {
  const gt = useGT();
  const { canAct, replace } = useTransferFlow();
  const canTransfer = useAtomValue(transferCustomAppMod.permissionAtom(target.environmentId));
  return (
    <MenuItem
      disabled={disabled || !canTransfer}
      title={
        canTransfer
          ? undefined
          : gt("This connection does not have permission to change custom apps")
      }
      onClick={() => {
        if (disabled || !canAct(target)) return;
        replace(null, {
          ...target,
          step: target.commitSha === undefined ? { _tag: "ChooseFile" } : { _tag: "Describe" },
        });
      }}
    >
      {target.commitSha === undefined ? <T>Import mod…</T> : <T>Share mod…</T>}
    </MenuItem>
  );
}

export function ModTransferDialogHost() {
  const registry = useContext(RegistryContext);
  const request = useAtomValue(transferAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discard pending transfer data when the desktop host goes away
  useEffect(() => () => registry.set(transferAtom, null), [registry]);
  return request && <ModTransferDialog request={request} />;
}

function ModTransferDialog({ request }: { request: Request }) {
  const gt = useGT();
  const { canAct, replace, send } = useTransferFlow();
  const { appId, appName, environmentId, commitSha, step } = request;
  const canTransfer = useAtomValue(transferCustomAppMod.permissionAtom(environmentId));
  const state = useAtomValue(customAppsState({ environmentId, input: {} }));
  const ready = state._tag === "Success" && isTargetReady(state.value.apps[appId], commitSha);
  const installing = step._tag === "Installing";
  const exporting = commitSha !== undefined;
  const reviewAgain = step._tag === "Failed" ? step.reviewAgain : undefined;
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [consented, setConsented] = useState(false);
  const description = toDescription(draft);
  const blocked = step._tag === "Preview" && step.privacy.blocking.length > 0;
  const usable = ready && canTransfer;

  const chooseFile = async (file: File) => {
    if (!canAct(request)) return;
    if (!file.name.endsWith(FILE_EXTENSION) || file.size > CUSTOM_APP_MOD_MAX_BYTES) {
      replace(request, {
        ...request,
        step: { _tag: "ChooseFile", error: gt("Choose an .anmod.json file up to 1 MiB.") },
      });
      return;
    }
    const loading: Request = { ...request, step: { _tag: "Loading" } };
    if (!replace(request, loading)) return;
    const contents = await file.text().catch(() => null);
    if (contents === null || !canAct(loading)) {
      replace(loading, {
        ...request,
        step: {
          _tag: "ChooseFile",
          ...(contents === null ? { error: gt("Could not read the mod file.") } : {}),
        },
      });
      return;
    }
    void send(loading, loading, { _tag: "Import", appId, contents });
  };

  const preview = () => {
    if (commitSha === undefined || description === null) return;
    setConsented(false);
    void send(request, request, { _tag: "Export", appId, commitSha, details: description });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !installing) replace(request, null);
      }}
    >
      <DialogPopup showCloseButton={!installing} className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{exporting ? <T>Share mod</T> : <T>Import mod</T>}</DialogTitle>
          <DialogDescription>
            {exporting
              ? gt("Share from {appName}", { appName })
              : gt("Import into {appName}", { appName })}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {step._tag === "ChooseFile" && (
            <>
              <Input
                nativeInput
                type="file"
                accept={FILE_EXTENSION}
                aria-label={gt("Choose mod file")}
                disabled={!usable}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file) void chooseFile(file);
                }}
              />
              {step.error ? (
                <Alert variant="error">
                  <AlertDescription>{step.error}</AlertDescription>
                </Alert>
              ) : (
                <p className="text-xs text-muted-foreground">
                  <T>Choose an .anmod.json file up to 1 MiB.</T>
                </p>
              )}
            </>
          )}
          {step._tag === "Describe" && (
            <ModTransferDescribe draft={draft} onChange={setDraft} disabled={!usable} />
          )}
          {(step._tag === "Loading" || installing) && (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner size="sm" aria-hidden />
              {installing ? (
                <T>Installing mod…</T>
              ) : exporting ? (
                <T>Preparing mod…</T>
              ) : (
                <T>Preparing mod review…</T>
              )}
            </p>
          )}
          {step._tag === "Failed" && (
            <Alert variant="error">
              <AlertDescription>{step.message}</AlertDescription>
            </Alert>
          )}
          {(step._tag === "Preview" || step._tag === "Review") && usable && (
            <ModTransferReview review={step} />
          )}
          {step._tag === "Preview" && usable && (
            <label className="flex cursor-pointer items-start gap-2.5 text-sm has-data-disabled:cursor-default">
              <Checkbox
                checked={consented}
                disabled={blocked}
                onCheckedChange={(checked) => setConsented(checked === true)}
              />
              <span className="min-w-0">
                <T>
                  I reviewed everything above and want to create a file anyone can read. It leaves
                  this computer only when I send it.
                </T>
              </span>
            </label>
          )}
          {!installing && !canTransfer && (
            <Alert variant="error">
              <AlertDescription>
                <T>This connection does not have permission to change custom apps</T>
              </AlertDescription>
            </Alert>
          )}
          {!installing && canTransfer && !ready && (
            <Alert variant="error">
              <AlertDescription>
                {exporting ? (
                  <T>The running app or the selected mod is no longer available.</T>
                ) : (
                  <T>The app is no longer running locally.</T>
                )}
              </AlertDescription>
            </Alert>
          )}
        </DialogPanel>
        <DialogFooter>
          {!installing && (
            <Button variant="outline" onClick={() => replace(request, null)}>
              <T>Cancel</T>
            </Button>
          )}
          {(step._tag === "Preview" || (step._tag === "Failed" && step.exporting)) && (
            <Button
              variant="outline"
              onClick={() => {
                setConsented(false);
                replace(request, { ...request, step: { _tag: "Describe" } });
              }}
            >
              <T>Edit details</T>
            </Button>
          )}
          {step._tag === "Describe" && (
            <Button disabled={!usable || description === null} onClick={preview}>
              <T>Preview</T>
            </Button>
          )}
          {step._tag === "Review" && (
            <Button
              disabled={!usable || step.conflict !== undefined}
              onClick={() =>
                void send(request, request, {
                  _tag: "Import",
                  appId,
                  contents: step.contents,
                  confirm: { revision: step.revision },
                })
              }
            >
              <T>Install mod</T>
            </Button>
          )}
          {step._tag === "Review" && step.conflict !== undefined && (
            <Button
              variant="outline"
              onClick={() => {
                void navigator.clipboard?.writeText(agentBrief(step, appName));
                toastManager.add({ type: "success", title: m(msg("Agent brief copied")) });
              }}
            >
              <CopyIcon />
              <T>Copy agent brief</T>
            </Button>
          )}
          {step._tag === "Preview" && commitSha !== undefined && (
            <Button
              disabled={!usable || !consented || blocked || description === null}
              onClick={() =>
                void send(request, request, {
                  _tag: "Export",
                  appId,
                  commitSha,
                  details: description ?? { intent: draft.intent },
                  confirm: { revision: step.revision },
                })
              }
            >
              <T>Download mod</T>
            </Button>
          )}
          {reviewAgain !== undefined && (
            <Button
              disabled={!usable}
              onClick={() =>
                void send(request, request, { _tag: "Import", appId, contents: reviewAgain })
              }
            >
              <T>Review again</T>
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function LabeledField({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <Label className="flex w-full flex-col items-stretch">
      <span>{label}</span>
      {children}
      {hint && <span className="font-normal text-muted-foreground text-xs">{hint}</span>}
    </Label>
  );
}

export function ModTransferDescribe({
  draft,
  onChange,
  disabled,
  capture,
}: {
  draft: Draft;
  onChange: (draft: Draft) => void;
  disabled: boolean;
  /** Optional extra way to add a screenshot, shown under the file picker. */
  capture?: ReactNode;
}) {
  const gt = useGT();
  const [imageError, setImageError] = useState(false);
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  const addScreenshots = async (files: ReadonlyArray<File>) => {
    setImageError(false);
    const added: string[] = [];
    for (const file of files) {
      if (draft.screenshots.length + added.length >= CUSTOM_APP_MOD_SCREENSHOT_MAX_COUNT) break;
      const url = await shrinkImage(file);
      if (url === null) setImageError(true);
      else added.push(url);
    }
    if (added.length > 0) onChange({ ...draft, screenshots: [...draft.screenshots, ...added] });
  };
  const listField = (field: (typeof LIST_FIELDS)[number], label: string) => (
    <LabeledField key={field} label={label}>
      <Textarea
        rows={2}
        disabled={disabled}
        value={draft[field]}
        aria-invalid={parseLines(draft[field]) === null || undefined}
        onChange={(event) => set({ [field]: event.currentTarget.value })}
      />
    </LabeledField>
  );
  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-sm">
        <T>
          Tell the person you share this with what it does. They see this before they install it.
        </T>
      </p>
      <LabeledField label={gt("What does this mod do?")}>
        <Input
          autoFocus
          disabled={disabled}
          maxLength={MAX_LINE_CHARS}
          placeholder={gt("Adds a dark toolbar to the inbox")}
          value={draft.intent}
          onChange={(event) => set({ intent: event.currentTarget.value })}
        />
      </LabeledField>
      <LabeledField label={gt("More detail (optional)")}>
        <Textarea
          rows={3}
          disabled={disabled}
          value={draft.context}
          onChange={(event) => set({ context: event.currentTarget.value })}
        />
      </LabeledField>
      <LabeledField
        label={gt("Your name (optional)")}
        hint={gt("Shown to the recipient. It is not verified.")}
      >
        <Input
          disabled={disabled}
          maxLength={80}
          value={draft.author}
          onChange={(event) => set({ author: event.currentTarget.value })}
        />
      </LabeledField>
      <div className="space-y-2">
        <p className="font-medium text-sm">
          <T>Screenshots (optional)</T>
        </p>
        {draft.screenshots.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {draft.screenshots.map((url, index) => (
              <li key={url.slice(-48)} className="relative">
                <img
                  src={url}
                  alt={gt("Screenshot {number}", { number: index + 1 })}
                  className="h-20 rounded-md border object-cover"
                />
                <Button
                  size="icon-xs"
                  variant="media-close"
                  className="absolute -top-1.5 -right-1.5"
                  aria-label={gt("Remove screenshot {number}", { number: index + 1 })}
                  onClick={() =>
                    set({ screenshots: draft.screenshots.filter((_, at) => at !== index) })
                  }
                >
                  <XIcon />
                </Button>
              </li>
            ))}
          </ul>
        )}
        {draft.screenshots.length < CUSTOM_APP_MOD_SCREENSHOT_MAX_COUNT && (
          <Input
            nativeInput
            type="file"
            multiple
            accept="image/png,image/jpeg,image/webp"
            aria-label={gt("Add screenshots")}
            disabled={disabled}
            onChange={(event) => {
              const files = [...(event.currentTarget.files ?? [])];
              event.currentTarget.value = "";
              void addScreenshots(files);
            }}
          />
        )}
        <p
          className={
            imageError ? "text-destructive-foreground text-xs" : "text-muted-foreground text-xs"
          }
        >
          {imageError ? (
            <T>That image could not be added. Use a PNG, JPEG or WebP picture.</T>
          ) : (
            <T>Up to 3 images. Anything on screen is shared, so hide personal details first.</T>
          )}
        </p>
        {capture}
      </div>
      <Collapsible>
        <CollapsibleTrigger className="flex items-center gap-1.5 font-medium text-sm">
          <ChevronDownIcon className="size-4 transition-transform in-data-panel-open:rotate-180" />
          <T>Help an agent adapt this mod (optional)</T>
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <div className="space-y-4 pt-3">
            <p className="text-muted-foreground text-xs">
              <T>
                If the app changes later, an agent can use this to re-apply your idea instead of the
                exact code. Write one item per line.
              </T>
            </p>
            <LabeledField label={gt("Goal")}>
              <Textarea
                rows={2}
                disabled={disabled}
                maxLength={2048}
                value={draft.goal}
                onChange={(event) => set({ goal: event.currentTarget.value })}
              />
            </LabeledField>
            {listField("examples", gt("Examples"))}
            {listField("preservedBehaviors", gt("Behaviors to keep"))}
            {listField("surfaces", gt("Screens and components it touches"))}
            {listField("changes", gt("What it changes"))}
            {listField("acceptanceChecks", gt("How to tell it works"))}
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}

function privacyLabel(kind: string) {
  switch (kind) {
    case "private-key":
      return m(msg("Private key"));
    case "secret-token":
      return m(msg("Secret or access token"));
    case "password-value":
      return m(msg("Password"));
    case "email-address":
      return m(msg("Email address"));
    case "personal-path":
      return m(msg("Path on your computer"));
    case "private-network-address":
      return m(msg("Private network address"));
    case "web-address":
      return m(msg("Web address"));
    case "env-file":
      return m(msg("Environment file"));
    default:
      return kind;
  }
}

export function PrivacyFindings({ privacy }: { privacy: CustomAppModPrivacy }) {
  const gt = useGT();
  const list = (items: CustomAppModPrivacy["blocking"]) => (
    <ul className="mt-1 space-y-0.5 font-mono text-xs">
      {items.map((item) => (
        <li key={`${item.kind}:${item.file}:${item.line}`} className="wrap-anywhere">
          {privacyLabel(item.kind)} · {item.file}:{item.line}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="space-y-2" aria-label={gt("Privacy check")} role="group">
      {privacy.blocking.length > 0 && (
        <Alert variant="error">
          <TriangleAlertIcon className="size-4" />
          <AlertDescription>
            <T>This mod contains private data and cannot be shared. Remove it, then try again.</T>
            {list(privacy.blocking)}
          </AlertDescription>
        </Alert>
      )}
      {privacy.warnings.length > 0 && (
        <Alert variant="warning">
          <TriangleAlertIcon className="size-4" />
          <AlertDescription>
            <T>These may be personal. Check that you want everyone with the file to see them.</T>
            {list(privacy.warnings)}
          </AlertDescription>
        </Alert>
      )}
      {privacy.blocking.length === 0 && privacy.warnings.length === 0 && (
        <p className="text-muted-foreground text-xs">
          <T>No secrets or personal details were found in the changes.</T>
        </p>
      )}
    </div>
  );
}

export type IntentDetails = Omit<CustomAppModDetails, "sharedAt"> & { sharedAt?: string };

/** What the author said this mod is for, shown before anything is installed. */
export function ModIntent({
  details,
  importing,
}: {
  details: IntentDetails | undefined;
  importing: boolean;
}) {
  const gt = useGT();
  const sharedTime = details?.sharedAt ? Date.parse(details.sharedAt) : Number.NaN;
  const shared = Number.isNaN(sharedTime) ? "" : new Date(sharedTime).toLocaleDateString();
  const adaptation: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = details
    ? [
        [gt("Goal"), details.goal ? [details.goal] : []],
        [gt("Examples"), details.examples ?? []],
        [gt("Behaviors to keep"), details.preservedBehaviors ?? []],
        [gt("Screens and components it touches"), details.surfaces ?? []],
        [gt("What it changes"), details.changes ?? []],
        [gt("How to tell it works"), details.acceptanceChecks ?? []],
      ]
    : [];
  return (
    <>
      {details ? (
        <div className="space-y-2 rounded-md border bg-muted/40 px-3 py-2.5">
          <p className="wrap-anywhere font-medium text-sm">{details.intent}</p>
          {details.context && (
            <p className="wrap-anywhere whitespace-pre-wrap text-muted-foreground text-xs">
              {details.context}
            </p>
          )}
          {(details.author || shared) && (
            <p className="text-muted-foreground text-xs">
              {details.author && shared ? (
                <T>
                  From <Var>{details.author}</Var> (not verified) · <Var>{shared}</Var>
                </T>
              ) : details.author ? (
                <T>
                  From <Var>{details.author}</Var> (not verified)
                </T>
              ) : (
                <T>
                  Shared <Var>{shared}</Var>
                </T>
              )}
            </p>
          )}
          {details.screenshots && details.screenshots.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {details.screenshots.map((url, index) => (
                <li key={url.slice(-48)}>
                  <img
                    src={url}
                    alt={gt("Screenshot {number}", { number: index + 1 })}
                    className="h-24 rounded-md border object-cover"
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        importing && (
          <p className="text-muted-foreground text-xs">
            <T>The sender did not describe this mod. Read the changes before you install it.</T>
          </p>
        )
      )}
      {adaptation.some(([, items]) => items.length > 0) && (
        <Collapsible>
          <CollapsibleTrigger className="flex items-center gap-1.5 font-medium text-sm">
            <ChevronDownIcon className="size-4 transition-transform in-data-panel-open:rotate-180" />
            <T>Notes for an agent</T>
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <dl className="space-y-2 pt-2 text-xs">
              {adaptation
                .filter(([, items]) => items.length > 0)
                .map(([title, items]) => (
                  <div key={title}>
                    <dt className="font-medium">{title}</dt>
                    <dd>
                      <ul className="list-disc ps-4 text-muted-foreground">
                        {items.map((item) => (
                          <li key={item} className="wrap-anywhere">
                            {item}
                          </li>
                        ))}
                      </ul>
                    </dd>
                  </div>
                ))}
            </dl>
          </CollapsiblePanel>
        </Collapsible>
      )}
    </>
  );
}

function ModTransferReview({ review }: { review: ExportPreview | ImportReview }) {
  const gt = useGT();
  const details = review.details;
  const importing = review._tag === "Review";
  const conflict = review._tag === "Review" ? review.conflict : undefined;
  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="wrap-anywhere font-medium text-sm">{review.name}</p>
        <p className="text-xs text-muted-foreground">
          <T>
            Version{" "}
            <code>
              <Var>{review.version.slice(0, 12)}</Var>
            </code>
          </T>
        </p>
      </div>
      <ModIntent details={details} importing={importing} />
      <PrivacyFindings privacy={review.privacy} />
      {conflict !== undefined && (
        <Alert variant="error">
          <TriangleAlertIcon className="size-4" />
          <AlertDescription>
            <T>
              This mod does not fit this version of the app, so it cannot be installed as is.
              Nothing was changed. Ask the sender for a new version, or have your agent adapt it.
            </T>
            <ul className="mt-1 font-mono text-xs">
              {conflict.map((path) => (
                <li key={path} className="wrap-anywhere">
                  {path}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      <Alert variant="warning" role="note">
        <TriangleAlertIcon className="size-4" />
        <AlertDescription>
          {importing ? (
            <T>This package contains runnable code. Only install mods from people you trust.</T>
          ) : (
            <T>
              This file includes source code and anyone who has it can read it. Share it only with
              people you trust.
            </T>
          )}
        </AlertDescription>
      </Alert>
      <div className="space-y-1.5">
        <p className="font-medium text-sm">
          <T>Changed files</T>
        </p>
        <ul
          aria-label={gt("Changed files")}
          className="max-h-24 overflow-auto rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs"
        >
          {review.files.map((path) => (
            <li key={path} className="wrap-anywhere py-0.5">
              {path}
            </li>
          ))}
        </ul>
      </div>
      <div className="space-y-1.5">
        <p className="font-medium text-sm">
          <T>Full patch</T>
        </p>
        <pre
          aria-label={gt("Full patch")}
          tabIndex={0}
          className="max-h-56 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs"
        >
          <code>{review.patch}</code>
        </pre>
      </div>
    </>
  );
}

/** Plain text a person can paste into an agent chat to adapt a mod that no longer applies. */
function agentBrief(review: ImportReview, appName: string) {
  const d = review.details;
  const list = (title: string, items: ReadonlyArray<string> | undefined) =>
    items && items.length > 0 ? [`${title}:`, ...items.map((item) => `- ${item}`), ""] : [];
  return [
    `Adapt this mod to the current version of ${appName}. It did not apply as written, so nothing was installed.`,
    "",
    ...(d ? [`Intent: ${d.intent}`, ...(d.context ? [d.context] : []), ""] : []),
    ...(d?.goal ? [`Goal: ${d.goal}`, ""] : []),
    ...list("Examples", d?.examples),
    ...list("Keep these behaviors", d?.preservedBehaviors),
    ...list("Screens and components", d?.surfaces),
    ...list("Changes", d?.changes),
    ...list("Acceptance checks", d?.acceptanceChecks),
    `Files that no longer match: ${(review.conflict ?? []).join(", ")}`,
    "",
    "Original patch (a guide to the intent, not to be applied blindly):",
    review.patch,
  ].join("\n");
}

/** Shrinks a picture to a size the package allows and re-encodes it so metadata is dropped. */
export async function shrinkImage(file: File): Promise<string | null> {
  if (!/^image\/(?:png|jpeg|webp)$/.test(file.type)) return null;
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (bitmap === null) return null;
  const scale = Math.min(1, SCREENSHOT_MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const type of ["image/webp", "image/jpeg"]) {
    for (const quality of [0.85, 0.7, 0.5, 0.35]) {
      const url = canvas.toDataURL(type, quality);
      if (url.startsWith(`data:${type};`) && url.length <= CUSTOM_APP_MOD_SCREENSHOT_MAX_CHARS) {
        return url;
      }
    }
  }
  return null;
}

function downloadMod(appId: string, mod: Exported) {
  const url = URL.createObjectURL(new Blob([mod.contents], { type: "application/json" }));
  const anchor = document.createElement("a");
  const slug = mod.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
  anchor.href = url;
  anchor.download = `${slug || appId}-${mod.version.slice(0, 12)}${FILE_EXTENSION}`;
  anchor.click();
  // Give the browser time to start reading the download stream.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
