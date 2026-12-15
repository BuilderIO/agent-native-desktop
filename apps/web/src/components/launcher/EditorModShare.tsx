import { mergeModPrivacy, scanModText, scanPatchPrivacy } from "@t3tools/shared/modPrivacy";
import { useGT } from "gt-react";
import { FileDownIcon, ShareIcon, UsersIcon } from "lucide-react";
import { useState } from "react";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import {
  EMPTY_DRAFT,
  ModTransferDescribe,
  PrivacyFindings,
  toDescription,
  type Draft,
} from "../customApps/ModTransfer";
import { formatLauncherError } from "./launcherError";
import { ModListingDraft } from "./ModListingDraft";
import { source } from "./sourceClient";
import { EMPTY_LISTING, type ModListing } from "./submitListing";
import { ModCode } from "./T3ModCard";
import { teamErrorMessage, toTeamListing } from "./TeamMods";

type Share = { patch: string; base: string };

/** First line is the draft title. The mod guide and the proposal folder carry the format. */
export const modPublish = {
  prompt: (appName: string) =>
    `Publish my change · ${appName}\n\nI want to publish my last kept change to the Mod Store. Read .agent-native-mod-guide.md, then prepare the listing in .agent-native-proposal/ as it describes. Publish only the change I kept, not any unsaved edits. If anything is unclear, such as what to call it, what it does or which part of my change belongs in it, ask me before you generate. Do not commit, publish or deploy.`,
};

/**
 * Saves or shares the last kept change of a managed editor as a mod. The patch comes from the
 * desktop app and is never the live draft. Nothing leaves this computer until the person
 * explicitly saves a file or shares it with their Builder team.
 */
