import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { msg, T, useGT } from "gt-react";
import { Atom } from "effect/reactivity";
import { useEffect, useId, useRef, useState } from "react";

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
import { Label } from "~/components/ui/label";
import { MenuItem } from "~/components/ui/menu";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";
import { useAtomCommand } from "~/state/use-atom-command";

import { SAVE_MOD_NAME_MAX_LENGTH, saveModFailure, saveModName } from "./customApp.logic";
import { saveCustomAppMod } from "./customAppsState";

type Target = { environmentId: EnvironmentId; appId: string; appName: string };
type Review =
  | { _tag: "Loading" }
  | { _tag: "Failed"; message: string }
  | { _tag: "Ready"; revision: string; files: readonly string[] };

// Both app menus close when an item is chosen. The host keeps the review
// bound to the same app, even if the active pane changes during the request.
const reviewAtom = Atom.make<(Target & { review: Review }) | null>(null);

function useReviewMod() {
  const save = useAtomCommand(saveCustomAppMod);
  const setRequest = useAtomSet(reviewAtom);
  return async ({ environmentId, appId, appName }: Target) => {
    const loading = { environmentId, appId, appName, review: { _tag: "Loading" as const } };
    setRequest(loading);
    const result = await save({ environmentId, input: { appId } });
    setRequest((current) => {
      if (current !== loading) return current;
      if (result._tag !== "Success") {
        if (isAtomCommandInterrupted(result)) return null;
        return {
          ...loading,
          review: {
            _tag: "Failed",
            message: saveModFailure(squashAtomCommandFailure(result)).message,
          },
        };
      }
      return result.value._tag === "Review"
        ? {
            ...loading,
            review: { _tag: "Ready", revision: result.value.revision, files: result.value.files },
          }
        : null;
    });
  };
}

export function SaveAsModItem({
  environmentId,
  appId,
  appName,
  disabled,
}: Target & { disabled: boolean }) {
  const gt = useGT();
  const start = useReviewMod();
  const canSave = useAtomValue(saveCustomAppMod.permissionAtom(environmentId));
  return (
    <MenuItem
      disabled={disabled || !canSave}
      title={
        canSave ? undefined : gt("This connection does not have permission to change custom apps")
      }
      onClick={() => void start({ environmentId, appId, appName })}
    >
      <T>Save as mod</T>
    </MenuItem>
  );
}

export function SaveAsModDialogHost() {
  const [request, setRequest] = useAtom(reviewAtom);
  const requestReview = useReviewMod();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discard a pending review when the desktop host goes away
  useEffect(() => () => setRequest(null), [setRequest]);
  if (!request) return null;
  const { environmentId, appId, appName, review } = request;
  const close = () => setRequest((current) => (current === request ? null : current));
  const start = () => requestReview(request);

  if (review._tag === "Ready") {
    return (
      <ReviewForm
        key={`${appId}:${review.revision}`}
        environmentId={environmentId}
        appId={appId}
        appName={appName}
        revision={review.revision}
        files={review.files}
        onClose={close}
        onReviewAgain={() => void start()}
      />
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Save as mod</T>
          </DialogTitle>
          <DialogDescription>
            <T>Review the changes in your running app before saving them.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {review._tag === "Failed" ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              {review.message}
            </p>
          ) : (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner size="sm" />
              <T>Checking your changes…</T>
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            <T>Close</T>
          </Button>
          {review._tag === "Failed" ? (
            <Button onClick={() => void start()}>
              <T>Try again</T>
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ReviewForm({
  environmentId,
  appId,
  appName,
  revision,
  files,
  onClose,
  onReviewAgain,
}: {
  environmentId: EnvironmentId;
  appId: string;
  appName: string;
  revision: string;
  files: readonly string[];
  onClose: () => void;
  onReviewAgain: () => void;
}) {
  const gt = useGT();
  const save = useAtomCommand(saveCustomAppMod);
  const inputId = useId();
  const errorId = useId();
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ stale: boolean; message: string } | null>(null);
  // State updates land after the click that already submitted, so a ref is what stops a double submit.
  const submitted = useRef(false);
  const name = saveModName(value);
  const empty = files.length === 0;
  const tooLong = value.trim().length > SAVE_MOD_NAME_MAX_LENGTH;

  const submit = async () => {
    if (name === null || empty || submitted.current || failure?.stale) return;
    submitted.current = true;
    setSaving(true);
    setFailure(null);
    const result = await save({
      environmentId,
      input: { appId, confirm: { revision, summary: name } },
    });
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: m(msg("Saved as mod")),
        description: name,
      });
      onClose();
      return;
    }
    submitted.current = false;
    setSaving(false);
    if (!isAtomCommandInterrupted(result)) {
      setFailure(saveModFailure(squashAtomCommandFailure(result)));
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitted.current) onClose();
      }}
    >
      <DialogPopup showCloseButton={!saving}>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>Save as mod</T>
            </DialogTitle>
            <DialogDescription>
              {empty ? (
                <T>There are no changes in your running app to save yet.</T>
              ) : (
                gt("Save these changes to {appName} on this computer only.", { appName })
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              {empty ? null : (
                <>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor={inputId}>
                      <T>Mod name</T>
                    </Label>
                    <Input
                      id={inputId}
                      autoFocus
                      value={value}
                      maxLength={SAVE_MOD_NAME_MAX_LENGTH}
                      disabled={saving}
                      placeholder={gt("Name this mod")}
                      aria-invalid={tooLong}
                      aria-describedby={failure ? errorId : undefined}
                      onChange={(event) => setValue(event.target.value.replace(/[\r\n]/g, " "))}
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <p className="font-medium text-sm">
                      {gt("{count, plural, one {# changed file} other {# changed files}}", {
                        count: files.length,
                      })}
                    </p>
                    <ul
                      aria-label={gt("Changed files")}
                      className="max-h-48 overflow-y-auto rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs"
                    >
                      {files.map((path) => (
                        <li key={path} className="break-all py-0.5">
                          {path}
                        </li>
                      ))}
                    </ul>
                  </div>
                </>
              )}
              {failure ? (
                <p id={errorId} role="alert" className="text-sm text-destructive-foreground">
                  {failure.stale
                    ? gt(
                        "Your app changed after this review. Review the changes again before saving.",
                      )
                    : failure.message}
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" disabled={saving} onClick={onClose}>
              <T>Cancel</T>
            </Button>
            {failure?.stale ? (
              <Button onClick={onReviewAgain}>
                <T>Review again</T>
              </Button>
            ) : (
              <Button type="submit" disabled={name === null || empty || saving} aria-busy={saving}>
                {saving ? <Spinner size="sm" aria-hidden="true" /> : null}
                <T>Save</T>
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
