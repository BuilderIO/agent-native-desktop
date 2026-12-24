// Temporary proof: starts a program with the environment the server gives its AI tools.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as Effect from "effect/Effect";
import { mergeProviderInstanceEnvironment } from "../src/server/instanceEnvironment.ts";

const [home, project, file, ...args] = process.argv.slice(2);
const base = { HOME: home!, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", TMPDIR: process.env.TMPDIR };
for (const name of Object.keys(process.env)) delete process.env[name];
Object.assign(process.env, base);
const env = await Effect.runPromise(mergeProviderInstanceEnvironment(undefined));
console.log("DEVELOPER_DIR given to the AI tool:", env.DEVELOPER_DIR ?? "none");
const child = NodeChildProcess.spawnSync(file!, args, {
  cwd: project!,
  env,
  timeout: 30_000,
  encoding: "utf8",
  input: "",
});
NodeFS.writeSync(1, `${child.stdout}${child.stderr}`.slice(-3000) + "\n");
