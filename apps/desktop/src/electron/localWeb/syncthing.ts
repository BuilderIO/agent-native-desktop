// @effect-diagnostics nodeBuiltinImport:off -- Builds paths inside the app's private profile folder.
import * as NodePath from "node:path";
import type { LocalWebManifest } from "../LocalWebManifest.ts";
import { ignoreScript } from "./syncthingIgnores.ts";

const version = "2.2.0";
const base = `https://github.com/syncthing/syncthing/releases/download/v${version}`;

// Written once, before the first start, so nothing is announced, relayed, mapped or reported
// until the person opts in from Syncthing's own settings. The only listeners are loopback, and the socket the launch passes in is owner-only.
export const privateConfig = `<configuration version="52">
    <options>
        <listenAddress>tcp://127.0.0.1:0</listenAddress>
        <globalAnnounceEnabled>false</globalAnnounceEnabled>
        <localAnnounceEnabled>false</localAnnounceEnabled>
        <relaysEnabled>false</relaysEnabled>
        <natEnabled>false</natEnabled>
        <urAccepted>-1</urAccepted>
        <crashReportingEnabled>false</crashReportingEnabled>
        <autoUpgradeIntervalH>0</autoUpgradeIntervalH>
        <startBrowser>false</startBrowser>
    </options>
    <gui enabled="true" tls="false">
        <address>127.0.0.1:0</address>
        <unixSocketPermissions>0600</unixSocketPermissions>
    </gui>
</configuration>
`;

// One explicit button. It reads folder and device state from the app's own origin, writes a short
// summary of counts and states with no names, paths, device IDs or error text, and copies it so the person can paste it to an assistant.
export const helpScript = `(() => {
  const states = new Set(["idle", "scanning", "scan-waiting", "sync-preparing", "sync-waiting",
    "syncing", "cleaning", "clean-waiting", "error", "stopped"]);
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : "unknown";
  const read = async path => {
    const response = await fetch(path, { credentials: "same-origin" });
    if (!response.ok) throw new Error();
    return response.json();
  };
  const report = async () => {
    const [folders, connections, errors] = await Promise.all([
      read("/rest/config/folders"),
      read("/rest/system/connections"),
      read("/rest/system/error"),
    ]);
    const lines = ["Syncthing sync report"];
    if (!folders.length) lines.push("No folders configured");
    for (const [index, folder] of folders.entries()) {
      const status = await read("/rest/db/status?folder=" + encodeURIComponent(folder.id)).catch(() => ({}));
      const state = states.has(status.state) ? status.state : "unknown";
      lines.push("Folder " + (index + 1) + ": " + state + " | Files to sync: " +
        count(status.needFiles) + " | Errors: " + count(status.errors));
    }
    const remote = Object.values(connections.connections || {});
    lines.push("Devices connected: " + remote.filter(device => device.connected === true).length + " of " + remote.length);
    lines.push("Recent system errors: " + (Array.isArray(errors.errors) ? errors.errors.length : 0));
    return lines.join("\\n");
  };

  const mount = () => {
    const support = document.querySelector('nav .dropdown-menu a[href*="forum.syncthing.net"]');
    if (!support || document.getElementById("sync-report-action")) return;
    const $ = window.jQuery;
    const action = $('<a id="sync-report-action" class="navbar-link" href="#"><span class="fa fa-fw fa-copy"></span>&nbsp;Copy a sync report</a>');
    $(support).closest("li").after($("<li>").append(action));
    action.on("click", async event => {
      event.preventDefault();
      const modal = $(
        '<div class="modal fade" tabindex="-1" role="dialog" aria-labelledby="sync-report-title">' +
          '<div class="modal-dialog"><div class="modal-content">' +
            '<div class="modal-header"><h4 class="modal-title" id="sync-report-title">Copy a sync report</h4></div>' +
            '<div class="modal-body">' +
              '<p>Folder names, paths and device IDs are excluded.</p>' +
              '<textarea class="form-control hidden" readonly aria-label="Sync report" rows="6"></textarea>' +
              '<div role="status">Reading sync status…</div>' +
            '</div>' +
            '<div class="modal-footer">' +
              '<button class="btn btn-default" data-dismiss="modal">Close</button>' +
              '<button class="btn btn-primary" disabled>Copy</button>' +
            '</div>' +
          '</div></div>' +
        '</div>'
      );
      const preview = modal.find("textarea")[0];
      const status = modal.find('[role="status"]');
      const copy = modal.find(".btn-primary");
      modal.one("hidden.bs.modal", () => {
        modal.remove();
        $(support).closest(".dropdown").find(".dropdown-toggle").trigger("focus");
      });
      modal.appendTo(document.body).modal("show");
      try {
        preview.value = await report();
      } catch {
        status.text("Could not read sync status. Close this window and try again.");
        return;
      }
      if (!preview.isConnected) return;
      preview.classList.remove("hidden");
      status.text("");
      copy.prop("disabled", false).on("click", async () => {
        try {
          await navigator.clipboard.writeText(preview.value);
        } catch {
          preview.select();
          if (!document.execCommand?.("copy")) {
            status.text("Press Command+C to copy the selected report.");
            return;
          }
        }
        copy.text("Copied");
      });
    });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();
})();
`;

