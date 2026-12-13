// @effect-diagnostics nodeBuiltinImport:off -- Catalog files require exclusive creation and bounded, no-follow reads.
import { t3Guest } from "@agent-native/shell/t3Guest";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export type SourceMod = {
  version: 1;
  app: "t3";
  base: string;
  name: string;
  instructions: string;
  patch: string;
};

const maxPatch = 2 * 1024 * 1024;
const maxBytes = 4 * 1024 * 1024;
const suffix = ".t3mod.json";
const filters = [{ name: "T3 source mod", extensions: ["json"] }];

const dialogs = {
  async save(defaultPath: string) {
    const { dialog } = await import("electron");
    const result = await dialog.showSaveDialog({
      title: "Export source mod",
      defaultPath,
      filters,
    });
    return result.canceled ? undefined : result.filePath;
  },
  async open() {
    const { dialog } = await import("electron");
    const result = await dialog.showOpenDialog({
      title: "Import source mod",
      properties: ["openFile", "noResolveAliases"],
      filters,
    });
    return result.canceled ? undefined : result.filePaths[0];
  },
};

// Match SourceEditions' regular web files. Consume each hunk, including its line counts.
export function validPatch(patch: string) {
  if (!patch.endsWith("\n") || /(?![\t\n])\p{Cc}/u.test(patch) || patch.includes("\uFFFD"))
    return false;
  const lines = patch.slice(0, -1).split("\n");
  let i = 0;
  while (i < lines.length) {
    const file =
      /^diff --git a\/(apps\/web\/src\/(?:[\w@+-][\w.@+-]*\/)*[\w@+-][\w.@+-]*\.(?:tsx?|css|json|md)) b\/\1$/.exec(
        lines[i++]!,
      )?.[1];
    if (
      !file ||
      file.split("/").includes("node_modules") ||
      file.endsWith("/package.json") ||
      file.startsWith("apps/web/src/branding.logic.")
    )
      return false;
    const added = lines[i] === "new file mode 100644";
    const deleted = lines[i] === "deleted file mode 100644";
    if (added || deleted) i++;
    if (/^index [0-9a-f]+\.\.[0-9a-f]+(?: 100644)?$/.test(lines[i] ?? "")) i++;
    if (
      lines[i++] !== (added ? "--- /dev/null" : `--- a/${file}`) ||
      lines[i++] !== (deleted ? "+++ /dev/null" : `+++ b/${file}`)
    )
      return false;
    do {
      const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@(?: .*)?$/.exec(lines[i++] ?? "");
      if (!hunk) return false;
      let before = Number(hunk[1] ?? 1);
      let after = Number(hunk[2] ?? 1);
      if ((added && before) || (deleted && after)) return false;
      let changed = false;
      while (before || after) {
        const prefix = lines[i++]?.[0];
        if (prefix !== " " && prefix !== "+" && prefix !== "-") return false;
        if (prefix !== " ") changed = true;
        if (prefix !== "+") before--;
        if (prefix !== "-") after--;
        if (before < 0 || after < 0) return false;
        if (lines[i] === "\\ No newline at end of file") i++;
      }
      if (!changed) return false;
    } while (lines[i]?.startsWith("@@ "));
  }
  return true;
}

export function validate(value: unknown): SourceMod {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 6)
    throw new Error("Invalid source mod");
  const { version, app, base, name, instructions, patch } = value as Partial<SourceMod>;
  if (
    version !== 1 ||
    app !== "t3" ||
    typeof base !== "string" ||
    !/^[0-9a-f]{40}$/.test(base) ||
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 100 ||
    /[\p{Cc}]/u.test(name) ||
    typeof instructions !== "string" ||
    !instructions.trim() ||
    instructions.length > 16_384 ||
    instructions.includes("\0") ||
    typeof patch !== "string" ||
    Buffer.byteLength(patch) > maxPatch ||
    !validPatch(patch)
  )
    throw new Error("Expected a T3 source mod with a Git commit and text edits under apps/web/src");
  const mod: SourceMod = { version, app, base, name, instructions, patch };
  if (Buffer.byteLength(JSON.stringify(mod)) > maxBytes)
    throw new Error("Source mod exceeds 4 MiB");
  return mod;
}

