import {
  EXTERNAL_ASSISTANT_PROVIDERS,
  type AlwaysOnBot,
  type AlwaysOnExternalProviderSpec,
  type AlwaysOnUpsertBotInput,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { BotAvatar, randomAvatarSeed } from "./botAppearance";

function nextAvailableHandle(baseHandle: string, existingBots: ReadonlyArray<AlwaysOnBot>): string {
  const taken = new Set(existingBots.map((bot) => bot.handle).filter(Boolean));
  if (!taken.has(baseHandle)) return baseHandle;
  for (let suffix = 2; suffix < 100; suffix += 1) {
    const candidate = `${baseHandle}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${baseHandle}-${Date.now().toString(36).slice(-4)}`;
}

export function AddAssistantDialog({
  open,
  existingBots,
  detectedHarnesses,
  onOpenChange,
  onCreateLocal,
  onQuickAddExternal,
}: {
  readonly open: boolean;
  readonly existingBots: ReadonlyArray<AlwaysOnBot>;
  readonly detectedHarnesses: ReadonlySet<"claude-code" | "codex">;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreateLocal: () => void;
  readonly onQuickAddExternal: (
    spec: AlwaysOnExternalProviderSpec,
    input: AlwaysOnUpsertBotInput,
  ) => Promise<boolean>;
}) {
  const gt = useGT();
  const [busyProvider, setBusyProvider] = useState<string | null>(null);

  const connect = async (spec: AlwaysOnExternalProviderSpec) => {
    if (busyProvider !== null) return;
    setBusyProvider(spec.id);
    const handle = nextAvailableHandle(spec.defaultHandle, existingBots);
    const sameProviderCount = existingBots.filter((bot) => bot.externalProvider === spec.id).length;
    const name =
      sameProviderCount === 0 ? spec.defaultName : `${spec.defaultName} ${sameProviderCount + 1}`;
    const ok = await onQuickAddExternal(spec, {
      name,
      handle,
      icon: "bot",
      color: spec.color,
      avatarSeed: randomAvatarSeed(),
      externalProvider: spec.id,
      allowTeammateMentions: false,
      instructions: "",
      proactive: false,
      wakes: [],
    }).finally(() => setBusyProvider(null));
    if (ok) onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{gt("Add assistant")}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            <button
              type="button"
              className="flex w-full items-center justify-between gap-3 rounded-lg border border-border/60 bg-card px-3 py-2.5 text-left transition-colors hover:bg-accent/50"
              onClick={() => {
                onOpenChange(false);
                onCreateLocal();
              }}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-muted text-foreground">
                  <PlusIcon aria-hidden className="size-4" />
                </span>
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{gt("New assistant")}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {gt("Local Agent-Native assistant")}
                  </div>
                </div>
              </div>
              <Badge size="sm" variant="secondary">
                {gt("Local")}
              </Badge>
            </button>

            <div className="border-t border-border/50 pt-2">
              <div className="divide-y divide-border/40 rounded-lg border border-border/60 bg-card">
                {EXTERNAL_ASSISTANT_PROVIDERS.map((spec) => {
                  const detected =
                    spec.kind === "harness" &&
                    detectedHarnesses.has(spec.id as "claude-code" | "codex");
                  const isBusy = busyProvider === spec.id;
                  const alreadyAdded = existingBots.some((bot) => bot.externalProvider === spec.id);

                  return (
                    <div
                      key={spec.id}
                      className="flex items-center justify-between gap-3 px-3 py-2.5"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <BotAvatar
                          size="sm"
                          bot={{
                            icon: "bot",
                            color: spec.color,
                            avatarSeed: `preview-${spec.id}`,
                            externalProvider: spec.id,
                          }}
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-medium">{spec.label}</span>
                            {detected ? (
                              <Badge size="sm" variant="secondary">
                                {gt("Detected")}
                              </Badge>
                            ) : null}
                          </div>
                          <div className="truncate text-xs text-muted-foreground">
                            @{spec.defaultHandle}
                          </div>
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant={detected ? "default" : "outline"}
                        disabled={busyProvider !== null}
                        onClick={() => void connect(spec)}
                      >
                        {isBusy ? (
                          gt("Adding…")
                        ) : alreadyAdded ? (
                          gt("Add another")
                        ) : spec.kind === "harness" ? (
                          gt("Add")
                        ) : (
                          <>
                            {gt("Connect")}
                            <ArrowUpRightIcon aria-hidden className="size-3.5" />
                          </>
                        )}
                      </Button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
