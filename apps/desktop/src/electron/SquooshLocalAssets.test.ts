// @effect-diagnostics nodeBuiltinImport:off -- Unit tests for Squoosh dist normalization.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";
import { expect, it } from "vite-plus/test";
import {
  finalizeSquooshDist,
  rewriteSquooshEmbindEval,
  rewriteSquooshManifest,
  stripSquooshAnalytics,
} from "./SquooshLocalAssets.ts";

// Verbatim shapes from the minified build at e8d35e0 (variable names differ per chunk).
const GA_CHUNK =
  'x();{const e=navigator.standalone?"standalone":"browser";window.ga=window.ga||((...e)=>(ga.q=ga.q||[]).push(e)),ga("create","UA-128752250-1","auto"),ga("set","transport","beacon"),ga("set","dimension1",e),ga("send","pageview","/index.html",{title:"Squoosh"}),addEventListener("load",(()=>{const e=document.createElement("script");e.src="https://www.google-analytics.com/analytics.js",document.head.appendChild(e)}))}t.appendCss=P';

// Verbatim from the hosted squoosh.app index.html and initial-app chunk: the newer minifier passes
// the load listener as a bare arrow instead of wrapping it in parentheses.
const LIVE_GA_CHUNK =
  '{const e=window.matchMedia("(display-mode: standalone)").matches?"standalone":"browser";window.ga=window.ga||((...e)=>(ga.q=ga.q||[]).push(e)),ga("create","UA-128752250-1","auto"),ga("set","transport","beacon"),ga("set","dimension1",e),ga("send","pageview","/index.html",{title:"Squoosh"}),addEventListener("load",()=>{const e=document.createElement("script");e.src="https://www.google-analytics.com/analytics.js",document.head.appendChild(e)})}t.appendCss=P';

const EMBIND_NAMED =
  'function en(n,r){return n=rn(n),new Function("body","return function "+n+\'() {\\n    "use strict";    return body.apply(this, arguments);\\n};\\n\')(r)}';

const EMBIND_ALLOCATOR =
  'a||(a=function(n){for(var e="",t=0;t<n;++t)e+=(0!==t?", ":"")+"arg"+t;var o="return function emval_allocator_"+n+"(constructor, argTypes, args) {\\n";for(t=0;t<n;++t)o+="var argType"+t+" = requireRegisteredType(Module[\'HEAP32\'][(argTypes >>> 2) + "+t+\'], "parameter \'+t+\'");\\nvar arg\'+t+" = argType"+t+".readValueFromPointer(args);\\nargs += argType"+t+"[\'argPackAdvance\'];\\n";return o+="var obj = new constructor("+e+");\\nreturn __emval_register(obj);\\n}\\n",new Function("requireRegisteredType","Module","__emval_register",o)(Rn,r,vn)}(e),kn[e]=a)';

const GA_BUILDS = [
  {
    name: "e8d35e0 build",
    chunk: GA_CHUNK,
    stripped:
      'x();{const e=navigator.standalone?"standalone":"browser";window.ga=window.ga||function(){}}t.appendCss=P',
  },
  {
    name: "hosted squoosh.app build",
    chunk: LIVE_GA_CHUNK,
    stripped:
      '{const e=window.matchMedia("(display-mode: standalone)").matches?"standalone":"browser";window.ga=window.ga||function(){}}t.appendCss=P',
  },
];

it.each(GA_BUILDS)("strips the Google Analytics loader from the $name", ({ chunk, stripped }) => {
  const out = stripSquooshAnalytics(chunk);
  expect(out).not.toContain("google-analytics");
  expect(out).not.toContain("UA-128752250");
  expect(out).not.toContain("createElement");
  expect(out).toBe(stripped);
  expect(stripSquooshAnalytics(out)).toBe(out);
});

it.each(GA_BUILDS)(
  "keeps the $name ga calls from throwing while loading and sending nothing",
  ({ chunk }) => {
    const created: string[] = [];
    const listeners: string[] = [];
    const page: Record<string, unknown> = {
      navigator: {},
      matchMedia: () => ({ matches: false }),
      document: { createElement: (tag: string) => (created.push(tag), {}), head: {} },
      addEventListener: (type: string) => listeners.push(type),
      x: () => {},
      t: {},
      P: undefined,
    };
    page.window = page;
    const context = NodeVM.createContext(page);
    NodeVM.runInContext(stripSquooshAnalytics(chunk), context);
    // Results/index.tsx and the install prompt handler call these after load.
    expect(() =>
      NodeVM.runInContext(
        'ga("send","event","compression","download");ga("send","event","pwa","beforeinstallprompt")',
        context,
      ),
    ).not.toThrow();
    expect(created).toEqual([]);
    expect(listeners).toEqual([]);
    expect(page.ga).toBeTypeOf("function");
    expect((page.ga as { q?: unknown }).q).toBeUndefined();
  },
);