export async function directory(path: string) {
  if (!NodePath.isAbsolute(path) || path.includes("\0")) throw new Error("Invalid mod folder");
  // macOS exposes its system temporary directories through these aliases.
  const folder =
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Native filesystem aliases depend on the local OS.
    NodeOS.platform() === "darwin" ? path.replace(/^\/(tmp|var)(?=\/|$)/, "/private/$1") : path;
  let current = NodePath.parse(folder).root;
  for (const part of folder.slice(current.length).split(NodePath.sep)) {
    if (part === "..") throw new Error("Invalid mod folder");
    current = NodePath.join(current, part);
    if (!(await NodeFSP.lstat(current)).isDirectory())
      throw new Error("Expected a folder without links");
  }
  return current;
}

export async function readJson(file: string, limit = maxBytes): Promise<unknown> {
  const info = await NodeFSP.lstat(file);
  if (!info.isFile() || info.nlink !== 1 || info.size > limit) throw new Error("Invalid mod file");
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = NodeFSP.constants;
  await using handle = await NodeFSP.open(file, O_RDONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0));
  const opened = await handle.stat();
  if (
    !opened.isFile() ||
    opened.ino !== info.ino ||
    opened.dev !== info.dev ||
    opened.size !== info.size
  )
    throw new Error("Mod file changed");
  const data = Buffer.alloc(info.size + 1);
  const { bytesRead } = await handle.read(data);
  if (bytesRead !== info.size) throw new Error("Mod file changed");
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, bytesRead)),
    );
  } catch (cause) {
    throw new Error("Expected a UTF-8 JSON mod file.", { cause });
  }
}

function filename(mod: SourceMod) {
  const name = mod.name.trim().toLowerCase();
  const slug = name.replace(/[^a-z0-9]+/g, "-").slice(0, 48);
  return `mod-${slug}-${NodeCrypto.createHash("sha256").update(name).digest("hex").slice(0, 12)}${suffix}`;
}

