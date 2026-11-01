import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export async function checkBaseline(root: string): Promise<void> {
  const baseline = JSON.parse(
    await NodeFSP.readFile(NodePath.resolve(root, "baseline.json"), "utf8"),
  );
  if (
    baseline.commit !== "19dc8e8a9be6ed06c0ef9ec7de8d84bf6a88c458" ||
    baseline.chromeDevtoolsMcpVersion !== "1.12.0" ||
    baseline.licenseFile !== "LICENSE-Nanobrowser" ||
    baseline.licenseSha256 !== "c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4"
  ) {
    throw new Error("Unexpected upstream pin or license metadata");
  }
  const license = await NodeFSP.readFile(NodePath.resolve(root, baseline.licenseFile));
  if (NodeCrypto.createHash("sha256").update(license).digest("hex") !== baseline.licenseSha256)
    throw new Error("License hash mismatch");
  const notice = await NodeFSP.readFile(NodePath.resolve(root, "NOTICE"), "utf8");
  if (!notice.includes(baseline.commit) || !notice.includes("Apache"))
    throw new Error("Incomplete attribution");
}

if (
  process.argv[1] &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
) {
  const root =
    process.argv[2] ??
    NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
  try {
    await checkBaseline(root);
    console.log("Chrome baseline and license verified");
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
