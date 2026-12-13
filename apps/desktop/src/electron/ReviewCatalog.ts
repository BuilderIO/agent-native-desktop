import { localModCatalog } from "./LocalModCatalog.ts";
import { key } from "./ModCatalog.ts";
import { validate } from "./SourceModStore.ts";

// Operator command only. There is deliberately no approval IPC in the launcher.
export async function reviewCatalog(root: string, action: string, head?: string) {
  const { verify, git, prepare, files, blob } = localModCatalog(root);
  await verify();
  async function lines(...args: string[]) {
    return (await git(args)).toString().split("\n").filter(Boolean);
  }
  if (action === "stats") {
    const counts = new Map<string, { download: number; install: number }>();
    for (const ref of await lines("for-each-ref", "--format=%(refname)", "refs/mod-counts/")) {
      const match = /^refs\/mod-counts\/([a-f0-9]{64})\/(download|install)\/[a-f0-9]{64}$/.exec(
        ref,
      );
      if (!match) continue;
      const count = counts.get(match[1]!) ?? { download: 0, install: 0 };
      if (match[2] === "download") count.download++;
      else count.install++;
      counts.set(match[1]!, count);
    }
    const result = [];
    for (const file of await files()) {
      const id = /^reviewed\/t3\/[0-9a-f]{40}\/([0-9a-f]{64})\.t3mod\.json$/.exec(file.path!)?.[1];
      if (!id || file.size > 4 * 1024 * 1024) continue;
      const mod = validate(JSON.parse((await blob(file.sha!)).toString()));
      if (id !== key(mod)) throw new Error("Unexpected mod identity.");
      result.push({
        id,
        name: mod.name,
        base: mod.base,
        ...(counts.get(id) ?? { download: 0, install: 0 }),
      });
    }
    return result;
  }
  const queue = (
    await lines("for-each-ref", "--format=%(objectname) %(refname)", "refs/heads/mods/")
  ).flatMap((line) => {
    const match = /^([a-f0-9]{40}) (refs\/heads\/mods\/t3-([a-f0-9]{64}))$/.exec(line);
    return match ? [{ head: match[1]!, ref: match[2]!, id: match[3]! }] : [];
  });
  if (action === "list") return queue;
  const pending = queue.filter((entry) => entry.head === head);
  if (!head || pending.length !== 1)
    throw new Error("Expected one pending proposal at the full reviewed commit.");
  const { ref, id } = pending[0]!;
  if (action === "reject") {
    await git(["update-ref", "--no-deref", "-d", ref, head]);
    return { rejected: head };
  }
  if (action !== "show" && action !== "approve")
    throw new Error("Use list, show, approve, reject or stats.");
  const [parents] = await lines("rev-list", "--parents", "-1", head);
  if (parents?.split(" ").length !== 2) throw new Error("Expected a single parent.");
  const changes = await lines("diff-tree", "--no-commit-id", "--name-status", "-r", head);
  const path = /^A\t(reviewed\/t3\/[0-9a-f]{40}\/[0-9a-f]{64}\.t3mod\.json)$/.exec(
    changes[0] ?? "",
  )?.[1];
  if (!path || changes.length !== 1) throw new Error("Expected one new mod.");
  const entry = (await lines("ls-tree", "-l", head, "--", path))[0];
  const file = /^100644 blob ([0-9a-f]{40}) +(\d+)\t/.exec(entry ?? "");
  if (!file || Number(file[2]) > 4 * 1024 * 1024)
    throw new Error("Expected a regular mod file up to 4 MiB.");
  const bytes = await blob(file[1]!);
  const mod = validate(JSON.parse(bytes.toString()));
  const content = JSON.stringify(mod);
  if (
    !bytes.equals(Buffer.from(content)) ||
    key(mod) !== id ||
    path !== `reviewed/t3/${mod.base}/${id}.t3mod.json`
  )
    throw new Error("Proposal content does not match its identity.");
  if (action === "show") return mod;
  // Rebuild on current main, never merge a contributor's history. Compare both refs atomically.
  const { main, commit } = await prepare(path, content);
  await git(
    ["update-ref", "--no-deref", "--stdin"],
    `update refs/heads/main ${commit} ${main}\ndelete ${ref} ${head}\n`,
  );
  return { approved: head, commit };
}

if (import.meta.main) {
  const root = process.env.AGENT_NATIVE_MOD_CATALOG_GIT_DIR;
  const [, , action, head, ...extra] = process.argv;
  if (
    !root ||
    !action ||
    extra.length ||
    !["list", "show", "approve", "reject", "stats"].includes(action)
  )
    throw new Error(
      "Set AGENT_NATIVE_MOD_CATALOG_GIT_DIR and use list, show <sha>, approve <sha>, reject <sha> or stats.",
    );
  process.stdout.write(JSON.stringify(await reviewCatalog(root, action, head), null, 2) + "\n");
}
