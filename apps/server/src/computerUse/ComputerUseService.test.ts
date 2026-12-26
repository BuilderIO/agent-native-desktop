import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { it } from "@effect/vitest";
import { type ComputerUseState } from "@t3tools/contracts/computerUse";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import { expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ComputerUse from "./ComputerUseService.ts";

const threadId = ThreadId.make("thread-computer-use");

const output = (stdout: string, code = 0): ProcessRunner.ProcessRunOutput =>
  ({
    stdout,
    stderr: "",
    code,
    timedOut: false,
    stdoutTruncated: false,
    stderrTruncated: false,
    stdoutInvalidUtf8: false,
    stderrInvalidUtf8: false,
  }) as ProcessRunner.ProcessRunOutput;

const granted = JSON.stringify({
  ok: true,
  data: { accessibility: { state: "granted" }, screen_recording: { state: "granted" } },
});

const snapshot = JSON.stringify({
  ok: true,
  data: {
    tree: {
      children: [
        { ref_id: "@s1:e1", role: "button", name: "Send" },
        { ref_id: "@s1:e2", role: "textfield", name: "Password" },
      ],
    },
  },
});

/** Records every agent-desktop call; screenshots and resizing fail, which the live view tolerates. */
const fixture = (permissions = granted, screenshotStdout = "") =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-computer-use-" });
    const binary = path.join(directory, "agent-desktop");
    yield* fileSystem.writeFileString(binary, "");
    const calls: Array<ReadonlyArray<string>> = [];
    const runner = Layer.mock(ProcessRunner.ProcessRunner)({
      run: (input) =>
        Effect.sync(() => {
          if (input.command !== binary) return output("", 1);
          calls.push(input.args);
          switch (input.args[0]) {
            case "permissions":
              return output(permissions);
            case "version":
              return output(JSON.stringify({ ok: true, data: { version: "1.3.1" } }));
            case "snapshot":
              return output(snapshot);
            case "screenshot":
              return output(screenshotStdout, 1);
            default:
              return output(JSON.stringify({ ok: true, data: {} }));
          }
        }),
    });
    const config = Layer.effect(
      ServerConfig.ServerConfig,
      Effect.gen(function* () {
        const base = yield* ServerConfig.ServerConfig;
        return ServerConfig.make({ ...base, agentDesktopPath: binary });
      }),
    ).pipe(Layer.provide(ServerConfig.layerTest(directory, directory)));
    const service = yield* ComputerUse.make.pipe(
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provide(
        Layer.mergeAll(runner, config, ServerSettings.layerTest({ enableComputerUse: true })),
      ),
    );
    return { service, calls };
  }).pipe(Effect.provide(NodeServices.layer));

/** Waits on published state rather than polling; subscribe before the step that asks. */
const untilPending = (subscription: PubSub.Subscription<ComputerUseState>) =>
  Effect.gen(function* () {
    while (true) {
      const state = yield* PubSub.take(subscription);
      const pending = state.sessions.find((session) => session.threadId === threadId)?.pending;
      if (pending) return pending;
    }
  });

it.effect("reports ready with permissions and the pinned runtime version", () =>
  Effect.gen(function* () {
    const { service } = yield* fixture();
    const status = yield* service.status;
    expect(status).toMatchObject({
      enabled: true,
      availability: "ready",
      version: "1.3.1",
      permissions: { accessibility: "granted", screenRecording: "granted" },
    });
  }).pipe(Effect.scoped),
);

it.effect("holds the first step for the user and runs it once they allow", () =>
  Effect.gen(function* () {
    const { service, calls } = yield* fixture();
    const subscription = yield* service.subscribe;
    const running = yield* service
      .run(threadId, ["snapshot", "--app", "Notes", "-i"])
      .pipe(Effect.forkChild);
    const pending = yield* untilPending(subscription);
    expect(pending.kind).toBe("arm");
    expect(calls.some((args) => args[0] === "snapshot")).toBe(false);
    yield* service.respond({ threadId, requestId: pending.requestId, decision: "allow" });
    const result = yield* Fiber.join(running);
    expect(result.status).toBe("ok");
    expect(calls.some((args) => args[0] === "snapshot")).toBe(true);
  }).pipe(Effect.scoped),
);

