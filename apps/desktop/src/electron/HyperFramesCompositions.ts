// oxlint-disable effecttsgo/node-builtin-import -- Patch only the pinned Studio distribution in Desktop's private runtime.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

// Studio 0.10.42 checks the graph on write only. Reuse that exact check for the
// list, sharing validated subtrees across candidates in this one project scan.
const listing = "const { files, compositions } = await listingOf(project.dir);";
const graph = `function validateDependencyGraph(projectDir, targetAbs, sourceAbs) {
  const visited = /* @__PURE__ */ new Set();`;
const server = [
  [
    graph,
    "function validateDependencyGraph(projectDir, targetAbs, sourceAbs, visited = new Set()) {",
  ],
  [
    listing,
    `${listing}
    const insertInto = c.req.query("insertInto");
    if (insertInto) {
      const visited = new Set();
      const insertable = (compositions ?? []).filter(path => {
        try {
          validateDependencyGraph(project.dir, canonicalProjectFile(project.dir, insertInto),
            canonicalProjectFile(project.dir, path), visited);
          return true;
        } catch (error) {
          if (error instanceof CompositionInsertionError) return false;
          throw error;
        }
      });
      return c.json({ insertable });
    }`,
  ],
] as const;

// In the pinned list t is the project, n its paths, r the selection, i the
// master path and u the revision map. Never reuse a result for a different target.
const list = "const u=ee(h=>h.thumbnailRevisions),d=ee(h=>h.previewBooted);";
const error =
  'if(!r.ok)throw await eh(r,"Failed to add composition to timeline",{path:e.targetPath});';
const client = [
  [
    list,
    `${list}
    const target=r||i,[available,setAvailable]=f.useState(null);
    f.useEffect(()=>{
      if(!target||n.length<2)return;
      const controller=new AbortController();
      At(nn(t)+"?insertInto="+encodeURIComponent(target),{signal:controller.signal})
        .then(response=>response.json())
        .then(({insertable})=>{
          if(!controller.signal.aborted)setAvailable({target,paths:new Set(insertable)});
        }).catch(()=>{});
      return ()=>controller.abort();
    },[t,n,target,u]);`,
  ],
  [
    "onAddToTimeline:a?()=>a(h):void 0",
    "onAddToTimeline:a&&h!==i&&h!==target&&available?.target===target&&available.paths.has(h)?()=>a(h):void 0",
  ],
  [
    'draggable:!0,"aria-label":`Open composition ${E}`',
    'draggable:!!l,"aria-label":`Open composition ${E}`',
  ],
  [
    error,
    `if(r.status===400){
      const reason=(await r.clone().json().catch(()=>null))?.error;
      if(reason==="Composition insertion would create a cycle"||reason==="Composition dependency cycle detected")
        throw new Error("This composition already contains the current timeline. Choose another composition.");
    }
    ${error}`,
  ],
] as const;

export async function prepareCompositions(runtime: string, signal: AbortSignal) {
  const dist = NodePath.join(runtime, "node_modules/hyperframes/dist");
  for (const [name, changes] of [
    ["chunk-FPCDZXDO.js", server],
    ["studio/assets/index-BmNq0z15.js", client],
  ] as const) {
    const path = NodePath.join(dist, name);
    const source = await NodeFSP.readFile(path, "utf8");
    let updated = source;
    for (const [before, after] of changes) {
      if (updated.includes(after)) continue;
      if (!updated.includes(before)) throw new Error("Unexpected Studio composition controls.");
      updated = updated.replace(before, after);
    }
    if (updated === source) continue;
    await using stage = await NodeFSP.mkdtempDisposable(NodePath.join(runtime, ".studio-"));
    const temp = NodePath.join(stage.path, "patched.js");
    await NodeFSP.writeFile(temp, updated, { signal });
    await NodeFSP.rename(temp, path);
  }
}
