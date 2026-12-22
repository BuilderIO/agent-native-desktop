// oxlint-disable effecttsgo/node-builtin-import -- Reads the Store's Mailspring state and asks the OS who owns its port.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import {
  callMailspringReadTool,
  resolveMailspringAgentLink,
  type MailspringLinkRefusal,
  type MailspringProbe,
} from "@t3tools/shared/mailspringLocalAgents";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

export type MailspringMailState = "connected" | MailspringLinkRefusal;

export interface MailspringMailResult {
  readonly state: MailspringMailState;
  readonly isError: boolean;
  readonly text: string;
}

export class MailspringLocalMail extends Context.Service<
  MailspringLocalMail,
  {
    readonly read: (
      tool: string,
      args: Record<string, unknown>,
    ) => Effect.Effect<MailspringMailResult>;
  }
>()("t3/mailspring/MailspringLocalMail") {}

const probe: MailspringProbe = {
  join: (...parts) => NodePath.join(...parts),
  readText: (path) => NodeFSP.readFile(path, "utf8").catch(() => undefined),
  exists: (path) =>
    NodeFSP.stat(path).then(
      () => true,
      () => false,
    ),
  run: (file, args) =>
    execFile(file, [...args], { timeout: 10_000, maxBuffer: 1024 * 1024 }).then(
      (result) => result.stdout,
      // lsof exits non-zero when nothing listens, and then there is nothing to say.
      () => undefined,
    ),
};

/**
 * The server runs beside Desktop and shares its state directory, which is where the Store keeps
 * Mailspring. A server elsewhere has no such directory and answers "off".
 */
const make = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const base = NodePath.join(stateDir, "launcher-packages", "mailspring");
  const link = Effect.promise(() => resolveMailspringAgentLink(base, probe));

  const read = Effect.fn("MailspringLocalMail.read")(function* (
    tool: string,
    args: Record<string, unknown>,
  ) {
    const resolved = yield* link;
    if (!resolved.ok) {
      return {
        state: resolved.code,
        isError: true,
        text: resolved.message,
      } satisfies MailspringMailResult;
    }
    const result = yield* Effect.promise(() => callMailspringReadTool(resolved, tool, args));
    return {
      state: "connected",
      isError: result.isError,
      text: result.text,
    } satisfies MailspringMailResult;
  });

  return MailspringLocalMail.of({ read });
});

export const layer = Layer.effect(MailspringLocalMail, make);
