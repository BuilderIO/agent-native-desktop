// oxlint-disable effecttsgo/node-builtin-import -- The launcher keeps private source out of the renderer.
import * as NodeCrypto from "node:crypto";
import { portableFlags } from "@agent-native/shell/runtimeMods";
import * as Schema from "effect/Schema";
import {
  appDigest,
  personalHead,
  personalLibrary,
  portableMods,
  type PersonalReply,
  type PersonalRequest,
} from "@t3tools/shared/personalApps";
import { scanModText } from "@t3tools/shared/modPrivacy";
import { teamRequestHeaders, type TeamTransport } from "./TeamModClient.ts";
import type { CommunityModOrigin } from "./CommunitySafety.ts";
import type { PersonalEdition as PersonalSource } from "./Checkpoints.ts";

type WireEdition = {
  readonly base: string;
  readonly patch: string;
  readonly mods: readonly string[];
};
interface PersonalOriginsStore {
  forgetPersonal(owner: string, app: string, revision: string): Promise<void>;
  rememberPersonal(
    owner: string,
    app: string,
    revision: string,
    origins: readonly CommunityModOrigin[],
  ): Promise<void>;
  personalOrigins(
    owner: string,
    app: string,
    revision: string,
  ): Promise<readonly CommunityModOrigin[] | undefined>;
}
const saved = Schema.Struct({ owner: appDigest, item: personalHead });
const download = Schema.Struct({
  ...saved.fields,
  edition: Schema.Struct({
    base: Schema.String.check(Schema.isMaxLength(105)),
    patch: Schema.String.check(Schema.isMaxLength(2097152)),
    mods: portableMods,
  }),
});
const removed = Schema.Struct({ owner: appDigest, removed: Schema.Literal(true) });
const digest = (id: string, edition: WireEdition) =>
  NodeCrypto.hash("sha256", JSON.stringify([id, edition.base, edition.patch, edition.mods]));

export async function personalApps(
  request: PersonalRequest,
  transport: TeamTransport | undefined,
  read: (app: string) => Promise<PersonalSource>,
  restore: (app: string, source: PersonalSource, before: string) => Promise<boolean>,
  origins?: PersonalOriginsStore,
): Promise<PersonalReply> {
  const { operation, owner, app, expected, mods = [] } = request;
  if (!transport) return { status: "offline" };
  async function send(path: string, body?: unknown) {
    const method = body ? "POST" : "GET";
    return transport!({
      method,
      path,
      headers: { ...teamRequestHeaders("POST") },
      ...(body ? { body } : {}),
    }).catch(() => ({ status: 0, json: undefined }));
  }
  const failure = (code: number): PersonalReply => ({
    status:
      code === 401
        ? "signed-out"
        : code === 409 || code === 404
          ? "changed"
          : code === 422 || code === 413
            ? "private"
            : code === 0
              ? "offline"
              : "failed",
  });
  if (operation === "list") {
    const result = await send("/list");
    if (result.status !== 200 || !Schema.is(personalLibrary)(result.json))
      return failure(result.status);
    return { status: "library", library: result.json };
  }
  if (!app || !owner) return { status: "failed" };
  if (operation === "remove") {
    if (!expected) return { status: "changed" };
    const result = await send("/remove", { owner, app, expected });
    if (result.status !== 200 || !Schema.is(removed)(result.json) || result.json.owner !== owner)
      return failure(result.status);
    await origins?.forgetPersonal(owner, app, expected);
    return { status: "removed" };
  }
  const readLocal = await read(app);
  // Strip local-only metadata (such as community mod origins) before hashing or uploading.
  const local: WireEdition = { base: readLocal.base, patch: readLocal.patch, mods };
  const current = digest(app, local);
  if (operation === "inspect")
    return { status: "local", digest: current, customized: !!local.patch || mods.length > 0 };
  if (current !== request.local) return { status: "changed" };
  if (operation === "save") {
    const body = { owner, app, expected: expected ?? null, edition: local };
    // Include removed lines and context. Those leave this computer too.
    // Bound the work of the line-based privacy scanner before it sees generated assets.
    if (
      Buffer.byteLength(local.patch) > 2097152 ||
      Buffer.byteLength(JSON.stringify(body)) > 4194304 - 2048 ||
      local.patch.split("\n").some((line) => line.length > 8192)
    )
      return { status: "private" };
    const report = scanModText(local.patch);
    if (
      report.blocking.length ||
      report.warnings.some((finding) => finding.kind === "personal-path") ||
      /\b(?:cookie|authorization|refresh[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["'\x60][^"'\x60\n]{8,}["'\x60]|data:[^;\s]+;base64,/i.test(
        local.patch,
      )
    )
      return { status: "private" };
    const { status, json } = await send("/save", body);
    if (
      status < 200 ||
      status >= 300 ||
      !Schema.is(saved)(json) ||
      json.owner !== owner ||
      json.item.app !== app ||
      json.item.digest !== current
    )
      return failure(status);
    await origins?.rememberPersonal(owner, app, json.item.revision, readLocal.origins ?? []);
    return { status: "saved", item: json.item };
  }
  if (!expected) return { status: "changed" };
  const { status, json } = await send("/get/" + app + "?owner=" + owner + "&revision=" + expected);
  if (status !== 200 || !Schema.is(download)(json)) return failure(status);
  const { item, edition } = json;
  if (
    json.owner !== owner ||
    item.app !== app ||
    item.revision !== expected ||
    item.digest !== digest(app, edition)
  )
    return { status: "changed" };
  const allowed: readonly string[] = portableFlags(app);
  if (
    edition.base !== local.base ||
    (edition.base === "runtime" && edition.patch) ||
    edition.mods.some(
      (flag, index) => !allowed.includes(flag) || (index > 0 && edition.mods[index - 1]! >= flag),
    ) ||
    (edition.mods.includes("match-theme") && edition.mods.includes("independent-theme"))
  )
    return { status: "incompatible" };
  const knownOrigins =
    edition.patch !== "" || local.patch !== ""
      ? await origins?.personalOrigins(owner, app, item.revision)
      : undefined;
  if (
    edition.patch !== local.patch ||
    (edition.patch && (knownOrigins?.length || readLocal.origins?.length))
  ) {
    // Trust only locally recorded origins for this revision; ignore anything the server added.
    const source: PersonalSource = {
      base: edition.base,
      patch: edition.patch,
      ...(knownOrigins !== undefined ? { origins: knownOrigins } : {}),
    };
    if (!(await restore(app, source, local.patch))) return { status: "cancelled" };
  }
  const after = await read(app);
  if (digest(app, { base: after.base, patch: after.patch, mods: edition.mods }) !== item.digest)
    return { status: "changed" };
  return { status: "restored", item, mods: edition.mods };
}
