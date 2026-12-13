import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  CUSTOM_APP_MOD_MAX_BYTES,
  type CustomAppRecord,
  type CustomAppTransferModInput,
  type CustomAppTransferModResult,
  type EnvironmentId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { msg, T, useGT, Var } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import { useContext, useEffect } from "react";

import { Alert, AlertDescription } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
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
import { MenuItem } from "~/components/ui/menu";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";
import { useAtomCommand } from "~/state/use-atom-command";

import { isPersonalMod } from "./customApp.logic";
import { customAppsState, transferCustomAppMod } from "./customAppsState";

const FILE_EXTENSION = ".anmod.json";

type Exported = Extract<CustomAppTransferModResult, { _tag: "Exported" }>;
type ImportReview = Extract<CustomAppTransferModResult, { _tag: "Review" }>;
type Target = { environmentId: EnvironmentId; appId: string; appName: string; commitSha?: string };
type Step =
  | { _tag: "ChooseFile"; error?: string }
  | { _tag: "Loading" }
  | { _tag: "Installing" }
  | { _tag: "Failed"; message: string; reviewAgain?: string }
  | Exported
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
  return { _tag: "Failed", message };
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
    } else if (value._tag === "Exported" && input._tag === "Export") {
      replace(pending, { ...target, step: value });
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
  const { canAct, replace, send } = useTransferFlow();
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
        if (disabled) return;
        if (target.commitSha !== undefined) {
          void send(target, null, {
            _tag: "Export",
            appId: target.appId,
            commitSha: target.commitSha,
          });
        } else if (canAct(target)) {
          replace(null, { ...target, step: { _tag: "ChooseFile" } });
        }
      }}
    >
      {target.commitSha === undefined ? <T>Import mod…</T> : <T>Export mod…</T>}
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
  const reviewed = step._tag === "Review" || step._tag === "Exported";
  const exporting = commitSha !== undefined;
  const reviewAgain = step._tag === "Failed" ? step.reviewAgain : undefined;

  const chooseFile = async (file: File) => {
    if (!canAct(request)) return;
    if (!file.name.endsWith(FILE_EXTENSION) || file.size > CUSTOM_APP_MOD_MAX_BYTES) {
      replace(request, {
        ...request,
        step: { _tag: "ChooseFile", error: gt("Choose an .anmod.json file up to 512 KiB.") },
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

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !installing) replace(request, null);
      }}
    >
      <DialogPopup showCloseButton={!installing}>
        <DialogHeader>
          <DialogTitle>{exporting ? <T>Export mod</T> : <T>Import mod</T>}</DialogTitle>
          <DialogDescription>
            {exporting
              ? gt("Export from {appName}", { appName })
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
                disabled={!ready || !canTransfer}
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
                  <T>Choose an .anmod.json file up to 512 KiB.</T>
                </p>
              )}
            </>
          )}
          {(step._tag === "Loading" || installing) && (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner size="sm" aria-hidden />
              {installing ? <T>Installing mod…</T> : <T>Preparing mod review…</T>}
            </p>
          )}
          {step._tag === "Failed" && (
            <Alert variant="error">
              <AlertDescription>{step.message}</AlertDescription>
            </Alert>
          )}
          {reviewed && ready && canTransfer && <ModTransferReview review={step} />}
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
          {step._tag === "Review" && (
            <Button
              disabled={!ready || !canTransfer}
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
          {step._tag === "Exported" && (
            <Button
              disabled={!ready || !canTransfer}
              onClick={() => {
                if (canAct(request) && replace(request, null)) downloadMod(appId, step);
              }}
            >
              <T>Download mod</T>
            </Button>
          )}
          {reviewAgain !== undefined && (
            <Button
              disabled={!ready || !canTransfer}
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

function ModTransferReview({ review }: { review: ImportReview | Exported }) {
  const gt = useGT();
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
      <Alert variant="warning" role="note">
        <TriangleAlertIcon className="size-4" />
        <AlertDescription>
          {review._tag === "Exported" ? (
            <T>
              This file includes source code. Share it only with people who have access to this
              app’s source.
            </T>
          ) : (
            <T>This package contains runnable code. Only install mods from people you trust.</T>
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
