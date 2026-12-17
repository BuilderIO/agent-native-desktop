import { expect, it } from "vite-plus/test";
import { m } from "~/i18n/messages";
import { launcherApprovalPaths, modCommandSummary } from "./approvalPaths";

const root = "/QA/launcher-packages/projects/app-id/workspace";
it("preserves each operation and the complete path inside the app", () => {
  expect(
    launcherApprovalPaths(`add ${root}/app.json\nupdate ${root}/public/index.html`, root),
  ).toBe("add app.json\nupdate public/index.html");
  const windows = "C:\\QA\\launcher-packages\\projects\\app-id\\workspace";
  expect(launcherApprovalPaths(`delete ${windows}\\a file.css`, windows)).toBe("delete a file.css");
});

it("leaves mixed edits, other projects, ambiguous paths and unfamiliar descriptions intact", () => {
  for (const target of [root + "-other", root + "/..", "/unrelated", root + "\\.."]) {
    expect(
      launcherApprovalPaths(`add ${root}/app.json\ndelete ${target}/app.json`, root),
    ).toBeUndefined();
  }
  expect(launcherApprovalPaths("add /project/file", "/project")).toBeUndefined();
  expect(launcherApprovalPaths(`run command ${root}/file`, root)).toBeUndefined();
});

it("summarizes only exact mod file inspections for the matching editor", () => {
  const workspace = "/qa/launcher-packages/editor-styles/filmcraft";
  const detail = '{"command": "ls -la; cat mod.css"}';
  expect(modCommandSummary(detail, workspace, m)).toBe("Inspect mod files for FilmCraft");
  expect(modCommandSummary("cat mod.css", workspace.replaceAll("/", "\\"), m)).toBe(
    "Inspect mod files for FilmCraft",
  );
  for (const unsafe of [
    "cat mod.css; rm mod.css",
    "cat ../mod.css",
    '{"command":"cat mod.css","cwd":"/tmp"}',
    '{"command":"rm mod.css","command":"cat mod.css"}',
  ])
    expect(modCommandSummary(unsafe, workspace, m)).toBeUndefined();
  for (const other of [root, workspace + "/other", "/tmp/editor-styles/filmcraft"])
    expect(modCommandSummary(detail, other, m)).toBeUndefined();
});
