// The immutable release tag and the actual artifact digests travel in the signed host.
// A newer Desktop release must never change where an older client downloads its apps.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const [folder, version] = process.argv.slice(2);
if (!folder || !/^0\.2\.\d+$/.test(version))
  throw new Error("Expected editor directory and Desktop version");
const root =
  "https://github.com/BuilderIO/agent-native-desktop-releases/releases/download/v" + version;
const downloads = {};
for (const id of [
  "figcraft",
  "photocraft",
  "filmcraft",
  "effectcraft",
  "gridcraft",
  "deckcraft",
  "wordcraft",
  "notecraft",
  "mailcraft",
  "lightcraft",
  "designcraft",
  "cadcraft",
  "pdfcraft",
  "texturecraft",
]) {
  const bytes = NodeFS.readFileSync(NodePath.join(folder, id + ".zip"));
  if (!bytes.length) throw new Error("Missing editor " + id);
  downloads[id] = { url: root + "/" + id + ".zip", sha256: NodeCrypto.hash("sha256", bytes) };
}
NodeFS.writeFileSync(
  "agent-native/shell/editorDownloads.ts",
  "export const editorDownloads = " + JSON.stringify(downloads, null, 2) + ";\n",
);
