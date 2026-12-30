import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import "../index.css";
import { render } from "../../test/render";
import { ThreadCommandSubtitle } from "./ThreadCommandSubtitle";

// QA-zero row t3-row-app-label (Steve 11/4): an app thread names its app and never says "No project".
// This is the same rule the sidebar row uses (resolveThreadMetaLabel); the CDP screenshot of a sidebar
// row needs a real thread, which needs a provider.
const base = {
  project: null,
  environmentLabel: null,
  branch: null,
  worktreePath: null,
  isCurrent: false,
} as const;

const appIcon = <span data-testid="app-icon">M</span>;

it("names the app and its icon instead of the project", async () => {
  await using screen = await render(
    <ThreadCommandSubtitle
      {...base}
      projectTitle="No project"
      originAppName="Mail"
      originAppIcon={appIcon}
    />,
  );
  expect(screen.container.textContent).toContain("Mail");
  expect(screen.container.textContent).not.toContain("No project");
  expect(screen.container.querySelector('[data-testid="app-icon"]')).not.toBeNull();
});

it("renders nothing for a plain scratch chat, so 'No project' never appears", async () => {
  await using screen = await render(<ThreadCommandSubtitle {...base} projectTitle="No project" />);
  expect(screen.container.textContent).not.toContain("No project");
});

it("keeps a real project's name", async () => {
  await using screen = await render(
    <ThreadCommandSubtitle {...base} projectTitle="agent-native" />,
  );
  expect(screen.container.textContent).toContain("agent-native");
});

it("shows a grouped project's icon when this checkout has none", async () => {
  const project = {
    environmentId: EnvironmentId.make("test"),
    workspaceRoot: "/checkout",
    title: "Documentation",
    faviconPath: null,
    projectIcon: null,
  };
  await using screen = await render(
    <ThreadCommandSubtitle
      {...base}
      project={project}
      projectTitle={project.title}
      projectIconFallbacks={[
        {
          ...project,
          workspaceRoot: "/sibling",
          projectIcon: { kind: "monogram", text: "XY", color: "blue" },
        },
      ]}
    />,
  );
  expect(screen.container.textContent).toContain("XY");
  expect(screen.container.textContent).toContain(project.title);
});