// Official syncthing/syncthing release archives, pinned by archive and by binary. Archive
// digests come from the GitHub release API. Binary digests are the extracted `syncthing` file.
export const syncthing: LocalWebManifest = {
  id: "syncthing",
  name: "Syncthing",
  version,
  repo: "https://github.com/syncthing/syncthing",
  license: "MPL-2.0",
  release: {
    arm64: {
      url: `${base}/syncthing-macos-arm64-v${version}.zip`,
      bytes: 13_683_397,
      sha256: "03b1a6e64ee32d953d3f4739e6e5134eb8ad6595045a55c1961427e47f3b73c4",
      extract: [`syncthing-macos-arm64-v${version}/syncthing`],
      entry: `syncthing-macos-arm64-v${version}/syncthing`,
      entrySha256: "ff0f569eeb6e82a2db779d43db168b55ba3fe9af56e40147426b7519ce0f6f73",
    },
    x64: {
      url: `${base}/syncthing-macos-amd64-v${version}.zip`,
      bytes: 15_246_291,
      sha256: "dbeed9ad6030fa4c1fbc8dd4871dd212711846346193e3ba8ff639575f60962f",
      extract: [`syncthing-macos-amd64-v${version}/syncthing`],
      entry: `syncthing-macos-amd64-v${version}/syncthing`,
      entrySha256: "564ca27444bbefe3bf42493179866f322845807c519f022ee2b62343d57b34b6",
    },
  },
  run: {
    // The GUI listens on the private socket and the gateway adds the API key, so the page never
    // holds it. Syncthing keeps its keys, database and config in one folder inside the profile.
    args: ({ socket, profile }) => [
      "--home",
      NodePath.join(profile, "syncthing"),
      "--gui-address",
      `unix://${socket}`,
      "--no-browser",
      "--no-upgrade",
      "--no-restart",
      "--no-port-probing",
    ],
    env: ({ secret }) => ({ STGUIAPIKEY: secret, STNOUPGRADE: "1" }),
    upstreamHeaders: ({ secret }) => ({ "x-api-key": secret }),
    folders: ["syncthing"],
    files: () => ({ "syncthing/config.xml": privateConfig }),
    ready: "/rest/noauth/health",
  },
  promptHint:
    "Syncthing's page is a Bootstrap 3 and AngularJS app. The top bar is nav.navbar, folders and devices are panels in the main columns, and this device is a panel in the side column. Class names change between releases, so prefer tags, roles, aria labels and attributes. Change how the page looks with mod.css only. A script is refused, so do not write mod.js.",
  stylesOnly: true,
  mods: [
    {
      id: "sync-help",
      name: "Copy a sync report",
      description:
        "Open Help to check exactly what you’ll copy. Folder names, paths and device IDs stay private.",
      script: helpScript,
    },
    {
      id: "test-ignores",
      name: "Test ignores",
      description:
        "Paste relative paths in Ignore Patterns to see the first matching rule before saving.",
      script: ignoreScript,
    },
  ],
};