it.effect("says why a per-app screenshot failed and points to the whole screen", () =>
  Effect.gen(function* () {
    const { service } = yield* fixture(
      granted,
      JSON.stringify({
        ok: false,
        error: {
          code: "TIMEOUT",
          message: "Global application window inventory did not stabilize before deadline",
        },
      }),
    );
    const subscription = yield* service.subscribe;
    const running = yield* service.screenshot(threadId, { app: "TextEdit" }).pipe(Effect.forkChild);
    const pending = yield* untilPending(subscription);
    yield* service.respond({ threadId, requestId: pending.requestId, decision: "allow" });
    const result = yield* Fiber.join(running);
    expect(result).toMatchObject({ status: "failed" });
    const output = "output" in result ? result.output : "";
    expect(output).toContain("TIMEOUT");
    expect(output).toContain("TextEdit");
    expect(output).toContain("without an app");
  }).pipe(Effect.scoped),
);

it.effect("tells the agent not to retry after the user denies", () =>
  Effect.gen(function* () {
    const { service, calls } = yield* fixture();
    const subscription = yield* service.subscribe;
    const running = yield* service
      .run(threadId, ["snapshot", "--app", "Notes"])
      .pipe(Effect.forkChild);
    const pending = yield* untilPending(subscription);
    yield* service.respond({ threadId, requestId: pending.requestId, decision: "deny" });
    const result = yield* Fiber.join(running);
    expect(result.status).toBe("denied");
    expect(calls.some((args) => args[0] === "snapshot")).toBe(false);
  }).pipe(Effect.scoped),
);

it.effect("asks before a click that sends, and never runs it unanswered", () =>
  Effect.gen(function* () {
    const { service, calls } = yield* fixture();
    yield* service.arm(threadId);
    yield* service.run(threadId, ["snapshot", "--app", "Mail", "-i"]);
    const subscription = yield* service.subscribe;
    const running = yield* service.run(threadId, ["click", "@s1:e1"]).pipe(Effect.forkChild);
    const pending = yield* untilPending(subscription);
    expect(pending).toMatchObject({ kind: "action", summary: 'Click "Send" in Mail' });
    expect(calls.some((args) => args[0] === "click")).toBe(false);
    yield* service.respond({ threadId, requestId: pending.requestId, decision: "deny" });
    const result = yield* Fiber.join(running);
    expect(result.status).toBe("denied");
    expect(calls.some((args) => args[0] === "click")).toBe(false);
  }).pipe(Effect.scoped),
);

it.effect("refuses to type into a password field without asking", () =>
  Effect.gen(function* () {
    const { service, calls } = yield* fixture();
    yield* service.arm(threadId);
    yield* service.run(threadId, ["snapshot", "--app", "Safari", "-i"]);
    const result = yield* service.run(threadId, ["type", "@s1:e2", "hunter2"]);
    expect(result.status).toBe("denied");
    expect(calls.some((args) => args[0] === "type")).toBe(false);
  }).pipe(Effect.scoped),
);

it.effect("Stop revokes the arming so the next step asks again", () =>
  Effect.gen(function* () {
    const { service } = yield* fixture();
    const subscription = yield* service.subscribe;
    yield* service.arm(threadId);
    const stopped = yield* service.stop(threadId);
    expect(stopped).toMatchObject({ armed: false, status: "stopped" });
    const running = yield* service
      .run(threadId, ["snapshot", "--app", "Notes"])
      .pipe(Effect.forkChild);
    expect((yield* untilPending(subscription)).kind).toBe("arm");
    yield* service.stop(threadId);
    yield* Fiber.await(running);
    expect(Option.isNone(yield* service.frame(threadId))).toBe(true);
  }).pipe(Effect.scoped),
);

it.effect("sends the user to Settings when a permission is missing", () =>
  Effect.gen(function* () {
    const { service, calls } = yield* fixture(
      JSON.stringify({
        ok: true,
        data: { accessibility: { state: "denied" }, screen_recording: { state: "granted" } },
      }),
    );
    const result = yield* service.run(threadId, ["snapshot", "--app", "Notes"]);
    expect(result).toMatchObject({ status: "needs_user" });
    expect(result.output).toContain("Accessibility");
    expect(calls.some((args) => args[0] === "snapshot")).toBe(false);
  }).pipe(Effect.scoped),
);
