import type { ShellAppEntry } from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
import { useGT } from "gt-react";
import { Badge } from "../ui/badge";
import {
  canLaunch,
  canOpenSourceEdition,
  isGitDesktopApp,
  isNativeApp,
  localPackage,
  posthogApp,
  t3App,
} from "./library";
import { hasSource } from "./sourceClient";
import { publisherLink } from "./StoreArt";

type Listing = ArtcraftApp | ShellAppEntry;

// A launchable app or an editable checkout alone doesn't establish a working mod flow.
// Only count reviewed mods after a signed install, cold reopen and rollback.
function scope(app: Listing) {
  if ("appId" in app) return "workspace";
  if (publisherLink(app)) return "publisher";
  if (!canLaunch(app)) return "source";
  if (app.id === "plannotator") return "plan";
  if (app.id === "opencode") return "reviewed";
  if (isGitDesktopApp(app)) return "git";
  if (isNativeApp(app)) {
    if (app.id === "dbeaver") return "sql";
    if (app.id === "appflowy") return "documents";
    return app.id === "mailspring" ? "mailspring" : "native";
  }
  if (app.id === t3App.id) return "reviewed";
  if (app.id === "hyperframes") return "studio";
  if (app.url && !localPackage(app)) {
    if (canOpenSourceEdition(app) && (app.id === "excalidraw" || app.id === "squoosh"))
      return "switch";
    return app.id === "worldmonitor" ? "website" : "hosted";
  }
  if (hasSource && isSourceEditableEditor(app.id))
    return app.id === "pdfcraft" || app.id === "super-productivity" ? "reviewed" : "editor";
  return "stock";
}

export function ModPreviewNote() {
  const gt = useGT();
  return (
    <p className="text-sm text-muted-foreground">
      {gt(
        "One-click installs, adapting mods, prompt edits and sharing are in Preview where available.",
      )}
    </p>
  );
}

// Some apps only show your own data from a hosted service, so they need that account first.
export function RequiresAccount({ app }: { app: Listing }) {
  const gt = useGT();
  if ("appId" in app || app.id !== posthogApp.id) return null;
  return (
    <span className="text-xs text-muted-foreground" data-testid="requires-account">
      {gt("Requires PostHog account")}
    </span>
  );
}

export function StoreCapability({
  app,
  id,
  placement,
  importing,
}: {
  app: Listing;
  importing?: boolean;
  id?: string | undefined;
  placement: "feature" | "row" | "detail";
}) {
  const gt = useGT();
  const kind = importing ? "github" : scope(app);
  const reviewed = kind === "reviewed" || kind === "switch";
  function label() {
    switch (kind) {
      case "reviewed":
      case "switch":
        return gt("Reviewed mods");
      case "source":
        return gt("Source only");
      case "plan":
      case "git":
        return gt("Local review");
      case "website":
      case "publisher":
        return gt("Website only");
      case "editor":
        return gt("Mods in Preview");
      default:
        return gt("Preview");
    }
  }

  if (placement === "feature")
    return (
      <span id={id} className="mb-1.5 text-xs font-semibold">
        {label()}
      </span>
    );

  const badge = (
    <Badge id={id} size="sm" variant={reviewed ? "info" : "secondary"}>
      {label()}
    </Badge>
  );
  if (placement === "row") return badge;

  function explanation() {
    switch (kind) {
      case "github":
        return gt(
          "GitHub imports run as local websites. Desktop integrations and background services require a native installer. Review the build before saving.",
        );
      case "workspace":
        return gt(
          "Options change your view and use existing workspace services. Source editing isn’t available here.",
        );
      case "publisher":
        return gt("Opens the publisher’s site. Installation and mods aren’t available here.");
      case "source":
        return gt("View the project online. This app can’t run here.");
      case "hosted":
      case "website":
        return gt("Opens the website. You can’t edit its source here.");
      case "switch":
        return gt(
          "Mods run in a local copy. Save your file before switching from the website, then reopen it.",
        );
      case "native":
        return gt("Blender opens separately. Check the Mods tab for add-on availability.");
      case "git":
        return gt(
          "Opens in its own window. No GitHub account needed. Diffs go to your agent; nothing is posted to GitHub.",
        );
      case "documents":
        return gt(
          "AppFlowy is built on this Mac, then opens separately with its own local workspace. Check the Mods tab to ask an assistant about selected text.",
        );
      case "mailspring":
        return gt("Mailspring opens separately. Check the Mods tab for the keyboard palette.");
      case "sql":
        return gt("DBeaver opens separately. Check the Mods tab to ask an assistant about SQL.");
      case "studio":
        return gt("Edit one local project. Rendering and export aren’t available here.");
      case "stock":
        return gt("Use the original app. Source editing isn’t available here.");
      case "reviewed":
      case "editor":
        if ("id" in app && app.id === t3App.id)
          return gt(
            "The embedded preview uses a separate local profile. Choose Window options → Install as Mac app for native T3 Connect sign-in and automatic discovery.",
          );
        if ("id" in app && app.id === "opencode")
          return gt("OpenCode runs a local server and web client with a separate profile.");
        return gt("Mods run in a local web build. Desktop-only features may be unavailable.");
      case "plan":
        return null;
    }
  }
  return (
    <div className="space-y-1 text-sm text-muted-foreground">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {badge}
        {explanation()}
      </div>
      {(reviewed || kind === "editor" || kind === "studio") && <ModPreviewNote />}
    </div>
  );
}
