import { T3_APP_NAME } from "@agent-native/shell/appNames";
import type { ShellAppEntry } from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
import { isDeveloperToolApp } from "./developerToolsCatalog";
import { msg, useGT, useMessages } from "gt-react";
import {
  canLaunch,
  usesLocalWeb,
  canOpenSourceEdition,
  isNativeApp,
  localPackage,
  posthogApp,
  t3App,
} from "./library";
import { hasSource } from "./sourceClient";
import { publisherLink } from "./StoreArt";
import { BloodBrowserWarning } from "./BloodBrowserWarning";

type Listing = ArtcraftApp | ShellAppEntry;

// A launchable app or an editable checkout alone doesn't establish a working mod flow.
// Only count reviewed mods after a signed install, cold reopen and rollback.
function scope(app: Listing) {
  if ("appId" in app) return "workspace";
  if (publisherLink(app)) return "publisher";
  if (!canLaunch(app)) return "source";
  if (app.id === "plannotator") return "plan";
  if (app.id === "opencode") return "reviewed";
  if (isDeveloperToolApp(app.id)) return app.id;
  if (usesLocalWeb(app.id)) return "local";
  if (isNativeApp(app)) {
    if (app.id === "zen" || app.id === "brave") return "browser";
    if (app.id === "firefox") return "firefox";
    if (app.id === "jan") return "jan";
    if (app.id === "emdash") return "emdash";
    if (app.id === "yogurt") return "yogurt";
    if (app.id === "opensky") return "opensky";
    if (app.id === "invokeai") return "invokeai";
    if (app.id === "cap") return "cap";
    if (app.id === "zed") return "zed";
    if (app.id === "rscode") return "rscode";
    if (app.id === "ghostty") return "ghostty";
    if (app.id === "musescore") return "musescore";
    if (app.id === "hex") return "hex";
    if (app.id === "openwhispr") return "openwhispr";
    if (app.id === "anarlog") return "anarlog";
    if (app.id === "meetily") return "meetily";
    if (app.id === "helio") return "helio";
    if (app.id === "audacity") return "audacity";
    if (app.id === "kdenlive") return "kdenlive";
    if (app.id === "gimp") return "gimp";
    if (app.id === "inkscape") return "inkscape";
    if (app.id === "material-maker") return "material-maker";
    if (app.id === "frescobaldi") return "frescobaldi";
    if (app.id === "shotcut") return "shotcut";
    if (app.id === "handy") return "handy";
    if (app.id === "mixxx") return "mixxx";
    if (app.id === "libreoffice") return "libreoffice";
    if (app.id === "freecad") return "freecad";
    if (app.id === "thunderbird") return "thunderbird";
    if (app.id === "zettlr") return "zettlr";
    if (app.id === "mucommander") return "mucommander";
    if (app.id === "dbeaver") return "sql";
    if (app.id === "genoffice") return "genoffice";
    if (app.id === "appflowy") return "documents";
    return app.id === "mailspring" ? "mailspring" : "native";
  }
  if (app.id === t3App.id) return "reviewed";
  if (app.id === "hyperframes") return "studio";
  if (app.id === "opendaw") return "opendaw";
  if (app.id === "actual-budget") return "actual-budget";
  if (app.id === "affine") return "affine";
  if (app.id === "pireel") return "pireel";
  if (app.url && !localPackage(app)) {
    if (canOpenSourceEdition(app) && (app.id === "excalidraw" || app.id === "squoosh"))
      return "switch";
    return app.id === "worldmonitor" ? "website" : "hosted";
  }
  if (hasSource && isSourceEditableEditor(app.id))
    return app.id === "pdfcraft" || app.id === "super-productivity" ? "reviewed" : "editor";
  return "stock";
}

// Some apps only show your own data from a hosted service, so they need that account first.
export function RequiresAccount({ app }: { app: Listing }) {
  const gt = useGT();
  if ("appId" in app || app.id !== posthogApp.id) return null;
  return (
    <span className="text-xs text-muted-foreground" data-testid="requires-account">
      {gt`Requires PostHog account`}
    </span>
  );
}