it("replaces embind's named-function eval with a closure that keeps the name and forwards calls", () => {
  const out = rewriteSquooshEmbindEval(EMBIND_NAMED);
  expect(out).not.toContain("new Function");
  const makeNamed = new globalThis.Function(
    "rn",
    `${out.replace(/^function en/, "return function en")}`,
  )((name: string) => name) as (
    name: string,
    body: (this: unknown, ...a: number[]) => number,
  ) => (...a: number[]) => number;
  const named = makeNamed("embind_sum", (...a) => a.reduce((x, y) => x + y, 0));
  expect(named(1, 2, 3)).toBe(6);
  expect(named.name).toBe("embind_sum");
  expect(rewriteSquooshEmbindEval(out)).toBe(out);
});

it("replaces embind's emval allocator eval with a closure that reads args and registers the object", () => {
  const out = rewriteSquooshEmbindEval(EMBIND_ALLOCATOR);
  expect(out).not.toContain("new Function");
  const heap = new Int32Array([7, 9]);
  const types = [
    { readValueFromPointer: (p: number) => `a@${p}`, argPackAdvance: 8 },
    { readValueFromPointer: (p: number) => `b@${p}`, argPackAdvance: 8 },
  ];
  const run = new globalThis.Function("Rn", "r", "vn", "kn", "e", `var a;${out};return kn[e]`);
  const allocator = run(
    (id: number) => types[id === 7 ? 0 : 1],
    { HEAP32: heap },
    (obj: unknown) => ({ registered: obj }),
    {},
    2,
  ) as (ctor: new (...a: string[]) => unknown, argTypes: number, args: number) => unknown;
  class Pair {
    readonly a: string;
    readonly b: string;

    constructor(a: string, b: string) {
      this.a = a;
      this.b = b;
    }
  }
  expect(allocator(Pair, 0, 100)).toEqual({ registered: new Pair("a@100", "b@108") });
});

it("rewrites the AVIF allocator variant that registers through valueToHandle", () => {
  const avif = EMBIND_ALLOCATOR.replace(/__emval_register/g, "valueToHandle").replace(
    "(Rn,r,vn)",
    "(Rn,r,hm.toHandle)",
  );
  const out = rewriteSquooshEmbindEval(avif);
  expect(out).not.toContain("new Function");
  expect(out).toContain("(0,hm.toHandle)(new constructor(...argv))");
});

it("drops the share target and launcher UTM from the manifest", () => {
  const out = JSON.parse(
    rewriteSquooshManifest(
      JSON.stringify({
        name: "Squoosh",
        start_url: "/?utm_medium=PWA&utm_source=launcher",
        share_target: { action: "/", method: "POST" },
      }),
    ),
  ) as Record<string, unknown>;
  expect(out).toEqual({ name: "Squoosh", start_url: "/" });
});

