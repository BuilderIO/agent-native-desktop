import { useGT } from "gt-react";
import { ChevronRightIcon, RefreshCwIcon, UsersIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { formatLauncherError } from "./launcherError";
import { source, type TeamEntry } from "./sourceClient";
function knownTeamError(code: string, gt: (text: string) => string) {
  switch (code) {
    case "unauthorized":
      return gt("Sign in to your Builder account to use team mods.");
    case "not-employee":
      return gt("Team mods are only for verified Builder employees.");
    case "not-author":
      return gt("Only the author can change this mod.");
    case "duplicate-key":
      return gt("A team mod with these exact changes already exists.");
    case "too-large":
      return gt("This mod or its screenshots are too large to share.");
    case "unavailable":
      return gt("The team service is not reachable right now.");
    case "not-found":
      return gt("That team mod is no longer available.");
    default:
      return undefined;
  }
}

/** Turns a launcher error such as "invalid: a; b" into a short readable sentence. */
/** The review-screen provenance line for a team mod, shared by every editor that installs one. */
export function TeamSourceLine({ by, revision }: { by: string; revision: number }) {
  const gt = useGT();
  return (
    <p role="status" className="text-xs text-muted-foreground">
      {gt("Shared by {name}, version {revision}. Not reviewed for the public Mod Store.", {
        name: by,
        revision,
      })}
    </p>
  );
}

function teamErrorMessage(error: unknown, fallback: string, gt: (text: string) => string) {
  const text = formatLauncherError(error, fallback);
  const code = text.split(":")[0]?.trim() ?? "";
  const known = knownTeamError(code, gt);
  if (!known) return text;
  const detail = text.slice(code.length + 1).trim();
  return detail ? `${known} ${detail}` : known;
}

function ListingImage({ src }: { src: string }) {
  if (!/^data:image\/(png|jpeg|webp);base64,/.test(src)) return null;
  return <img alt="" className="h-20 w-auto rounded-md border bg-muted object-cover" src={src} />;
}

function TeamCard({
  entry,
  disabled,
  busy,
  onInstall,
  onWithdraw,
}: {
  entry: TeamEntry;
  disabled: boolean;
  busy: boolean;
  onInstall: (entry: TeamEntry) => void;
  onWithdraw: (entry: TeamEntry) => void;
}) {
  const gt = useGT();
  const { listing } = entry;
  const icon = listing.extras?.icon;
  const whatsChanged = listing.extras?.whatsChanged;
  const howToTry = listing.extras?.howToTry;
  return (
    <li className="space-y-2 rounded-xl border bg-card p-3" data-team-key={entry.key}>
      <div className="flex items-start gap-3">
        <div
          aria-hidden
          className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-muted text-xl shadow-xs"
        >
          {icon || <UsersIcon className="size-5 text-muted-foreground" />}
        </div>
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="truncate text-sm font-medium">{listing.title}</p>
          <p className="text-muted-foreground text-xs">
            {gt("{name} - version {revision}", {
              name: entry.author.name || entry.author.email,
              revision: entry.revision,
            })}
          </p>
        </div>
        <div className="flex shrink-0 gap-1.5">
          {entry.isAuthor ? (
            <Button
              size="sm-pill"
              variant="outline"
              disabled={disabled || busy}
              onClick={() => onWithdraw(entry)}
            >
              {gt("Withdraw")}
            </Button>
          ) : null}
          <Button
            size="sm-pill"
            variant="secondary"
            aria-label={gt("Open {name}", { name: listing.title })}
            disabled={disabled || busy}
            onClick={() => onInstall(entry)}
          >
            {gt("Open")}
          </Button>
        </div>
      </div>
      <p className="text-sm">{listing.summary}</p>
      {whatsChanged ? <p className="text-muted-foreground text-xs">{whatsChanged}</p> : null}
      {howToTry ? (
        <p className="text-muted-foreground text-xs">{gt("Try it: {text}", { text: howToTry })}</p>
      ) : null}
      {listing.screenshots?.length ? (
        <div className="flex gap-2 overflow-x-auto">
          {listing.screenshots.map((src) => (
            <ListingImage key={src.slice(-48)} src={src} />
          ))}
        </div>
      ) : null}
      {listing.tags?.length ? (
        <div className="flex flex-wrap gap-1">
          {listing.tags.map((tag) => (
            <Badge key={tag} size="sm" variant="outline">
              {tag}
            </Badge>
          ))}
        </div>
      ) : null}
    </li>
  );
}

interface TeamList {
  scope: string;
  available: boolean;
  preview: boolean;
  items: TeamEntry[] | null;
}

function teamScope(
  appId: string,
  base: string | undefined,
  environmentId: string | null | undefined,
) {
  return [appId, base ?? "", environmentId ?? ""].join("|");
}

function teamRequestKey(
  appId: string,
  base: string | undefined,
  environmentId: string | null | undefined,
  refreshKey: number,
  reload: number,
) {
  return [appId, base ?? "", environmentId ?? "", refreshKey, reload].join("|");
}

/**
 * Mods teammates shared with the team, behind a Team entry that stays closed until the user opens
 * it, so browsing built-in and local mods never contacts the team service. Sharing a mod opens the
 * list so the author sees it. The list is labeled "Preview" while a local directory stands in for
 * the real service.
 */
export function TeamBrowse({
  appId,
  base,
  disabled,
  refreshKey,
  onInstall,
}: {
  appId: string;
  /** The app revision the mods were made against. Required for managed editors. */
  base?: string;
  disabled: boolean;
  /** Changing this reloads the list, for example after the author shares a new version. */
  refreshKey: number;
  onInstall: (entry: TeamEntry) => Promise<void>;
}) {
  const gt = useGT();
  const [list, setList] = useState<TeamList | null>(null);
  const [loadedKey, setLoadedKey] = useState("");
  const [busyKey, setBusyKey] = useState("");
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  // A share before this mounted (the form and the list never show together) opens the list.
  const [expanded, setExpanded] = useState(refreshKey > 0);
  const [seenRefresh, setSeenRefresh] = useState(refreshKey);
  const environmentId = usePrimaryEnvironmentId();
  const requestKey = teamRequestKey(appId, base, environmentId, refreshKey, reload);
  if (refreshKey !== seenRefresh) {
    setSeenRefresh(refreshKey);
    setExpanded(true);
  }
  const loading = expanded && loadedKey !== requestKey;
  const scope = teamScope(appId, base, environmentId);
  // Never show or act on a list that was read for another app, revision or environment.
  const view = list?.scope === scope ? list : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The team list lives in the signed-in team service, so it is read when the user opens Team or the author refreshes.
  useEffect(() => {
    if (!expanded) return;
    let current = true;
    const refresh = () => setReload((n) => n + 1);
    window.addEventListener("team-mod-shared", refresh);
    const key = teamRequestKey(appId, base, environmentId, refreshKey, reload);
    void source({
      action: "teamList",
      id: appId,
      ...(base ? { teamBase: base } : {}),
      ...(environmentId ? { teamEnv: environmentId } : {}),
    }).then(
      (result) => {
        if (!current) return;
        const team = result.team;
        setList({
          scope,
          available: team?.available === true,
          preview: team?.available ? team.preview : false,
          items: team?.available ? (team.items ?? []) : null,
        });
        setError("");
        setLoadedKey(key);
      },
      (failure: unknown) => {
        if (!current) return;
        setList((previous) => (previous?.scope === scope ? previous : null));
        setError(teamErrorMessage(failure, gt("Could not load team mods."), gt));
        setLoadedKey(key);
      },
    );
    return () => {
      current = false;
      window.removeEventListener("team-mod-shared", refresh);
    };
  }, [appId, base, environmentId, refreshKey, reload, expanded, scope, gt]);

  const install = (entry: TeamEntry) => {
    setBusyKey(entry.key);
    setError("");
    return onInstall(entry)
      .catch((failure: unknown) => {
        setError(teamErrorMessage(failure, gt("Could not get this team mod."), gt));
      })
      .then(() => setBusyKey(""));
  };

  const withdraw = (entry: TeamEntry) => {
    setBusyKey(entry.key);
    setError("");
    return source({
      action: "teamWithdraw",
      teamKey: entry.key,
      ...(environmentId ? { teamEnv: environmentId } : {}),
    })
      .then(() => setReload((count) => count + 1))
      .catch((failure: unknown) => {
        setError(teamErrorMessage(failure, gt("Could not withdraw this mod."), gt));
      })
      .then(() => setBusyKey(""));
  };

  return (
    <section className="space-y-2" aria-label={gt("Team mods")}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="font-medium text-sm">
            <button
              type="button"
              aria-expanded={expanded}
              className="flex items-center gap-1 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => setExpanded((value) => !value)}
            >
              <ChevronRightIcon className={expanded ? "size-4 rotate-90" : "size-4"} />
              {gt("Team mods")}
            </button>
          </h3>
          {expanded && view?.preview ? (
            <Badge size="sm" variant="warning">
              {gt("Preview")}
            </Badge>
          ) : null}
        </div>
        {expanded ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt("Refresh team mods")}
            disabled={loading}
            onClick={() => setReload((count) => count + 1)}
          >
            <RefreshCwIcon className={loading ? "animate-spin" : undefined} />
          </Button>
        ) : null}
      </div>
      {expanded && error ? (
        <p className="text-destructive-foreground text-xs" role="alert">
          {error}
        </p>
      ) : null}
      {expanded && loading && !view ? (
        <p role="status" className="text-muted-foreground text-xs">
          {gt("Loading team mods…")}
        </p>
      ) : null}
      {expanded && !loading && view && !view.available ? (
        <p className="text-muted-foreground text-xs">
          {gt("Team mods are not available right now.")}
        </p>
      ) : null}
      {expanded && view?.available && view.items && view.items.length > 0 ? (
        <ul className="space-y-2">
          {view.items.map((entry) => (
            <TeamCard
              key={entry.key}
              entry={entry}
              disabled={disabled}
              busy={busyKey === entry.key}
              onInstall={(chosen) => void install(chosen)}
              onWithdraw={(chosen) => void withdraw(chosen)}
            />
          ))}
        </ul>
      ) : expanded && view?.available && view.items ? (
        <p className="text-muted-foreground text-xs">
          {gt("Nothing shared with the team yet. Share a mod you made to see it here.")}
        </p>
      ) : null}
    </section>
  );
}

