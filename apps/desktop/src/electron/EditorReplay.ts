// oxlint-disable effecttsgo/node-builtin-import -- Git before 2.44 needs files on disk for merge-file.
import * as NodeFSP from "node:fs/promises";
import * as Schema from "effect/Schema";
import * as NodePath from "node:path";
import {
  separateLines,
  preservesSyntax,
} from "../../../../agent-native/upstream/packages/mods/desktop/place.ts";
import { ReviewedConflict } from "./ReviewedTransaction.ts";

export class ReplayCancelled extends Schema.TaggedError<ReplayCancelled>()("ReplayCancelled", {}) {}

type Repo = {
  indexed(args: string[], input?: string): Promise<string>;
  tree(): Promise<string>;
};

type JsonObject = Record<string, unknown>;
function object(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergeJson(base: string, upstream: string, saved: string) {
  let conflict = false;
  function merge(old: unknown, next: unknown, mine: unknown): unknown {
    if (JSON.stringify(mine) === JSON.stringify(old)) return next;
    if (
      JSON.stringify(next) === JSON.stringify(old) ||
      JSON.stringify(mine) === JSON.stringify(next)
    )
      return mine;
    if ((old === undefined || object(old)) && object(next) && object(mine)) {
      const entries = new Set([...Object.keys(next), ...Object.keys(mine)]);
      const read = (value: JsonObject | undefined, key: string) =>
        value && Object.hasOwn(value, key) ? value[key] : undefined;
      return Object.fromEntries(
        Array.from(entries, (key) => [
          key,
          merge(read(old, key), read(next, key), read(mine, key)),
        ]),
      );
    }
    conflict = true;
    return mine;
  }
  function parse(text: string): unknown {
    const value: unknown = JSON.parse(text);
    // Reject duplicate keys and lossy numbers. Ignore whitespace outside strings only.
    const compact = text.replace(/"(?:[^"\\]|\\.)*"|\s+/g, (part) =>
      part.startsWith('"') ? part : "",
    );
    if (JSON.stringify(value) !== compact) throw new Error("Cannot safely rewrite JSON.");
    return value;
  }
  const result = merge(parse(base), parse(upstream), parse(saved));
  const indent = /\n([ \t]+)"/.exec(upstream)?.[1] ?? "";
  return {
    conflict,
    text: JSON.stringify(result, null, indent) + (upstream.endsWith("\n") ? "\n" : ""),
  };
}

export async function resolveReplay(
  repo: Repo,
  workspace: string,
  name: string,
  upstream: string,
  merged: string,
  stages: string[],
  allowed: (file: string) => boolean,
  confirm?: (files: string[]) => Promise<boolean>,
) {
  const conflict = (cause?: unknown) =>
    new ReviewedConflict({
      message: `Could not merge saved ${name} changes with the update. Check for conflicts. Your current edition is still active.`,
      cause,
    });
  // Git has already merged every clean path. Replace only unmerged regular files.
  const files = new Map<string, Map<string, string>>();
  for (const stage of stages) {
    const match = /^100644 ([a-f0-9]{40}) ([123])\t(.+)$/.exec(stage);
    if (!match || !allowed(match[3]!)) throw conflict();
    const file = match[3]!;
    const blobs = files.get(file) ?? new Map<string, string>();
    blobs.set(match[2]!, match[1]!);
    files.set(file, blobs);
  }
  const { indexed, tree } = repo;
  const resolutions = new Map<string, string>();
  const overlaps: string[] = [];
  for (const [file, blobs] of files) {
    const base = blobs.get("1");
    const next = blobs.get("2");
    const mine = blobs.get("3");
    if (!mine) throw conflict();
    if (!next || !base) {
      overlaps.push(file);
      resolutions.set(file, mine);
      continue;
    }
    const read = async (id: string) => {
      const text = await indexed(["cat-file", "blob", id]);
      if (text.includes("\0") || text.includes("\uFFFD")) throw conflict();
      return text;
    };
    let text: string;
    if (file.endsWith(".json")) {
      const contents = await Promise.all([read(base), read(next), read(mine)]);
      try {
        const result = mergeJson(...contents);
        if (result.conflict) overlaps.push(file);
        text = result.text;
      } catch (cause) {
        throw conflict(cause);
      }
    } else {
      // Scope the placement check to this file, even when the mod also added files.
      const single = async (id: string) =>
        (await indexed(["mktree"], `100644 blob ${id}\tfile\n`)).trim();
      const separated = await separateLines(
        repo,
        await single(base),
        await single(next),
        await single(mine),
      );
      if (separated) {
        resolutions.set(file, (await indexed(["rev-parse", separated + ":file"])).trim());
        continue;
      }
      overlaps.push(file);
      if (!confirm) throw conflict();
      await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(workspace, ".git", "merge-"));
      const paths = await Promise.all(
        [mine, base, next].map(async (id) => {
          const path = NodePath.join(tmp.path, id);
          await NodeFSP.writeFile(path, await read(id));
          return path;
        }),
      );
      text = await indexed(["merge-file", "-p", "--ours", ...paths]);
    }
    resolutions.set(file, (await indexed(["hash-object", "-w", "--stdin"], text)).trim());
  }
  await indexed(["read-tree", merged]);
  for (const [path, blob] of resolutions) {
    await indexed(["update-index", "--add", "--cacheinfo", "100644", blob, path]);
  }
  const result = await tree();
  if (!(await preservesSyntax(repo, upstream, result))) throw conflict();
  if (overlaps.length) {
    if (!confirm) throw conflict();
    if (!(await confirm(overlaps))) throw new ReplayCancelled();
  }
  return result;
}
