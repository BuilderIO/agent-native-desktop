import * as AgentNativeApps from "./agentNativeApps/tools.ts";
import * as AlwaysOn from "./alwaysOn/tools.ts";
import * as Attachment from "./attachment/tools.ts";
import * as ComputerUse from "./computerUse/tools.ts";
import * as CustomApps from "./customApps/tools.ts";
import * as Device from "./device/tools.ts";
import * as Environment from "./environment/tools.ts";
import * as Feedback from "./feedback/tools.ts";
import * as HomeWidgets from "./homeWidgets/tools.ts";
import * as Html from "./html/tools.ts";
import * as Issues from "./issues/tools.ts";
import * as Mailspring from "./mailspring/tools.ts";
import * as Message from "./message/tools.ts";
import * as Orchestrator from "./orchestrator/tools.ts";
import * as Preview from "./preview/tools.ts";
import * as PreviewControls from "./previewControls/tools.ts";
import * as Project from "./project/tools.ts";
import * as PullRequests from "./pullRequests/tools.ts";
import * as Theme from "./theme/tools.ts";
import * as Thread from "./thread/tools.ts";
import * as ToolSearch from "./toolSearch/tools.ts";
import * as Workflow from "./workflow/tools.ts";
import * as Worktree from "./worktree/tools.ts";
import { ownToolQuestion } from "@t3tools/shared/appActionApproval";
import type * as Toolkit from "effect/ai/Toolkit";
import { expect, it } from "vite-plus/test";

const served = [
  AgentNativeApps,
  AlwaysOn,
  Attachment,
  ComputerUse,
  CustomApps,
  Device,
  Environment,
  Feedback,
  HomeWidgets,
  Html,
  Issues,
  Mailspring,
  Message,
  Orchestrator,
  Preview,
  PreviewControls,
  Project,
  PullRequests,
  Theme,
  Thread,
  ToolSearch,
  Workflow,
  Worktree,
]
  .flatMap((module) => Object.values(module) as unknown[])
  .filter((value): value is Toolkit.Any => typeof value === "function" && "tools" in value)
  .flatMap((toolkit) => Object.keys(toolkit.tools));

// "*" tells the person nothing, and an argument we do not know must never read as something friendly.
it("names each of our tools, and falls back to its plain name for an unknown argument", () => {
  expect(served).toContain("app_remove_mod");
  for (const tool of served) {
    expect(ownToolQuestion(tool)).toMatch(/^[\w ]+$/);
    const question = ownToolQuestion(tool, { app: "mail", unknown: { text: "private" } });
    expect(question.split("\n")[0]).toBe(
      tool === "agent_native_app_call" ? `mail · ${tool}` : tool,
    );
  }
});
