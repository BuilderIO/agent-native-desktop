import { describe, it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Effect from "effect/Effect";
import { permissionHelperEffect } from "./MacPermissions.ts";

describe("permission helper errors", () => {
  it.effect(
    "returns an actionable typed failure instead of treating helper failure as success",
    () =>
      Effect.gen(function* () {
        const result = yield* Effect.result(
          permissionHelperEffect("accessibility", async () => {
            throw new Error("private native failure");
          }),
        );
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure._tag).toBe("MacPermissionHelperError");
          expect(result.failure.message).toContain("Accessibility");
          expect(result.failure.message).not.toContain("private native failure");
        }
      }),
  );
});
