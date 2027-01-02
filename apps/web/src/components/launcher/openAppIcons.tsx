import t3 from "../../../../../assets/prod/t3-black-web-apple-touch-180.png";
import appflowy from "./icons/hosted/appflowy.png";
import audacity from "./icons/hosted/audacity.png";
import kdenlive from "./icons/hosted/kdenlive.png";
import gimp from "./icons/hosted/gimp.svg";
import inkscape from "./icons/hosted/inkscape.svg";
import materialMaker from "./icons/hosted/material-maker.png";
import frescobaldi from "./icons/hosted/frescobaldi.svg";
import shotcut from "./icons/hosted/shotcut.png";
import chromeDevtools from "./icons/hosted/chrome-devtools.svg";
import codeServer from "./icons/hosted/code-server.svg";
import dbeaver from "./icons/hosted/dbeaver.png";
import drawdb from "./icons/hosted/drawdb.png";
import excalidraw from "./icons/hosted/excalidraw.png";
import brave from "./icons/hosted/brave.png";
import codeedit from "./icons/hosted/codeedit.svg";
import drawio from "./icons/hosted/drawio.svg";
import compositor from "./icons/hosted/compositor.svg";
import lapce from "./icons/hosted/lapce.svg";
import rscode from "./icons/hosted/rscode.png";
import bruno from "./icons/hosted/bruno.png";
import rustyfiles from "./icons/hosted/rustyfiles.svg";
import zen from "./icons/hosted/zen.png";
import ghostty from "./icons/hosted/ghostty.png";
import graphviz from "./icons/hosted/graphviz.svg";
import handy from "./icons/hosted/handy.png";
import helio from "./icons/hosted/helio.png";
import openwhispr from "./icons/hosted/openwhispr.svg";
import anarlog from "./icons/hosted/anarlog.svg";
import meetily from "./icons/hosted/meetily.svg";
import hex from "./icons/hosted/hex.svg";
import hyperframes from "./icons/hosted/hyperframes.svg";
import genoffice from "./icons/hosted/genoffice.png";
import immich from "./icons/hosted/immich.svg";
import jsoncrack from "./icons/hosted/jsoncrack.svg";
import dbgate from "./icons/hosted/dbgate.svg";
import jspaint from "./icons/hosted/jspaint.svg";
import mailspring from "./icons/hosted/mailspring.svg";
import marimo from "./icons/hosted/marimo.png";
import memos from "./icons/hosted/memos.png";
import comfyui from "./icons/hosted/comfyui.svg";
import openWebui from "./icons/hosted/open-webui.png";
import openclaw from "./icons/hosted/openclaw.png";
import syncthing from "./icons/hosted/syncthing.png";
import markmap from "./icons/hosted/markmap.png";
import mermaid from "./icons/hosted/mermaid.svg";
import mixxx from "./icons/hosted/mixxx.png";
import musescore from "./icons/hosted/musescore.png";
import notecraft from "./icons/hosted/notecraft.svg";
import opencode from "./icons/hosted/opencode.png";
import opencut from "./icons/hosted/opencut.png";
import opendesign from "./icons/hosted/opendesign.png";
import opendaw from "./icons/hosted/opendaw.svg";
import openpencil from "./icons/hosted/openpencil.svg";
import openslide from "./icons/hosted/openslide.svg";
import actualBudget from "./icons/hosted/actual-budget.png";
import affine from "./icons/hosted/affine.png";
import pireel from "./icons/hosted/pireel.svg";
import pixelorama from "./icons/hosted/pixelorama.png";
import posthog from "./icons/hosted/posthog.svg";
import plannotator from "./icons/hosted/plannotator.png";
import presenton from "./icons/hosted/presenton.png";
import readest from "./icons/hosted/readest.png";
import sculta from "./icons/hosted/sculta.png";
import solidcraft from "./icons/hosted/solidcraft.svg";
import univer from "./icons/hosted/univer.svg";
import skyline from "./icons/hosted/skyline.svg";
import squoosh from "./icons/hosted/squoosh.svg";
import stackedit from "./icons/hosted/stackedit.svg";
import storybook from "./icons/hosted/storybook.svg";
import superproductivity from "./icons/hosted/super-productivity.png";
import svgedit from "./icons/hosted/svgedit.svg";
import worldmonitor from "./icons/hosted/worldmonitor.svg";
import zed from "./icons/hosted/zed.png";
import firefox from "./icons/hosted/firefox.svg";
import bloodBrowser from "./icons/hosted/blood-browser.svg";
import chartdb from "./icons/hosted/chartdb.png";
import mazanoke from "./icons/hosted/mazanoke.png";
import jan from "./icons/hosted/jan.png";
import emdash from "./icons/hosted/emdash.png";
import yogurt from "./icons/hosted/yogurt.png";
import opensky from "./icons/hosted/opensky.png";
import invokeai from "./icons/hosted/invokeai.png";
import cap from "./icons/hosted/cap.png";
import libreoffice from "./icons/hosted/libreoffice.png";
import freecad from "./icons/hosted/freecad.svg";
import thunderbird from "./icons/hosted/thunderbird.png";
import zettlr from "./icons/hosted/zettlr.png";
import mucommander from "./icons/hosted/mucommander.png";

