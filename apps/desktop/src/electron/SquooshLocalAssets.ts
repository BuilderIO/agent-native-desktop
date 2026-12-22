// oxlint-disable effecttsgo/node-builtin-import -- Normalize Squoosh's built dist for a managed local edition without modifying user source.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

// Squoosh ships Google Analytics twice: inline in the prerendered index.html and inside
// the initial-app chunk. Both are the same statement, so one pattern covers both.
// Older Squoosh builds wrap the load listener in parentheses; the hosted build passes a bare arrow.
const GA_STATEMENT =
  /window\.ga=window\.ga\|\|\(\(\.\.\.\w+\)=>\(ga\.q=ga\.q\|\|\[\]\)\.push\(\w+\)\),ga\("create",[^)]*\),(?:ga\("[^)]*\),)*?addEventListener\("load",\(?\(\)=>\{const (\w+)=document\.createElement\("script"\);\1\.src="https:\/\/www\.google-analytics\.com\/analytics\.js",document\.head\.appendChild\(\1\)\}\)?\)/g;

// Emscripten embind builds JS with `new Function`, which the edition CSP (no 'unsafe-eval')
// refuses. MozJPEG, WebP, AVIF, JXL and WP2 glue all hit it (AVIF names the register hook valueToHandle).
// Three sites build functions at runtime: named functions, the emval allocator and craftInvokerFunction.
// Each is replaced with a closure that does the same work.
const EMBIND_NAMED_FUNCTION =
  /new Function\("body","return function "\+(\w+)\+'\(\) \{\\n    "use strict";    return body\.apply\(this, arguments\);\\n\};\\n'\)\((\w+)\)/g;
const EMBIND_EMVAL_ALLOCATOR =
  /function\((\w+)\)\{for\(var \w+="",\w+=0;\w+<\1;\+\+\w+\)\w+\+=\(0!==\w+\?", ":""\)\+"arg"\+\w+;var \w+="return function emval_allocator_"\+\1\+"\(constructor, argTypes, args\) \{\\n";[^]*?new Function\("requireRegisteredType","Module","(?:__emval_register|valueToHandle)",\w+\)\((\w+),(\w+),([\w.]+)\)\}/g;

// craftInvokerFunction ends with <names>.push(<source>),function(n,r){...new_ called...}(Function,<names>).apply(null,<values>)
const EMBIND_INVOKER =
  /(\w+)\.push\((\w+)\),function\((\w+),\w+\)\{if\(!\(\3 instanceof Function\)\)throw new TypeError\("new_ called with constructor type "[^]*?\}\(Function,\1\)\.apply\(null,(\w+)\)/g;

// Rebuilds the generated invoker from the same source string embind would have evaluated, so wire
// order, destructor order and the arity error stay identical. Argument arrays are laid out as
//   [throwBindingError, invoker, fn, runDestructors, retType, classParam,
//    ...argTypes(argc), ...(this|argN)Wired_dtor]
const EMBIND_INVOKER_BUILDER = String.raw`(function(names,values,src){var argc=+/arguments\.length !== (\d+)/.exec(src)[1],label=/throwBindingError\('function (.*?) called with/.exec(src)[1],fname=/return function ([^(]+)\(/.exec(src)[1],hasThis=src.indexOf("var thisWired")>=0,needD=src.indexOf("var destructors = [];")>=0,hasRet=src.indexOf("var rv = ")>=0,tbe=values[0],invoker=values[1],fn=values[2],runD=values[3],retType=values[4],classParam=values[5],argTypes=values.slice(6,6+argc),dtors={};for(var k=6+argc;k<names.length;k++)dtors[names[k]]=values[k];return Object.defineProperty(function(){if(arguments.length!==argc)tbe("function "+label+" called with "+arguments.length+" arguments, expected "+argc+" args!");var d=needD?[]:null,args=[fn],wired=[],thisWired,i;if(hasThis){thisWired=classParam.toWireType(d,this);args.push(thisWired)}for(i=0;i<argc;i++){wired[i]=argTypes[i].toWireType(d,arguments[i]);args.push(wired[i])}var rv=invoker.apply(void 0,args);if(needD)runD(d);else{if(hasThis&&dtors.thisWired_dtor)dtors.thisWired_dtor(thisWired);for(i=0;i<argc;i++){var dtor=dtors["arg"+i+"Wired_dtor"];if(dtor)dtor(wired[i])}}if(hasRet)return retType.fromWireType(rv)},"name",{value:fname})})`;

// Squoosh still calls ga("send", ...) from install and download handlers. A no-op keeps those
// calls from throwing while nothing is queued, loaded or sent.
const GA_NOOP = "window.ga=window.ga||function(){}";

/** Drops Google Analytics from index.html or a chunk and leaves a no-op ga. Idempotent. */
export function stripSquooshAnalytics(source: string): string {
  return source.replace(GA_STATEMENT, GA_NOOP);
}

/** Replaces embind's `new Function` sites with eval-free closures. Idempotent. */
export function rewriteSquooshEmbindEval(js: string): string {
  return js
    .replace(
      EMBIND_NAMED_FUNCTION,
      (_m, name: string, body: string) =>
        `Object.defineProperty(function(){return ${body}.apply(this,arguments)},"name",{value:${name}})`,
    )
    .replace(
      EMBIND_EMVAL_ALLOCATOR,
      (_m, count: string, requireType: string, moduleRef: string, register: string) =>
        `function(${count}){return function(constructor,argTypes,args){var argv=[];for(var i=0;i<${count};++i){var argType=${requireType}(${moduleRef}.HEAP32[(argTypes>>>2)+i],"parameter "+i);argv.push(argType.readValueFromPointer(args));args+=argType.argPackAdvance}return (0,${register})(new constructor(...argv))}}`,
    )
    .replace(
      EMBIND_INVOKER,
      (_m, names: string, source: string, _newParam: string, values: string) =>
        `${EMBIND_INVOKER_BUILDER}(${names},${values},${source})`,
    );
}

/**
 * Removes the launcher UTM and the POST share target. The edition server answers GET and HEAD
 * only, so a share target would 405 and the UTM only adds noise to the start URL.
 */
export function rewriteSquooshManifest(manifest: string): string {
  const parsed = JSON.parse(manifest) as Record<string, unknown>;
  parsed.start_url = "/";
  delete parsed.share_target;
  return JSON.stringify(parsed);
}

async function rewriteFile(path: string, rewrite: (text: string) => string): Promise<boolean> {
  const info = await NodeFSP.lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!info) return false;
  if (!info.isFile() || info.nlink !== 1) throw new Error("Invalid Squoosh output file.");
  const before = await NodeFSP.readFile(path, "utf8");
  const after = rewrite(before);
  if (after === before) return false;
  await NodeFSP.writeFile(path, after);
  return true;
}

/**
 * Normalizes Squoosh's `build/` in place so it runs under the managed edition origin:
 * no analytics, no `new Function`, GET-only manifest.
 * Safe to run repeatedly. Returns the files it changed.
 */
export async function finalizeSquooshDist(outDir: string): Promise<string[]> {
  const changed: string[] = [];
  const track = async (relative: string, rewrite: (text: string) => string) => {
    if (await rewriteFile(NodePath.join(outDir, relative), rewrite)) changed.push(relative);
  };

  await track("index.html", stripSquooshAnalytics);
  await track("manifest.json", rewriteSquooshManifest);

  const chunkDir = NodePath.join(outDir, "c");
  if (!(await NodeFSP.lstat(chunkDir)).isDirectory())
    throw new Error("Invalid Squoosh chunks directory.");
  const chunks = await NodeFSP.readdir(chunkDir);
  for (const name of chunks.filter((file) => file.endsWith(".js")).toSorted()) {
    await track(NodePath.join("c", name), (text) =>
      rewriteSquooshEmbindEval(stripSquooshAnalytics(text)),
    );
  }
  return changed;
}
