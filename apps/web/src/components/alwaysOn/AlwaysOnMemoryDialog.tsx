import { IconChevronRight } from "@tabler/icons-react";
import type {
  AlwaysOnMemoryDocument,
  AlwaysOnSkillId,
  AlwaysOnSkillSummary,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";

export type MemoryView =
  | {
      readonly status: "available";
      readonly documents: ReadonlyArray<AlwaysOnMemoryDocument>;
      readonly skills: ReadonlyArray<AlwaysOnSkillSummary>;
      readonly skillsError?: string | undefined;
      readonly skillsLoading?: boolean | undefined;
    }
  | { readonly status: "unavailable"; readonly message: string };

type EditTarget =
  | { readonly kind: "memory"; readonly document: AlwaysOnMemoryDocument }
  | {
      readonly kind: "skill";
      readonly id: AlwaysOnSkillId;
      readonly name: string;
      readonly revision: string;
    };

interface MemoryActions {
  readonly readSkill: (
    id: AlwaysOnSkillId,
  ) => Promise<{ readonly text: string; readonly revision: string }>;
  readonly save: (target: EditTarget, text: string) => Promise<void>;
  readonly remove: (target: EditTarget) => Promise<void>;
}

interface MemoryDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly memory: MemoryView | null;
  readonly error: string | null;
  readonly refresh: () => void;
  readonly writable: boolean;
  readonly actions: MemoryActions;
}

const memoryFile = { memory: "MEMORY.md", user: "USER.md" } as const;

export function AlwaysOnMemoryDialog(props: MemoryDialogProps) {
  const gt = useGT();
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt("Memory & skills")}</DialogTitle>
        </DialogHeader>
        {props.open ? <MemoryPanel {...props} /> : null}
      </DialogPopup>
    </Dialog>
  );
}

function MemoryPanel({ memory, error, writable, refresh, actions }: MemoryDialogProps) {
  const gt = useGT();
  const [editor, setEditor] = useState<{ target: EditTarget; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const perform = async (action: () => Promise<void>) => {
    setActionError(null);
    setBusy(true);
    try {
      await action();
    } catch (cause: unknown) {
      setActionError(cause instanceof Error ? cause.message : gt("Could not update memory"));
    }
    setBusy(false);
  };

  if (memory?.status === "unavailable" || error !== null) {
    return (
      <DialogPanel>
        <div className="space-y-2">
          <p className="text-sm font-medium">{gt("Memory unavailable")}</p>
          <p className="text-sm text-muted-foreground">
            {error ?? (memory?.status === "unavailable" ? memory.message : null)}
          </p>
          {error === null ? null : (
            <Button variant="outline" onClick={refresh}>
              {gt("Try again")}
            </Button>
          )}
        </div>
      </DialogPanel>
    );
  }
  if (memory === null) {
    return (
      <DialogPanel aria-busy="true">
        <div className="space-y-2">
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
        </div>
      </DialogPanel>
    );
  }
  if (editor !== null) {
    const target = editor.target;
    const label = target.kind === "skill" ? target.name : memoryFile[target.document.target];
    return (
      <>
        <DialogPanel>
          <div className="space-y-2">
            <p className="text-sm font-medium">{label}</p>
            <Textarea
              aria-label={label}
              value={editor.text}
              maxLength={target.kind === "memory" ? target.document.charLimit : undefined}
              readOnly={!writable}
              onChange={(event) => setEditor({ ...editor, text: event.target.value })}
              rows={8}
            />
            {actionError === null ? null : (
              <p role="alert" className="text-sm text-destructive">
                {actionError}
              </p>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setEditor(null);
              setActionError(null);
            }}
          >
            {gt("Back")}
          </Button>
          {writable ? (
            <>
              <Button
                variant="destructive-outline"
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    const confirmed = await requestConfirmDialog(
                      target.kind === "memory"
                        ? gt("Clear {file}?", { file: label })
                        : gt('Delete "{name}"?', { name: label }),
                      { variant: "destructive" },
                    );
                    if (confirmed !== true) return;
                    await actions.remove(target);
                    setEditor(null);
                  })
                }
              >
                {target.kind === "memory" ? gt("Clear") : gt("Delete")}
              </Button>
              <Button
                disabled={busy || (target.kind === "skill" && editor.text.trim().length === 0)}
                onClick={() =>
                  void perform(async () => {
                    await actions.save(target, editor.text);
                    setEditor(null);
                  })
                }
              >
                {gt("Save")}
              </Button>
            </>
          ) : null}
        </DialogFooter>
      </>
    );
  }
  const learnedSkills = memory.skills.filter((skill) => skill.source !== "bundled");
  return (
    <DialogPanel>
      <div className="space-y-4">
        {actionError === null ? null : (
          <p role="alert" className="text-sm text-destructive">
            {actionError}
          </p>
        )}
        <div className="divide-y divide-border rounded-lg border border-border">
          {memory.documents.map((document) => (
            <MemoryRow
              key={document.target}
              label={memoryFile[document.target]}
              detail={document.text.trim() || gt("Nothing remembered yet")}
              disabled={busy}
              onPress={() =>
                setEditor({ target: { kind: "memory", document }, text: document.text })
              }
            />
          ))}
        </div>
        <section className="space-y-1">
          <h3 className="text-sm font-medium">{gt("Learned skills")}</h3>
          {memory.skillsError !== undefined ? (
            <p className="text-sm text-muted-foreground">{memory.skillsError}</p>
          ) : memory.skillsLoading ? (
            <Skeleton className="h-9" />
          ) : learnedSkills.length === 0 ? (
            <p className="text-sm text-muted-foreground">{gt("No learned skills yet")}</p>
          ) : (
            <div className="divide-y divide-border rounded-lg border border-border">
              {learnedSkills.map((skill) => (
                <MemoryRow
                  key={skill.id}
                  label={skill.name}
                  detail={skill.description ?? undefined}
                  disabled={busy}
                  onPress={() =>
                    void perform(async () => {
                      const result = await actions.readSkill(skill.id);
                      setEditor({
                        target: {
                          kind: "skill",
                          id: skill.id,
                          name: skill.name,
                          revision: result.revision,
                        },
                        text: result.text,
                      });
                    })
                  }
                />
              ))}
            </div>
          )}
        </section>
      </div>
    </DialogPanel>
  );
}

function MemoryRow(props: {
  readonly label: string;
  readonly detail?: string | undefined;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <button
      type="button"
      disabled={props.disabled}
      onClick={props.onPress}
      className="flex min-h-10 w-full items-center gap-2 px-3 py-2 text-start hover:bg-accent focus-visible:outline-ring disabled:opacity-60"
    >
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-sm">{props.label}</span>
        {props.detail === undefined ? null : (
          <span className="line-clamp-2 text-xs text-muted-foreground">{props.detail}</span>
        )}
      </span>
      <IconChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
  );
}
