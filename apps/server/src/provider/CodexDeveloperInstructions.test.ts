import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexAdditionalContext", () => {
  describe.each([
    { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
  ])("with runtime $model", (runtime) => {
    it.each([{ browser: true, device: true }])(
      "keeps every entry within Codex's per-entry cap with tools %j",
      (availability) => {
        const context = buildCodexAdditionalContext(
          { ...runtime, workspaceApps: "📬".repeat(2200) },
          availability,
        );
        const guide = Object.entries(context)
          .filter(([key]) => key.startsWith("t3_code_workspace_apps"))
          .map(([, entry]) => entry.value)
          .join("");
        NodeAssert.equal(guide, "📬".repeat(2200));
        const bindings = context.t3_code_workspace_app_bindings!.value;
        for (const name of ["agent_native_app_open", "agent_native_app_call"]) {
          const signature = bindings.split("\n").find((line) => line.includes(`${name}({`));
          NodeAssert.ok(signature?.includes("suggest?: {label: string, prompt: string}"));
          if (name === "agent_native_app_open")
            NodeAssert.ok(signature?.includes("navigate?: Record<string, unknown>"));
        }

        for (const [key, entry] of Object.entries(context)) {
          // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
          const bytes = Buffer.byteLength(entry.value, "utf8");
          const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
          NodeAssert.ok(
            bytes <= limit,
            `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
          );
        }
      },
    );
  });
});
