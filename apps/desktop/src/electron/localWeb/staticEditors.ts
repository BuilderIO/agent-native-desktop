// StackEdit silently slices Markdown at 250,000 UTF-16 units. Its own export
// adds a final newline, so a full-length note with that newline still fits.
const markdownImport = "case 3:return i=t.sent,t.next=6,b.a.createFile";
const checkedImport =
  'case 3:if(t.sent.length>250000&&!(t.sent.length===250001&&t.sent.endsWith("\\n"))){g.a.dispatch("notification/error","Markdown file too long. Split it into parts of up to 250,000 characters and import each separately.");return t.stop()}return i=t.sent,t.next=6,b.a.createFile';

const watchDrawMods =
  '(0,E.useSyncExternalStore)(f=>{window.addEventListener("an-draw-mods",f);return()=>window.removeEventListener("an-draw-mods",f)},()=>Number(!!window.anJoin)+2*Number(!!window.anKeys));';

export const staticEditors = [
  {
    id: "drawdb",
    name: "drawDB",
    repo: "drawdb-io/drawdb",
    path: "/editor",
    page: "index.html",
    root: "usr/share/nginx/html",
    bytes: 4205968,
    sha256: "8eb1a425b59bc54510c217a664ee99fed6f792c1cf92e3665932c1fd2c7e81bb",
    bundle: "assets/index-CTubiCp6.js",
    hooks: [
      // Let the diagram route load the record. Applying it on /editor first makes autosave
      // see a populated diagram without an ID and insert another copy every time it opens.
      [
        "re(`local`),i(e),Ke(`/editor/diagrams/${e.diagramId}`",
        "Ke(`/editor/diagrams/${e.diagramId}`",
        "replace",
      ],
      ["let{id:u}=vT(),[d,f]=(0,E.useState)(gD.NONE)", watchDrawMods],
      ["let{types:t}=MO(),{t:n}=JD(),{settings:i}=DO(),{enums:a}=zO()", watchDrawMods],
      [
        "copy_as_image:{function:Dt,",
        '...(window.anJoin?{"Copy join":{function:window.anJoin}}:{}),...(window.anKeys?{"Find unindexed keys":{function:window.anKeys}}:{}),',
      ],
      [
        "e.map((e,t)=>(0,Z.jsx)(`div`,{className:`py-2 text-red-500`,children:n(`dbml_problem`",
        'window.anKeys&&(0,Z.jsx)(Kl,{theme:"borderless",onClick:window.anKeys,children:"Find unindexed keys"}),',
      ],
      ["return(0,Z.jsx)(Lk.Provider", "window.anDiagram=se;"],
      ["return(0,Z.jsx)(xO.Provider", "window.anSelection=s;"],
      [
        "https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/vs",
        "/drawdb/monaco-editor/min/vs",
        "replace",
      ],
    ],
  },
  {
    id: "stackedit",
    name: "StackEdit",
    repo: "benweet/stackedit",
    path: "/app",
    page: "index.html",
    root: "opt/stackedit/dist",
    bytes: 9204199,
    sha256: "f4f33d3882d237583c9929093b641f80f480346bbd387e14063949cc4c1506cf",
    bundle: "static/js/app.4a860d498cf8c210e5e8.js",
    hooks: [
      [markdownImport, checkedImport, "replace"],
      ["this.clEditor=n.i(x.a)(e,e.parentNode,!0)", "window.anMarkdown=this;", "mod"],
    ],
  },
  {
    id: "mermaid",
    name: "Mermaid Live Editor",
    repo: "mermaid-js/mermaid-live-editor",
    path: "/edit",
    page: "edit.html",
    root: "usr/share/nginx/html",
    bytes: 11268318,
    sha256: "aa3dd4f7d1c81d9c6ae5dfa32ba8c70daa75149109b5ee59a9d94da23f456a0f",
    bundle: "_app/immutable/nodes/4.CCM8A3iq.js",
    hooks: [
      [
        "n.editor={snapshot:()=>Th(t.service,b)",
        "window.anFlowchart={editor:e,model:b,link:n};window.dispatchEvent(new Event('an-flow-ready'));",
      ],
    ],
  },
  {
    id: "chartdb",
    name: "ChartDB",
    repo: "chartdb/chartdb",
    path: "/",
    page: "index.html",
    root: "usr/share/nginx/html",
    bytes: 58097222,
    sha256: "214f42d57cb9913483bcaf4fa5e0c2aa80ce98de0c0d160b318ea1d3973e4bcd",
    bundle: "",
    hooks: [],
  },
  {
    id: "mazanoke",
    name: "MAZANOKE",
    repo: "civilblur/mazanoke",
    path: "/",
    page: "index.html",
    root: "usr/share/nginx/html",
    bytes: 2252403,
    sha256: "95e76541150accdceb465098b20d11945fb769285e51a4f8e395b7879a140643",
    bundle: "",
    hooks: [],
  },
] as const;
export type StaticEditor = (typeof staticEditors)[number];

// These hooks belong only to the exact, digest-pinned production bundles above.
export function connectEditor(editor: StaticEditor, source: string, enabled = true) {
  for (const [anchor, hook, mode] of editor.hooks) {
    if (mode === "mod" && !enabled) continue;
    const at = source.indexOf(anchor);
    if (at < 0 || source.lastIndexOf(anchor) !== at) throw new Error("Unexpected editor build.");
    source =
      source.slice(0, at) + hook + source.slice(mode === "replace" ? at + anchor.length : at);
  }
  return source;
}

// The pinned editor substitutes image/octet-stream for image/png in its canvas download.
export const mermaidDownloads = {
  exportExtensions: ["mmd", "svg", "png"],
  dataPrefixes: {
    mmd: "data:text/plain;charset=utf-8,",
    svg: "data:image/svg+xml;base64,",
    png: "data:image/octet-stream;base64,",
  },
} as const;
