import { expect, it } from "vite-plus/test";
import { launcherApprovalPaths } from "./approvalPaths";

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
