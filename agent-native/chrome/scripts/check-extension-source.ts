import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export async function checkExtension(root: string): Promise<string[]> {
  const errors: string[] = [];
  async function visit(dir: string): Promise<void> {
    for (const entry of await NodeFSP.readdir(dir, { withFileTypes: true })) {
      if (["node_modules", ".output", ".wxt"].includes(entry.name)) continue;
      const path = NodePath.join(dir, entry.name);
      const name = NodePath.relative(root, path).replaceAll("\\", "/");
      if (entry.isDirectory()) {
        if (/(^|\/)(agent|llm)$/.test(name)) errors.push(`Forbidden directory: ${name}`);
        else await visit(path);
      } else if (
        entry.isFile() &&
        /\.(ts|js|json|html)$/.test(entry.name) &&
        entry.name !== "package-lock.json"
      ) {
        const contents = await NodeFSP.readFile(path, "utf8");
        if (/apiKey|api_key|api-key/i.test(contents))
          errors.push(`Forbidden provider credential field: ${name}`);
      }
    }
  }
  await visit(root);
  const manifest = JSON.parse(
    await NodeFSP.readFile(NodePath.join(root, ".output/chrome-mv3/manifest.json"), "utf8"),
  );
  const hosts = [
    ...(manifest.host_permissions ?? []),
    ...(manifest.optional_host_permissions ?? []),
  ];
  if (hosts.some((host: string) => /(?:openai|anthropic|googleapis)/i.test(host)))
    errors.push("Provider host permission");
  return errors;
}
if (
  process.argv[1] &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
) {
  const errors = await checkExtension(
    process.argv[2] ??
      NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "../extension"),
  );
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else console.log("No agent, LLM, credential fields or provider hosts found");
}
