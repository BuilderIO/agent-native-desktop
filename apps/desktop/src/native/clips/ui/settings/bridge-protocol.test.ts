// The settings bridge is the renderer's only view of the host's settings command. Source
// app.tsx:6224 surfaces the server's own sentence for a rejected sign-in or 2FA attempt, so the
// host's failure result carries an optional `message` that must reach the thrown error.
import { test } from "vite-plus/test";
import * as NodeAssert from "node:assert/strict";
import {
  invoke,
  settingsErrorMessage,
  SettingsRequestError,
  type SettingsBridge,
} from "./bridge-protocol.ts";

function bridge(result: unknown): SettingsBridge {
  return {
    request: async () => result,
    onEvent: () => () => {},
  } as unknown as SettingsBridge;
}

test("a failure result without a message keeps the renderer's own sentence", () => {
  const error = new SettingsRequestError("refused");
  NodeAssert.equal(error.code, "refused");
  NodeAssert.equal(error.message, "The request was refused. No further action was taken.");
});

test("a failure result with a message prefers the server's own sentence", () => {
  const error = new SettingsRequestError("refused", "Incorrect password. Try again.");
  NodeAssert.equal(error.code, "refused");
  NodeAssert.equal(error.message, "Incorrect password. Try again.");
});

test("invoke forwards the host's message for a rejected sign-in", async () => {
  await NodeAssert.rejects(
    invoke(bridge({ ok: false, code: "refused", message: "Incorrect password. Try again." }), {
      operation: "auth.password",
      email: "steve@example.test",
      password: "wrong",
    } as never),
    (e: unknown) =>
      e instanceof SettingsRequestError &&
      e.code === "refused" &&
      e.message === "Incorrect password. Try again.",
  );
});

test("invoke keeps the static sentence when the host sends no message", async () => {
  await NodeAssert.rejects(
    invoke(bridge({ ok: false, code: "refused" }), {
      operation: "auth.password",
      email: "steve@example.test",
      password: "wrong",
    } as never),
    (e: unknown) =>
      e instanceof SettingsRequestError &&
      e.code === "refused" &&
      e.message === "The request was refused. No further action was taken.",
  );
});

test("settingsErrorMessage returns the thrown sentence and the fallback otherwise", () => {
  NodeAssert.equal(
    settingsErrorMessage(
      new SettingsRequestError("refused", "Incorrect password. Try again."),
      "x",
    ),
    "Incorrect password. Try again.",
  );
  NodeAssert.equal(settingsErrorMessage(new Error("boom"), "fallback"), "fallback");
});
