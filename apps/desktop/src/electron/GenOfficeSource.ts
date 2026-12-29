// The one Desktop change to GenOffice: this copy is built and updated here, so the maker's
// updater stays off.
// oxlint-disable-next-line t3code/no-em-dash-copy -- Upstream source lines, not product copy.
export const genOfficeSourcePatch = `diff --git a/apps/shell/src/main/updater.ts b/apps/shell/src/main/updater.ts
index 6fbd5fb..47c7cf5 100644
--- a/apps/shell/src/main/updater.ts
+++ b/apps/shell/src/main/updater.ts
@@ -712,7 +712,8 @@ export function initAutoUpdater(
   // resources/package-type file and installs through DebUpdater). Prompting
   // those users to update manually \u2014 "Automatic update failed…" on a plain
   // check \u2014 because the updater never started is genoffice#2325.
-  if (!app.isPackaged) return
+  // Agent-Native builds this copy from source and updates it itself.
+  if (!app.isPackaged || app.getName() === 'GenOffice Mod') return
   const isLinuxAppImage = process.platform === 'linux' && Boolean(process.env.APPIMAGE)
   const isLinuxDeb =
     process.platform === 'linux' && !isLinuxAppImage && linuxPackageType() === 'deb'
`;
