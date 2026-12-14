import { guestIcon } from "@agent-native/shell/t3Guest";
import artcraft from "./icons/hosted/artcraft.svg";
import blender from "./icons/hosted/blender.svg";
import craftLauncher from "./icons/hosted/craft-launcher.svg";
import excalidraw from "./icons/hosted/excalidraw.png";
import graphviz from "./icons/hosted/graphviz.svg";
import hyperframes from "./icons/hosted/hyperframes.svg";
import jsoncrack from "./icons/hosted/jsoncrack.svg";
import jspaint from "./icons/hosted/jspaint.svg";
import markmap from "./icons/hosted/markmap.png";
import mermaid from "./icons/hosted/mermaid.svg";
import notecraft from "./icons/hosted/notecraft.svg";
import opencut from "./icons/hosted/opencut.png";
import plannotator from "./icons/hosted/plannotator.png";
import solidcraft from "./icons/hosted/solidcraft.svg";
import squoosh from "./icons/hosted/squoosh.svg";
import stackedit from "./icons/hosted/stackedit.svg";
import svgedit from "./icons/hosted/svgedit.svg";
import worldmonitor from "./icons/hosted/worldmonitor.svg";

const artwork = new Map([
  ["worldmonitor", worldmonitor],
  ["artcraft", artcraft],
  ["blender", blender],
  ["craft-launcher", craftLauncher],
  ["excalidraw", excalidraw],
  ["graphviz", graphviz],
  ["hyperframes", hyperframes],
  ["jsoncrack", jsoncrack],
  ["jspaint", jspaint],
  ["markmap", markmap],
  ["mermaid", mermaid],
  ["notecraft", notecraft],
  ["opencut", opencut],
  ["plannotator", plannotator],
  ["solidcraft", solidcraft],
  ["squoosh", squoosh],
  ["stackedit", stackedit],
  ["svgedit", svgedit],
  ["t3", `data:image/svg+xml,${encodeURIComponent(guestIcon())}`],
]);

export function hasOpenAppIcon(id: string) {
  return artwork.has(id);
}

export function OpenAppIcon({ id, small }: { readonly id: string; readonly small: boolean }) {
  const src = artwork.get(id);
  if (!src) return null;

  return (
    <img
      alt=""
      src={src}
      className={small ? "size-[22px] shrink-0 rounded-md" : "size-11 shrink-0 rounded-xl"}
    />
  );
}
