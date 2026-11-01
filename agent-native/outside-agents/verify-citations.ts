import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

const [repository, revision = "c11def21ec6f59c3e5a0d5c226e428d9782f7a7e"] = process.argv.slice(2);
if (!repository) throw new Error("Pass the framework repository path and optionally a revision");
const citations: { path: string; line: number; hash: string }[] = JSON.parse(
  NodeFS.readFileSync(new URL("./citations.json", import.meta.url), "utf8"),
);
if (!citations.length) throw new Error("No citations to verify");
const files = new Map<string, string[]>();
for (const citation of citations) {
  if (!files.has(citation.path)) {
    files.set(
      citation.path,
      NodeChildProcess.execFileSync(
        "git",
        ["-C", repository, "show", `${revision}:${citation.path}`],
        { encoding: "utf8" },
      ).split(/\r?\n/),
    );
  }
  const line = files.get(citation.path)?.[citation.line - 1];
  if (
    line === undefined ||
    NodeCrypto.createHash("sha256").update(line).digest("hex") !== citation.hash
  ) {
    throw new Error(`Citation changed: ${citation.path}:${citation.line}`);
  }
}
console.log(`Verified ${citations.length} citations at ${revision}`);
