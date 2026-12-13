import artcraft from "./icons/hosted/artcraft.svg";
import blender from "./icons/hosted/blender.svg";
import craftAnything from "./icons/hosted/craft-anything.svg";
import craftLauncher from "./icons/hosted/craft-launcher.svg";
import excalidraw from "./icons/hosted/excalidraw.svg";
import graphviz from "./icons/hosted/graphviz.svg";
import jsoncrack from "./icons/hosted/jsoncrack.svg";
import jspaint from "./icons/hosted/jspaint.svg";
import mermaid from "./icons/hosted/mermaid.svg";
import notecraft from "./icons/hosted/notecraft.svg";
import solidcraft from "./icons/hosted/solidcraft.svg";
import squoosh from "./icons/hosted/squoosh.svg";
import stackedit from "./icons/hosted/stackedit.svg";
import svgedit from "./icons/hosted/svgedit.svg";
import t3 from "./icons/hosted/t3.svg";

const artwork = new Map([
  ["artcraft", artcraft],
  ["blender", blender],
  ["craft-anything", craftAnything],
  ["craft-launcher", craftLauncher],
  ["excalidraw", excalidraw],
  ["graphviz", graphviz],
  ["jsoncrack", jsoncrack],
  ["jspaint", jspaint],
  ["mermaid", mermaid],
  ["notecraft", notecraft],
  ["solidcraft", solidcraft],
  ["squoosh", squoosh],
  ["stackedit", stackedit],
  ["svgedit", svgedit],
  ["t3", t3],
]);

export function hasOpenAppIcon(id: string) {
  return artwork.has(id);
}

export function OpenAppIcon({ id, small }: { readonly id: string; readonly small: boolean }) {
  const src = artwork.get(id);
  if (!src) return null;

  return <img alt="" src={src} className={small ? "size-[22px] shrink-0" : "size-11 shrink-0"} />;
}
