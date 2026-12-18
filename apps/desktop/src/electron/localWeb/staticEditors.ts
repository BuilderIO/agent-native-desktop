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
    hooks: [["this.clEditor=n.i(x.a)(e,e.parentNode,!0)", "window.anMarkdown=this;"]],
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
] as const;
export type StaticEditor = (typeof staticEditors)[number];

// These insertion points belong only to the exact, digest-pinned production bundles above.
export function connectEditor(editor: StaticEditor, source: string) {
  for (const [anchor, hook] of editor.hooks) {
    const at = source.indexOf(anchor);
    if (at < 0 || source.lastIndexOf(anchor) !== at) throw new Error("Unexpected editor build.");
    source = source.slice(0, at) + hook + source.slice(at);
  }
  return source;
}