export function TeamShare({
  appId = "t3",
  workspace,
  digest,
}: {
  appId?: string;
  workspace: string;
  digest: string;
}) {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const scope = `${appId}:${environmentId ?? ""}`;
  const [target, setTarget] = useState<{ scope: string; preview: boolean }>();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const env = environmentId ? { teamEnv: environmentId } : {};
  const ready = target?.scope === scope ? target : undefined;
  if (sent)
    return (
      <p role="status">
        {target?.preview ? gt("Saved to the team preview.") : gt("Shared with the team")}
      </p>
    );
  async function open() {
    if (ready) {
      setConfirm(true);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const { team } = await source({ action: "teamList", id: appId, ...env });
      if (team?.available) {
        setTarget({ scope, preview: team.preview });
        setConfirm(true);
      } else {
        setError(gt("The team service is not reachable right now."));
      }
    } catch (failure) {
      setError(teamErrorMessage(failure, gt("Could not load team mods."), gt));
    }
    setBusy(false);
  }
  async function share() {
    setBusy(true);
    setError("");
    try {
      const { team } = await source({
        action: "teamSubmit",
        id: appId,
        workspace,
        reviewedDigest: digest,
        ...env,
      });
      if (team?.available && team.submitted) {
        setSent(true);
        window.dispatchEvent(new Event("team-mod-shared"));
      } else {
        setError(gt("The team service is not reachable right now."));
      }
    } catch (failure) {
      setError(teamErrorMessage(failure, gt("Could not share this mod. Try again."), gt));
    }
    setBusy(false);
  }
  if (!confirm || !ready)
    return (
      <div className="space-y-2 text-sm">
        {error && <p role="alert">{error}</p>}
        <Button variant="outline" disabled={busy} onClick={() => void open()}>
          {gt("Share with team")}
        </Button>
      </div>
    );
  return (
    <div className="space-y-2 text-sm">
      <p>
        {ready.preview
          ? gt("Only the local team preview will receive this mod.")
          : gt(
              "Your Builder teammates will immediately see this patch and listing without public Store review.",
            )}
      </p>
      {error && <p role="alert">{error}</p>}
      <Button disabled={busy} onClick={() => void share()}>
        {gt("Confirm team sharing")}
      </Button>
      <Button variant="ghost" disabled={busy} onClick={() => setConfirm(false)}>
        {gt("Cancel")}
      </Button>
    </div>
  );
}
