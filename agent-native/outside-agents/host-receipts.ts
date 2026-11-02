import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

const hosts = ["claude-code", "claude-desktop", "chatgpt", "codex"];
const calls = ["list_apps", "open_app", "task", "ask_app_readback"];
type Receipt = {
  host: string;
  render: string;
  calls: string[];
  transcript: { type: string; uri?: string }[];
};
export function validateReceipts(receipts: Receipt[]): string[] {
  const errors: string[] = [];
  for (const host of hosts) {
    const matches = receipts.filter((receipt) => receipt.host === host);
    if (matches.length !== 1) {
      errors.push(`${host}: expected one receipt`);
      continue;
    }
    const receipt = matches[0];
    if (!receipt) {
      errors.push(`${host}: expected one receipt`);
      continue;
    }
    if (!["link", "inline"].includes(receipt.render)) errors.push(`${host}: invalid render`);
    for (const call of calls)
      if (!receipt.calls?.includes(call)) errors.push(`${host}: missing ${call}`);
    if (
      receipt.render === "inline" &&
      !receipt.transcript?.some(
        (item) => item.type === "mcp-app-resource" && item.uri?.startsWith("ui://"),
      )
    )
      errors.push(`${host}: missing MCP App resource`);
  }
  return errors;
}
if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  try {
    const file = process.argv[2];
    if (!file) throw new Error("Receipt path required");
    const errors = validateReceipts(JSON.parse(NodeFS.readFileSync(file, "utf8")));
    if (errors.length) {
      console.error(errors.join("\n"));
      process.exitCode = 1;
    } else console.log("All host receipts present");
  } catch {
    console.error("Cannot read host receipts");
    process.exitCode = 1;
  }
}