async function writeNew(path: string, mod: SourceMod) {
  try {
    await NodeFSP.writeFile(path, JSON.stringify(mod), {
      flag: "wx",
      mode: 0o600,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error("A file with that name already exists. Choose a different name.", {
        cause: error,
      });
    throw error;
  }
}

export function createSourceModStore(picker: Partial<typeof dialogs> = {}) {
  const { open, save } = { ...dialogs, ...picker };
  return {
    list: () => starters.map((mod) => ({ ...mod })),
    async exportFile(input: SourceMod) {
      const mod = validate(input);
      const file = await save(filename(mod));
      if (!file) return false;
      await directory(NodePath.dirname(file));
      await writeNew(file, mod);
      return true;
    },
    async importFile() {
      const file = await open();
      if (!file) return;
      await directory(NodePath.dirname(file));
      return validate(await readJson(file));
    },
  };
}

const base = t3Guest.revision;
const starters: SourceMod[] = [
  {
    version: 1,
    app: "t3",
    base,
    name: "Compact rows",
    instructions:
      "Show each sidebar thread card on a single line with its title and time. Keep status, approvals and pins visible. Preserve folder rows and thread ordering.",
    patch: `diff --git a/apps/web/src/components/Sidebar.tsx b/apps/web/src/components/Sidebar.tsx
index 2ed4e08..f32e58d 100644
--- a/apps/web/src/components/Sidebar.tsx
+++ b/apps/web/src/components/Sidebar.tsx
@@ -186,7 +186,7 @@ import {
   resolveThreadRouteTarget,
 } from "../threadRoutes";
 import type { SidebarThreadSummary } from "../types";
-import { resolveSidebarRowLayout } from "./sidebar/sidebarRowLayout";
+import { SIDEBAR_ROW_ITEMS, resolveSidebarRowLayout } from "./sidebar/sidebarRowLayout";
 import { cn } from "~/lib/utils";
 import {
   buildDraftActionMenuItems,
@@ -404,6 +404,13 @@ const SETTLED_SHELF_EXPANDED_KEY = "t3code:sidebar:settled-expanded";
 const SNOOZED_SHELF_EXPANDED_KEY = "t3code:sidebar:snoozed-expanded";
 const WORKING_SHELF_EXPANDED_KEY = "t3code:sidebar:working-expanded";
\x20
+const COMPACT_LAYOUT = resolveSidebarRowLayout({
+  top: ["title", "spacer", "time"],
+  hidden: SIDEBAR_ROW_ITEMS.map(({ id }) => id).filter(
+    (id) => id !== "title" && id !== "spacer" && id !== "time",
+  ),
+});
+
 const inboxReturns = createInboxReturnTracker();
\x20
 type SidebarOptimisticDrop = {
@@ -3764,7 +3771,8 @@ export default function Sidebar({ routeReveal }: { routeReveal: SidebarRouteReve
                               : null
                           }
                           activeGroup={outline?.active}
-                          layout={rowLayout}
+                          layout={rowVariant === "card" ? COMPACT_LAYOUT : rowLayout}
+                          compactCard={rowVariant === "card"}
                           section={section}
                           navigationParent={
                             outline?.id ??
diff --git a/apps/web/src/components/sidebar/SidebarThreadRow.tsx b/apps/web/src/components/sidebar/SidebarThreadRow.tsx
index 0deb918..82b4ce3 100644
--- a/apps/web/src/components/sidebar/SidebarThreadRow.tsx
+++ b/apps/web/src/components/sidebar/SidebarThreadRow.tsx
@@ -689,6 +689,7 @@ type SidebarThreadRowProps = {
   /** Outline rows: the open thread is in this group. */
   activeGroup?: boolean | undefined;
   layout: SidebarRowLayout;
+  compactCard?: boolean;
   navigationParent?: string | undefined;
   /** Read by the list motion, which fades a row that moves into or out of Working. */
   section?: SidebarSection | undefined;
@@ -1753,12 +1754,14 @@ export const SidebarThreadRow = memo(function SidebarThreadRow(props: SidebarThr
   // A growing title is hinted at one line: a card that has not painted yet can be one line short.
   // Summed in px at the 16px default, then set in rem so the card grows with the interface font
   // size like its contents do.
-  const cardHeight = \`\${sidebarCardHeightRem({
-    middleFolds,
-    bottomFolds,
-    titleLine,
-    reservesWrappedTitle: titleWraps && !titleGrows,
-  })}rem\`;
+  const cardHeight = props.compactCard
+    ? "1.75rem"
+    : \`\${sidebarCardHeightRem({
+        middleFolds,
+        bottomFolds,
+        titleLine,
+        reservesWrappedTitle: titleWraps && !titleGrows,
+      })}rem\`;
   const shows = (id: SidebarRowItemId) => !props.layout.hidden.some((token) => token.id === id);
\x20
   if (variant !== "card") {
@@ -2113,7 +2116,8 @@ export const SidebarThreadRow = memo(function SidebarThreadRow(props: SidebarThr
             unstyled contents would overflow a fixed height onto the next card. */}
         <div
           className={cn(
-            "relative z-10 px-(--sidebar-row-content-inset) py-(--sidebar-content-inset)",
+            "relative z-10 px-(--sidebar-row-content-inset)",
+            props.compactCard ? "py-1" : "py-(--sidebar-content-inset)",
             titleGrows ? "min-h-(--sidebar-card-height)" : "h-(--sidebar-card-height)",
           )}
           style={{ "--sidebar-card-height": cardHeight } as CSSProperties}
`,
  },
  {
    version: 1,
    app: "t3",
    base,
    name: "Duplicate titles",
    instructions:
      "Add the project name beside matching thread titles from different projects when the card layout hides project names. Leave unique titles and thread data alone.",
    patch: `diff --git a/apps/web/src/components/Sidebar.tsx b/apps/web/src/components/Sidebar.tsx
index 2ed4e08..21801e6 100644
--- a/apps/web/src/components/Sidebar.tsx
+++ b/apps/web/src/components/Sidebar.tsx
@@ -1400,6 +1400,15 @@ export default function Sidebar({ routeReveal }: { routeReveal: SidebarRouteReve
       scopedProjectGroups.length > 0 || (group.pinned && !group.archived),
   });
\x20
+  const firstProjectByTitle = new Map<string, string>();
+  const sharedTitles = new Set<string>();
+  for (const thread of threadByKey.values()) {
+    const title = thread.title.trim();
+    const project = thread.environmentId + ":" + thread.projectId;
+    const firstProject = firstProjectByTitle.get(title);
+    if (firstProject === undefined) firstProjectByTitle.set(title, project);
+    else if (firstProject !== project) sharedTitles.add(title);
+  }
   const setThreadGroups = useSetThreadGroups();
   const { outlines, groupOutlines, groupOutlinesByGroup, toggleGroup, orderedThreadKeys } =
     useSidebarOutlines({
@@ -3821,6 +3830,7 @@ export default function Sidebar({ routeReveal }: { routeReveal: SidebarRouteReve
                           projectIconFallbacks={projectIconFallbacksByKey.get(
                             \`\${thread.environmentId}:\${thread.projectId}\`,
                           )}
+                          sharedTitle={sharedTitles.has(thread.title.trim())}
                           projectDisplayName={
                             projectDisplayNameByKey.get(
                               \`\${thread.environmentId}:\${thread.projectId}\`,
diff --git a/apps/web/src/components/sidebar/SidebarThreadRow.tsx b/apps/web/src/components/sidebar/SidebarThreadRow.tsx
index 0deb918..83ffc06 100644
--- a/apps/web/src/components/sidebar/SidebarThreadRow.tsx
+++ b/apps/web/src/components/sidebar/SidebarThreadRow.tsx
@@ -719,6 +719,7 @@ type SidebarThreadRowProps = {
   /** Projects whose icons the row tries, in order, when its own checkout has none. */
   projectIconFallbacks?: ReadonlyArray<EnvironmentProject> | undefined;
   projectDisplayName: string | null;
+  sharedTitle?: boolean;
   providerEntryByInstanceId: ReadonlyMap<string, SidebarProviderEntry>;
   timestampFormat: TimestampFormat;
   onThreadClick: (event: ReactMouseEvent, threadRef: ScopedThreadRef) => void;
@@ -1642,6 +1643,17 @@ export const SidebarThreadRow = memo(function SidebarThreadRow(props: SidebarThr
         return (
           <>
             {title}
+            {props.sharedTitle &&
+            props.projectDisplayName &&
+            props.layout.hidden.some((item) => item.id === "projectName") ? (
+              <span
+                className="max-w-[38%] shrink-0 truncate text-xs text-secondary-label"
+                data-duplicate-project=""
+                dir={textDirection(props.projectDisplayName)}
+              >
+                {props.projectDisplayName}
+              </span>
+            ) : null}
             {isRegeneratingTitle ? (
               <span role="status" className="sr-only">
                 <T>Regenerating title</T>
`,
  },
  {
    version: 1,
    app: "t3",
    base,
    name: "Stay put",
    instructions:
      "Keep threads in the main list while agents work or wait for approval. Leave pins, folders and status indicators alone.",
    patch: `diff --git a/apps/web/src/components/Sidebar.tsx b/apps/web/src/components/Sidebar.tsx
--- a/apps/web/src/components/Sidebar.tsx
+++ b/apps/web/src/components/Sidebar.tsx
@@ -497,9 +497,7 @@
     keepEmptyFolders: keepEmpty,
   } = input;
   const shelfRouteThreadKey = routeRowThreadKey === departingThreadKey ? null : routeRowThreadKey;
-  // Folders already separate the work, so boring mode has no Working shelf.
-  const workingShelfEnabled =
-    useClientSettings((s) => s.sidebarWorkingShelfEnabled) && folderGroups === null;
+  const workingShelfEnabled = false;
   const inboxReturnsVersion = useSyncExternalStore(
     inboxReturns.subscribe,
     inboxReturns.getSnapshot,
`,
  },
];