export function StoreCapability({ app, importing }: { app: Listing; importing?: boolean }) {
  const gt = useGT();
  const resolve = useMessages();
  const kind = importing ? "github" : scope(app);
  const id = "id" in app ? app.id : undefined;
  if (id === "blood-browser") return <BloodBrowserWarning />;
  function explanation() {
    switch (kind) {
      case "github":
        return gt`GitHub imports run as local websites. Desktop integrations and background services require a native installer. Review the build before saving.`;
      case "publisher":
        return gt`Opens the publisher’s site. Installation and mods aren’t available here.`;
      case "source":
        return gt`View the project online. This app can’t run here.`;
      case "hosted":
      case "website":
        return gt`Opens the website. You can’t edit its source here.`;
      case "switch":
        return gt`Mods run in a local copy. Save your file before switching from the website, then reopen it.`;
      case "browser":
        return gt`Opens in a separate browser window. Mods change settings in its dedicated profile. They don’t rebuild the browser.`;
      case "firefox":
        return gt`Firefox opens in its own window with a separate profile. Your personal Firefox bookmarks, tabs and settings stay untouched.`;
      case "jan":
        return gt`Jan opens in its own window with a separate data folder. Your existing Jan chats, models and settings stay untouched.`;
      case "emdash":
        return gt`Emdash needs an Apple silicon Mac with macOS 13 or later. It opens in its own window with a separate profile while keeping your local Git repositories and installed coding agents available.`;
      case "yogurt":
        return gt`Yogurt requires an Apple silicon Mac with macOS 14.4 or later and 18 GB free for setup. The app and local models use about 7.5 GB. Yogurt keeps 10 GB free and stores your data separately from the models. Recording needs microphone and system audio access.`;
      case "opensky":
        return gt`Opensky needs an Apple silicon Mac with macOS 13 or later. It opens in its own window with a separate profile. Driving apps on screen requires Accessibility and Screen Recording access, plus Microphone access for voice commands.`;
      case "invokeai":
        return gt`InvokeAI needs an Apple silicon Mac with macOS 11 or later. It opens in its own window with a separate profile and installs its Python runtime and any models you choose inside that isolated folder.`;
      case "cap":
        return gt`Cap needs an Apple silicon Mac with macOS 12.3 or later. It opens in its own window with a separate data and recordings folder. Screen capture requires Screen Recording, Microphone and Camera access. Cap’s official desktop build requires a paid license for work or commercial use.`;
      case "zed":
        return gt`Zed opens in its own native window with an isolated Agent-Native profile. Your personal Zed install and settings are never touched. Check the Mods tab for optional profile tweaks.`;
      case "rscode":
        return gt`RSCode needs an Apple silicon Mac with macOS 13 or later. It opens in its own native window with isolated data, extension and shared storage folders, so any existing RSCode or VS Code setup stays separate. Extensions install from Open VSX, with no Microsoft services, telemetry or built-in AI. Check the Mods tab for Pull Request Map and Peel the Stack.`;
      case "ghostty":
        return gt`Your existing Ghostty settings stay the same.`;
      case "musescore":
        return gt`MuseScore Studio opens in its own native window with an isolated Apple silicon profile. Your personal scores and settings stay separate. Check the Mods tab for startup options.`;
      case "hex":
        return gt`Hex opens in a separate window with its own profile. The first time you open Hex, it automatically downloads about 733 MB of speech model files. Dictation requires Microphone and Accessibility access in macOS.`;
      case "openwhispr":
        return (
          gt`OpenWhispr needs an Apple silicon Mac with macOS 12 or later. Get downloads the app (376 MB). Setup requires Microphone access, even for file imports. For local transcription, download a speech model in OpenWhispr (about 556 MB for Ribbon 1).` +
          " " +
          gt`Quit OpenWhispr first, then open it from Agent-Native. Keep “Launch at login” off in OpenWhispr.` +
          " " +
          gt`If you installed OpenWhispr with an earlier Agent-Native version, opening it from Finder or at login can show a different library.` +
          " " +
          gt`OpenWhispr’s update button can’t install updates here. Update Agent-Native instead.` +
          " " +
          gt`Both copies of OpenWhispr share Keychain items. Erasing local data in either copy can make saved API keys and sign-in unavailable in both.`
        );
      case "anarlog":
        return gt`Choose Apple Speech and upload a recording. For summaries, select Apple Intelligence in Settings. Export Markdown to Anarlog’s Downloads folder to use the menu bar tools.`;
      case "meetily":
        return gt`Meetily Community needs an Apple silicon Mac. Get downloads the app (48.1 MB) and five model files from Hugging Face (3.41 GB). Uninstall keeps your meetings, recordings and models. You can import audio without microphone access. Allow Accessibility to attach text, edit the meeting title or use transcript tools.`;
      case "helio":
        return gt`Helio opens in its own native window with an isolated Apple silicon profile. Your personal projects stay separate. Check the Mods tab to add a customizable scale or ready-made arpeggio patterns.`;
      case "audacity":
        return gt`Audacity opens in its own native window inside a macOS sandbox with external plug-ins and network access off. Work in its isolated profile folder and check the Mods tab for startup and scaling options.`;
      case "kdenlive":
        return gt`Kdenlive opens in its own window with its own settings. macOS Open and Save windows still share their last folder and size with any other Kdenlive. Save first. The mods work on a copy of your last saved project. Choose File > Open to see the copy. If Kdenlive asks about unsaved changes, choose Cancel to keep them on screen.`;
      case "gimp":
        return gt`GIMP opens in its own window with its own settings. Your existing GIMP settings stay separate. macOS Open and Save windows still share their last folder and size with any other GIMP.`;
      case "inkscape":
        return gt`Inkscape opens in its own window with its own settings. Your existing Inkscape settings stay separate. macOS Open and Save windows still share their last folder and size with any other Inkscape.`;
      case "material-maker":
        return gt`Material Maker opens in its own window with its own settings. Your existing Material Maker settings stay separate. macOS Open and Save windows still share their last folder and size with any other Material Maker.`;
      case "frescobaldi":
        return gt`Frescobaldi opens in its own window with its own settings. Engraving a finished score into a PDF requires LilyPond installed on this Mac. macOS Open and Save windows still share their last folder and size with any other Frescobaldi.`;
      case "shotcut":
        return gt`Shotcut opens in its own window with its own settings. Save first. The mods work on a copy of your last saved project. Choose File > Open to see the copy. If Shotcut asks to save changes, choose Cancel to keep them on screen.`;
      case "handy":
        return gt`Handy needs an Apple silicon Mac, a speech model, Microphone and Accessibility. If you already have Handy, use that copy. Quit Handy before switching from Finder to Agent-Native. Handy’s setup turns on Launch at Login. To keep it off, switch it off during setup or later in Handy under Advanced > Launch on Startup.`;
      case "mixxx":
        return gt`Mixxx opens in its own native window with a dedicated offline library folder. Check the Mods tab for classic VU meters and interface scaling.`;
      case "libreoffice":
        return gt`LibreOffice opens in its own native window with an isolated user profile on an Apple silicon Mac. Your existing LibreOffice settings and templates stay separate.`;
      case "freecad":
        return gt`FreeCAD requires an Apple silicon Mac with macOS 15 or later. It opens in its own native window with isolated configuration and data folders so any existing FreeCAD setup stays separate.`;
      case "thunderbird":
        return gt`Thunderbird opens in its own native window with a separate profile folder. Your existing Thunderbird mail profiles and accounts are never opened or changed.`;
      case "zettlr":
        return gt`Zettlr opens in its own native window with an isolated data folder on an Apple silicon Mac. Your existing Zettlr settings, themes and workspaces stay separate.`;
      case "mucommander":
        return gt`muCommander opens in its own native window with isolated preferences and cache folders on an Apple silicon Mac. Any existing muCommander bookmarks and settings stay separate.`;
      case "native":
        return gt`This app opens separately. Check the Mods tab for add-on availability.`;
      case "chrome-devtools":
        return gt`Reuses Chromium DevTools in a fresh isolated session for the localhost URL you enter. Never opens a remote debugging port or touches personal browser profiles.`;
      case "storybook":
        return gt`Connects only to the running local Storybook URL you enter in an isolated session. Never scans ports or runs project scripts automatically.`;
      case "local":
        if (id === "immich")
          return resolve(
            msg(
              "This unofficial edition is for x64 Linux only and needs a running local Docker Engine with Docker Compose 2.23.1 or later. It downloads about 1.7 GB, uses about 7 GB of disk space plus your photos, and needs a computer with at least 6 GB of memory. The map background loads from Immich's tile server, so the map needs the internet. Other devices cannot connect, so it does not back up your phone. Create an Immich account when you first open it.",
            ),
          );
        if ("id" in app && app.id === "code-server")
          return gt`Opens only the project folder you choose, with a private profile and Open VSX extensions. No Microsoft account or Marketplace.`;
        if ("id" in app && app.id === "openclaw")
          return gt`OpenClaw runs in a private folder on this Mac. Scheduled tasks, chat app connections, and network discovery are unavailable in this version.`;
        if (id === "comfyui")
          return gt`Runs on Apple silicon Macs with macOS 14 or later, on the CPU. Your workflows and images stay in a private folder on this Mac, and no models are downloaded for you.`;
        if (id === "open-webui")
          return gt`Your chats stay in a private folder on this Mac. Open WebUI asks you to create a local account the first time you open it, and connects to nothing until you add a model.`;
        if ("id" in app && app.id === "memos")
          return gt`Your notes stay in a private folder on this Mac. Memos asks you to create a local account the first time you open it.`;
        return gt`Runs locally in a private folder on this Mac.`;
      case "genoffice":
        return gt`GenOffice is built on this Mac, then opens in its own window with its own data folder.`;
      case "documents":
        return gt`AppFlowy is built on this Mac, then opens separately with its own local workspace.`;
      case "mailspring":
        return gt`Mailspring opens separately. Check the Mods tab for the keyboard palette.`;
      case "sql":
        return gt`DBeaver opens separately. Check the Mods tab to ask an assistant about SQL.`;
      case "studio":
        return gt`Edit one local project. Rendering and export aren’t available here.`;
      case "opendaw":
        return gt`Your projects stay on this device. First-time setup may take a few minutes.`;
      case "affine":
        return gt`Docs stay on this device. AI, sync and sharing need AFFiNE’s servers and are unavailable.`;
      case "actual-budget":
        return gt`Budgets stay in this tab’s local storage. Bank connections and server sync are unavailable.`;
      case "pireel":
        return gt`Runs locally in its own tab with private project storage. Editing and MP4 export work offline. There is no hosted AI or transcription, uploads are limited to 100 MiB each, and some fonts and sound effects are unavailable.`;
      case "stock":
        return gt`Use the original app. Source editing isn’t available here.`;
      case "reviewed":
      case "editor":
        if ("id" in app && app.id === t3App.id)
          return gt`The embedded ${{ appName: T3_APP_NAME }} uses a separate local profile. Choose Window options → Install as Mac app for native T3 Connect sign-in and automatic discovery.`;
        if ("id" in app && app.id === "opencode")
          return gt`OpenCode runs a local server and web client with a separate profile.`;
        return gt`Mods run in a local copy of the web app, so some desktop features may be unavailable.`;
      case "workspace":
      case "plan":
        return null;
    }
  }
  const note = explanation();
  return note ? <p className="text-sm text-muted-foreground">{note}</p> : null;
}