// For each new listing, check redistribution terms for the build we deliver, artwork
// permissions and trademark rules separately. Record the sources and notices in gallery/CREDITS.txt.
const artwork = new Map([
  ["super-productivity", superproductivity],
  ["pixelorama", pixelorama],
  ["readest", readest],
  ["marimo", marimo],
  ["drawdb", drawdb],
  ["worldmonitor", worldmonitor],
  ["sculta", sculta],
  ["appflowy", appflowy],
  ["chrome-devtools", chromeDevtools],
  ["code-server", codeServer],
  ["dbeaver", dbeaver],
  ["zen", zen],
  ["brave", brave],
  ["zed", zed],
  ["rscode", rscode],
  ["ghostty", ghostty],
  ["lapce", lapce],
  ["codeedit", codeedit],
  ["drawio", drawio],
  ["compositor", compositor],
  ["bruno", bruno],
  ["rustyfiles", rustyfiles],
  ["musescore", musescore],
  ["handy", handy],
  ["helio", helio],
  ["anarlog", anarlog],
  ["meetily", meetily],
  ["openwhispr", openwhispr],
  ["hex", hex],
  ["audacity", audacity],
  ["kdenlive", kdenlive],
  ["gimp", gimp],
  ["inkscape", inkscape],
  ["material-maker", materialMaker],
  ["frescobaldi", frescobaldi],
  ["shotcut", shotcut],
  ["mixxx", mixxx],
  ["libreoffice", libreoffice],
  ["freecad", freecad],
  ["thunderbird", thunderbird],
  ["zettlr", zettlr],
  ["mucommander", mucommander],
  ["excalidraw", excalidraw],
  ["graphviz", graphviz],
  ["hyperframes", hyperframes],
  ["genoffice", genoffice],
  ["immich", immich],
  ["jsoncrack", jsoncrack],
  ["dbgate", dbgate],
  ["jspaint", jspaint],
  ["mailspring", mailspring],
  ["markmap", markmap],
  ["mermaid", mermaid],
  ["notecraft", notecraft],
  ["memos", memos],
  ["openclaw", openclaw],
  ["syncthing", syncthing],
  ["open-webui", openWebui],
  ["comfyui", comfyui],
  ["opencode", opencode],
  ["opencut", opencut],
  ["opendesign", opendesign],
  ["opendaw", opendaw],
  ["openpencil", openpencil],
  ["openslide", openslide],
  ["actual-budget", actualBudget],
  ["affine", affine],
  ["pireel", pireel],
  ["plannotator", plannotator],
  ["posthog", posthog],
  ["presenton", presenton],
  ["solidcraft", solidcraft],
  ["univer", univer],
  ["skyline", skyline],
  ["squoosh", squoosh],
  ["stackedit", stackedit],
  ["storybook", storybook],
  ["svgedit", svgedit],
  ["t3", t3],
  ["firefox", firefox],
  ["blood-browser", bloodBrowser],
  ["chartdb", chartdb],
  ["mazanoke", mazanoke],
  ["jan", jan],
  ["emdash", emdash],
  ["yogurt", yogurt],
  ["opensky", opensky],
  ["invokeai", invokeai],
  ["cap", cap],
]);

export function openAppArtwork(id: string) {
  return artwork.get(id);
}

export function hasOpenAppIcon(id: string) {
  return artwork.has(id);
}

export function OpenAppIcon({ id, small }: { readonly id: string; readonly small: boolean }) {
  const src = openAppArtwork(id);
  if (!src) return null;

  return (
    <img
      alt=""
      src={src}
      className={small ? "size-[22px] shrink-0 rounded-md" : "size-11 shrink-0 rounded-xl"}
    />
  );
}