it("finalizes a dist idempotently and leaves unrelated chunks alone", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "squoosh-dist-"));
  try {
    await NodeFSP.mkdir(NodePath.join(dir, "c"));
    await NodeFSP.writeFile(NodePath.join(dir, "index.html"), `<script>${GA_CHUNK}</script>`);
    await NodeFSP.writeFile(
      NodePath.join(dir, "manifest.json"),
      JSON.stringify({ start_url: "/?utm_medium=PWA", share_target: {} }),
    );
    await NodeFSP.writeFile(NodePath.join(dir, "serviceworker.js"), "precache()");
    await NodeFSP.writeFile(NodePath.join(dir, "sw.js"), "skipWaiting();");
    await NodeFSP.writeFile(NodePath.join(dir, "c", "mozjpeg.js"), EMBIND_NAMED);
    await NodeFSP.writeFile(NodePath.join(dir, "c", "plain.js"), "console.log(1)");

    const first = await finalizeSquooshDist(dir);
    expect(first.toSorted()).toEqual(["c/mozjpeg.js", "index.html", "manifest.json"].toSorted());
    expect(await NodeFSP.readFile(NodePath.join(dir, "c", "plain.js"), "utf8")).toBe(
      "console.log(1)",
    );
    expect(await finalizeSquooshDist(dir)).toEqual([]);
    await NodeFSP.symlink("../index.html", NodePath.join(dir, "c/link.js"));
    await expect(finalizeSquooshDist(dir)).rejects.toThrow("Invalid Squoosh output file");
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

// Verbatim craftInvokerFunction from webp_dec at e8d35e0 (the other chunks only rename identifiers).
const EMBIND_INVOKER =
  'function wn(n,r,e,t,o){var a=r.length;a<2&&on("argTypes array size mismatch! Must at least get return value and \'this\' types!");for(var i=null!==r[1]&&null!==e,u=!1,c=1;c<r.length;++c)if(null!==r[c]&&void 0===r[c].destructorFunction){u=!0;break}var f="void"!==r[0].name,s="",l="";for(c=0;c<a-2;++c)s+=(0!==c?", ":"")+"arg"+c,l+=(0!==c?", ":"")+"arg"+c+"Wired";var p="return function "+nn(n)+"("+s+") {\\nif (arguments.length !== "+(a-2)+") {\\nthrowBindingError(\'function "+n+" called with \' + arguments.length + \' arguments, expected "+(a-2)+" args!\');\\n}\\n";u&&(p+="var destructors = [];\\n");var v=u?"destructors":"null",d=["throwBindingError","invoker","fn","runDestructors","retType","classParam"],h=[on,t,o,mn,r[0],r[1]];for(i&&(p+="var thisWired = classParam.toWireType("+v+", this);\\n"),c=0;c<a-2;++c)p+="var arg"+c+"Wired = argType"+c+".toWireType("+v+", arg"+c+"); // "+r[c+2].name+"\\n",d.push("argType"+c),h.push(r[c+2]);if(i&&(l="thisWired"+(l.length>0?", ":"")+l),p+=(f?"var rv = ":"")+"invoker(fn"+(l.length>0?", ":"")+l+");\\n",u)p+="runDestructors(destructors);\\n";else for(c=i?1:2;c<r.length;++c){var y=1===c?"thisWired":"arg"+(c-2)+"Wired";null!==r[c].destructorFunction&&(p+=y+"_dtor("+y+"); // "+r[c].name+"\\n",d.push(y+"_dtor"),h.push(r[c].destructorFunction))}return f&&(p+="var ret = retType.fromWireType(rv);\\nreturn ret;\\n"),p+="}\\n",d.push(p),function(n,r){if(!(n instanceof Function))throw new TypeError("new_ called with constructor type "+typeof n+" which is not a function");var e=rn(n.name||"unknownFunctionName",(function(){}));e.prototype=n.prototype;var t=new e,o=n.apply(t,r);return o instanceof Object?o:t}(Function,d).apply(null,h)}';

// Runs craftInvokerFunction with stub embind helpers and records every call it makes.
function runInvoker(
  js: string,
  argTypesInput: unknown[],
  opts: { thisType: boolean; ret: string },
) {
  const log: string[] = [];
  const wire = (name: string, dtor: boolean) => ({
    name,
    destructorFunction: dtor ? (v: unknown) => log.push(`dtor:${name}:${String(v)}`) : null,
    toWireType: (_d: unknown, v: unknown) => (
      log.push(`to:${name}:${String(v)}`),
      `w(${String(v)})`
    ),
    fromWireType: (v: unknown) => `from(${String(v)})`,
  });
  const make = new Function("on", "mn", "nn", "rn", `${js}; return wn;`)(
    (m: string) => {
      throw new Error(m);
    },
    (d: string[]) => log.push(`run:${d.length}`),
    (n: string) => n.replace(/\W/g, "_"),
    (name: string, fn: unknown) => Object.defineProperty(fn, "name", { value: name }),
  ) as (
    name: string,
    types: unknown[],
    b: unknown,
    invoker: unknown,
    fn: unknown,
  ) => (...args: unknown[]) => unknown;
  const types = [
    wire(opts.ret, false),
    opts.thisType ? wire("Self", true) : null,
    ...argTypesInput.map((n) => wire(String(n), true)),
  ];
  const invoker = (...a: unknown[]) => (log.push(`invoke:${a.slice(1).join(",")}`), "rv");
  return { call: make("Cls::run", types, opts.thisType ? {} : null, invoker, "fn"), log };
}

it("rewrites embind craftInvokerFunction to the same calls without Function", () => {
  const rewritten = rewriteSquooshEmbindEval(EMBIND_INVOKER);
  expect(rewritten).not.toContain("(Function,");
  expect(rewritten).not.toContain("new_ called with constructor type");
  expect(rewriteSquooshEmbindEval(rewritten)).toBe(rewritten);

  for (const opts of [
    { thisType: true, ret: "int" },
    { thisType: false, ret: "void" },
  ]) {
    const stock = runInvoker(EMBIND_INVOKER, ["A", "B"], opts);
    const patched = runInvoker(rewritten, ["A", "B"], opts);
    expect(patched.call(1, 2)).toBe(stock.call(1, 2));
    expect(patched.log).toEqual(stock.log);
    expect(() => patched.call(1)).toThrow(/called with 1 arguments, expected 2 args!/);
  }
});
