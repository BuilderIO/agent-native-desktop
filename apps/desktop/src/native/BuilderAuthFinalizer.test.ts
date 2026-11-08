import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { disposeBuilderAuthResources } from "./BuilderAuthFinalizer.ts";
for (const mode of ["ok", "failed", "throw"] as const) {
  NodeTest.test(
    `ordered cleanup closes launcher after host ${mode} and preserves safe failure`,
    async () => {
      const events: string[] = [];
      const run = disposeBuilderAuthResources({
        host: {
          close() {
            events.push("host-close");
          },
          async builderAuthCleanup() {
            events.push("targets");
            if (mode === "throw") throw new Error("private-detail");
            return { failed: mode === "failed" ? ["owned-target"] : [] };
          },
        },
        launcher: {
          close() {
            events.push("launcher-close");
          },
        },
      });
      if (mode === "ok") await run;
      else await NodeAssert.rejects(run, { message: "QA_BACKGROUND_AUTH_CLEANUP_FAILED" });
      NodeAssert.deepEqual(events, ["host-close", "targets", "launcher-close"]);
    },
  );
}