export function EditorModShare({
  appId,
  appName,
  disabled,
  onTeamShared,
  onShare,
}: {
  appId: string;
  appName: string;
  disabled: boolean;
  onTeamShared?: () => void;
  onShare?: () => void;
}) {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const [share, setShare] = useState<Share | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [name, setName] = useState("");
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [consented, setConsented] = useState(false);
  const [teamMode, setTeamMode] = useState(false);
  const [teamListing, setTeamListing] = useState<ModListing>(EMPTY_LISTING);
  const details = toDescription(draft);
  const patchPrivacy = share ? scanPatchPrivacy(share.patch) : null;
  const privacy = patchPrivacy
    ? mergeModPrivacy(
        patchPrivacy,
        scanModText(name, "name"),
        scanModText(
          [draft.intent, draft.context, draft.goal, draft.examples, draft.preservedBehaviors]
            .concat(draft.surfaces, draft.changes, draft.acceptanceChecks)
            .join("\n"),
          "details",
        ),
      )
    : null;
  const canSave =
    !busy && !!share && !!name.trim() && !!details && !!privacy && !privacy.blocking.length;

  async function open() {
    setBusy(true);
    setFailed(false);
    setMessage("");
    setTeamMode(false);
    try {
      const reply = await source({ action: "editorShare", id: appId });
      if (reply.share) setShare(reply.share);
      else setMessage(gt("The last change you kept cannot be shared on its own."));
    } catch {
      setFailed(true);
      setMessage(gt("Could not read the saved mod. Try again."));
    }
    setBusy(false);
  }

  function buildPackage(current: Share) {
    if (!details) return undefined;
    return {
      ...details,
      name: name.trim(),
      instructions: details.intent,
      patch: current.patch,
      version: 1 as const,
      base: current.base,
      app: appId,
      sharedAt: new Date().toISOString(),
    };
  }

  async function save() {
    if (!share || !canSave || !consented || !details) return;
    const pkg = buildPackage(share);
    if (!pkg) return;
    setBusy(true);
    setFailed(false);
    setMessage("");
    try {
      const result = await source({
        action: "editorExport",
        id: appId,
        mod: pkg,
      });
      if (result.saved === true) {
        setShare(null);
        setName("");
        setDraft(EMPTY_DRAFT);
        setConsented(false);
        setTeamMode(false);
        setMessage(gt("Mod file saved. Send it to someone you trust."));
      }
    } catch (error) {
      setFailed(true);
      setMessage(formatLauncherError(error, gt("Could not save the mod file. Try again.")));
    }
    setBusy(false);
  }

  function openTeamShare() {
    if (!share || !canSave) return;
    setFailed(false);
    setMessage("");
    setTeamListing({
      ...EMPTY_LISTING,
      title: name.trim(),
      summary: draft.intent.trim().slice(0, 200),
    });
    setConsented(false);
    setTeamMode(true);
  }

  async function shareWithTeam() {
    if (!share || !canSave || !consented || !details) return;
    const pkg = buildPackage(share);
    if (!pkg) return;
    const listing = toTeamListing(teamListing);
    if (!listing.title || !listing.summary) {
      setFailed(true);
      setMessage(gt("Add a title and a short description before sharing with the team."));
      return;
    }
    setBusy(true);
    setFailed(false);
    setMessage("");
    try {
      const result = await source({
        action: "teamSubmit",
        id: appId,
        ...(environmentId ? { teamEnv: environmentId } : {}),
        mod: pkg,
        listing,
      });
      const submitted = result.team?.available ? result.team.submitted : undefined;
      if (!submitted) {
        setFailed(true);
        setMessage(gt("Could not share this mod. Try again."));
        setBusy(false);
        return;
      }
      setShare(null);
      setName("");
      setDraft(EMPTY_DRAFT);
      setConsented(false);
      setTeamMode(false);
      setTeamListing(EMPTY_LISTING);
      onTeamShared?.();
      setMessage(
        submitted.revision > 1
          ? gt("Shared version {revision} with the team", { revision: submitted.revision })
          : gt("Shared with the team"),
      );
    } catch (error) {
      setFailed(true);
      setMessage(teamErrorMessage(error, gt("Could not share this mod. Try again."), gt));
    }
    setBusy(false);
  }

  if (!share) {
    return (
      <div className="space-y-2">
        <div className="flex flex-wrap gap-2">
          <Button size="compact" variant="outline" disabled={disabled || busy} onClick={open}>
            <ShareIcon />
            {gt("Share mod")}
          </Button>
          {onShare ? (
            <Button size="compact" variant="outline" disabled={disabled || busy} onClick={onShare}>
              {gt("Publish")}
            </Button>
          ) : null}
        </div>
        {message ? (
          <p
            role={failed ? "alert" : "status"}
            className={failed ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
          >
            {message}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-xl border bg-muted/30 p-3">
      <p className="font-medium">{gt("Share your {name} mod", { name: appName })}</p>
      <label className="block space-y-1.5">
        <span className="text-xs font-medium">{gt("Name")}</span>
        <Input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={gt("Bigger toolbar")}
          maxLength={100}
        />
      </label>
      <ModTransferDescribe
        draft={draft}
        onChange={(next) => {
          setDraft(next);
          setConsented(false);
        }}
        disabled={busy}
      />
      <p className="text-xs leading-relaxed text-muted-foreground">
        {gt(
          "Only the last change you kept is saved. Unsaved edits and your other data stay on this computer.",
        )}
      </p>
      <ModCode patch={share.patch} />
      {privacy ? <PrivacyFindings privacy={privacy} /> : null}
      <label className="flex cursor-pointer items-start gap-2.5 text-sm has-data-disabled:cursor-default">
        <Checkbox
          checked={consented}
          disabled={!privacy || privacy.blocking.length > 0 || !details}
          onCheckedChange={(checked) => setConsented(checked === true)}
        />
        <span className="min-w-0">
          {gt(
            "I reviewed the changes and details above. Anyone who gets this file can read them. They leave this computer only when I send them.",
          )}
        </span>
      </label>
      {message ? (
        <p role="alert" className="text-xs text-destructive">
          {message}
        </p>
      ) : null}
      {teamMode ? (
        <div className="space-y-2">
          <p className="text-xs leading-relaxed text-muted-foreground">
            {gt(
              "Team mods go straight to your Builder teammates. They are not reviewed for the public Mod Store.",
            )}
          </p>
          <ModListingDraft
            patch={share.patch}
            value={teamListing}
            onChange={(next) => {
              setTeamListing(next);
              setConsented(false);
            }}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              size="compact"
              className="flex-1"
              disabled={
                !canSave || !consented || !teamListing.title.trim() || !teamListing.summary.trim()
              }
              onClick={() => void shareWithTeam()}
            >
              <UsersIcon />
              {gt("Share with team")}
            </Button>
            <Button
              size="compact"
              variant="outline"
              disabled={busy}
              onClick={() => setTeamMode(false)}
            >
              {gt("Back")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            size="compact"
            className="flex-1"
            disabled={!canSave || !consented}
            onClick={save}
          >
            <FileDownIcon />
            {gt("Save mod file")}
          </Button>
          <Button size="compact" variant="outline" disabled={!canSave} onClick={openTeamShare}>
            <UsersIcon />
            {gt("Share with team")}
          </Button>
          <Button
            size="compact"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setShare(null);
              setMessage("");
              setConsented(false);
              setTeamMode(false);
            }}
          >
            {gt("Cancel")}
          </Button>
        </div>
      )}
    </div>
  );
}
