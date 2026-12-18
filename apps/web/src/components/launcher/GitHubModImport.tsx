import { IconBrandGithub } from "@tabler/icons-react";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, ChevronRightIcon } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { reviewTarget } from "./CommunityMods";
import { GetProgressText, useGetStage } from "./getProgress";
import { formatLauncherError } from "./launcherError";
import { editors, openEditorMods, selectSourceMod } from "./library";
import { ModAppLabel, ModIcon } from "./ModListing";
import { Spinner } from "../ui/spinner";
import { StoreTitle } from "./StoreTitle";
import { source, type GitHubModPreview } from "./sourceClient";

const modLink = /^(?:https:\/\/(?:www\.)?(?:github\.com|raw\.githubusercontent\.com)\/|github:)/i;
const looksLikeModLink = (text: string) => modLink.test(text.trim());

function unsupportedNote(preview: GitHubModPreview, gt: ReturnType<typeof useGT>) {
  const app = editors.find((entry) => entry.id === preview.mod.app);
  return app
    ? gt("This mod was made for a different version of {app}, so it can’t be installed yet.", {
        app: app.name,
      })
    : gt("This mod is for an app that isn’t available on this computer.");
}

function Preview({ preview }: { preview: GitHubModPreview }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const app = editors.find((entry) => entry.id === preview.mod.app);
  const progress = useGetStage(preview.mod.app);
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3.5">
        {preview.icon ? (
          <img alt="" src={preview.icon} className="size-12 shrink-0 rounded-xl shadow-xs" />
        ) : (
          <ModIcon id="custom" />
        )}
        <div className="min-w-0 flex-1">
          <StoreTitle className="text-base leading-tight font-semibold tracking-tight">
            {preview.title}
          </StoreTitle>
          <div className="mt-1 text-xs leading-4 text-muted-foreground">
            {app && <ModAppLabel app={app.name} />}
            {preview.author
              ? (app ? " · " : "") + gt("by {author}", { author: preview.author })
              : null}
          </div>
        </div>
      </div>
      <p className="text-sm wrap-anywhere">{preview.summary}</p>
      {progress && app && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Spinner size="xs" aria-hidden />
          <GetProgressText app={app.id} name={app.name} />
        </p>
      )}
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex items-center justify-between gap-3 border-t pt-3 text-xs text-muted-foreground">
          <a
            className="inline-flex min-w-0 items-center gap-1.5 hover:text-foreground"
            href={preview.source.url}
            target="_blank"
            rel="noreferrer"
          >
            <IconBrandGithub aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="truncate">{preview.source.repo}</span>
            <ArrowUpRightIcon className="size-3 shrink-0" />
          </a>
          <CollapsibleTrigger className="group/details -me-2 inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70">
            {gt("Details")}
            <ChevronRightIcon className="size-3.5 group-data-panel-open/details:rotate-90" />
          </CollapsibleTrigger>
        </div>
        <CollapsiblePanel animate={false}>
          <div className="mt-2 space-y-1.5 rounded-lg border border-border/60 bg-muted/20 p-3 text-xs text-muted-foreground">
            <p>
              {gt("{count, plural, one {Changes {count} file} other {Changes {count} files}}", {
                count: preview.files.length,
              })}
            </p>
            <ul className="space-y-0.5 font-mono text-2xs text-foreground/80">
              {preview.files.map((file) => (
                <li key={file} className="wrap-anywhere">
                  {file}
                </li>
              ))}
            </ul>
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}

function ImportDialog({ initialUrl, close }: { initialUrl: string; close: () => void }) {
  const gt = useGT();
  const hint = useId();
  const [url, setUrl] = useState(initialUrl);
  const [busy, setBusy] = useState<"preview" | "install">();
  const [error, setError] = useState("");
  const [found, setFound] = useState<{ link: string; preview: GitHubModPreview }>();

  async function resolve() {
    const link = url.trim();
    if (!link || busy) return;
    setBusy("preview");
    setError("");
    try {
      const { modUrl } = await source({ action: "modUrlPreview", modUrl: link });
      if (modUrl) setFound({ link, preview: modUrl });
      else setError(gt("Could not read this mod."));
    } catch (e) {
      setError(formatLauncherError(e, gt("Could not read this mod.")));
    }
    setBusy(undefined);
  }

  async function install() {
    if (!found || busy) return;
    const { link, preview } = found;
    const app = reviewTarget(preview);
    if (!app) return;
    setBusy("install");
    setError("");
    try {
      if (app.id === "t3") {
        await openEditorMods(app);
        selectSourceMod(preview.mod);
      } else {
        const result = await source({
          action: "editorStageUrl",
          id: app.id,
          modUrl: link,
          reviewedDigest: preview.digest,
        });
        if (result.setupIssue === "cancelled") {
          setBusy(undefined);
          return;
        }
        if (!result.patch) {
          setError(gt("This change is unavailable."));
          setBusy(undefined);
          return;
        }
        await openEditorMods(app);
      }
      close();
    } catch (e) {
      setError(formatLauncherError(e, gt("Could not install this mod.")));
      setBusy(undefined);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{gt("Import mod from GitHub")}</DialogTitle>
          {found && !reviewTarget(found.preview) ? (
            <p role="alert" className="text-sm text-destructive">
              {unsupportedNote(found.preview, gt)}
            </p>
          ) : (
            <DialogDescription>
              {found
                ? gt("Not listed in the Store. Only install mods from people you trust.")
                : gt("Paste a link to a mod’s repository, folder or mod.json.")}
            </DialogDescription>
          )}
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
            {found ? (
              <Preview preview={found.preview} />
            ) : (
              <div className="space-y-2">
                <Input
                  aria-label={gt("GitHub mod URL")}
                  aria-describedby={hint}
                  placeholder="https://github.com/owner/repo"
                  value={url}
                  disabled={!!busy}
                  autoFocus
                  onChange={(e) => setUrl(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void resolve();
                    }
                  }}
                />
                <p id={hint} className="text-xs text-muted-foreground">
                  {gt("Public repositories only. Branch and folder links work too.")}
                </p>
              </div>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive wrap-anywhere">
                {error}
              </p>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          {found ? (
            <>
              <Button variant="ghost" disabled={!!busy} onClick={() => setFound(undefined)}>
                {gt("Back")}
              </Button>
              <Button
                disabled={!!busy || !reviewTarget(found.preview)}
                onClick={() => void install()}
              >
                {busy === "install" ? gt("Installing…") : gt("Install")}
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" disabled={!!busy} onClick={close}>
                {gt("Cancel")}
              </Button>
              <Button disabled={!url.trim() || !!busy} onClick={() => void resolve()}>
                {busy === "preview" ? gt("Checking…") : gt("Preview")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** Store entry to install a mod from a public GitHub link, beside the app importer on the Mods tab. */
export function GitHubModImport({
  disabled,
  search,
  label,
}: {
  disabled?: boolean;
  search?: string;
  label?: string;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant={search ? "default" : "outline"}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <IconBrandGithub aria-hidden="true" />
        {label ?? gt("Import mod")}
      </Button>
      {open && (
        <ImportDialog
          initialUrl={search && looksLikeModLink(search) ? search.trim() : ""}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}
