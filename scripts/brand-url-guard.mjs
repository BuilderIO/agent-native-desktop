#!/usr/bin/env node
/**
 * Built-bundle brand and URL guard: scan dist/asar/app and fail on another project's URL, vendor org, product name or
 * domain. Usage: node scripts/brand-url-guard.mjs <path...> [--json]; exit 0 clean, 1 leaks, 2 usage.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/** Hard leaks (what a user sees or the build talks to): another project's URL, vendor org, product name, domain. */
export const UPSTREAM_PATTERNS = [
  // A loopback URL naming us in its path (http://127.0.0.1/t3code-peer-link) is our own redirect, not a leak.
  {
    name: "url to another project",
    pattern: /https?:\/\/(?!127\.0\.0\.1|localhost|\[::1\])[^\s"'`]*\b(pingdotgg|t3code)\b/i,
  },
  { name: "vendor org", pattern: /\bpingdotgg\b/i },
  { name: "product name", pattern: /T3 Code/ },
  { name: "upstream domain", pattern: /\bapp\.t3\.codes\b/i },
];

/** Soft: the bare internal identifier in paths/keys. Reported, never a failure; renaming it is its own migration. */
export const INTERNAL_IDENTIFIER_PATTERN = /\bt3code\b/i;

/** Anything we do own: a hit mentioning our own org or product is not a leak. */
export const OWN_MARKERS = [
  /BuilderIO\/agent-native/i,
  /agent-native-desktop/i,
  /Agent-Native/,
  // The bundled open-source license list must name upstream: its MIT license requires the attribution.
  /"noticeText":/,
];

const SKIP_DIRECTORIES = new Set([".git", "node_modules", ".cache"]);

// Only a complete, quoted Package URL for the reviewed guest can live in the signed
// archive. Never exempt its owner, a remote URL, or the rest of a minified line.
const GUEST_PIN =
  /(["'`])pkg:github\/pingdotgg\/t3code@38bf07b48706076ac2138b0cb508312acc2feb15\1/g;

/** Lines (trimmed) that mention another project. Exported for the unit test. */
export const findLeaks = (text, file = "") => {
  const leaks = [];
  const internal = [];
  const archive = NodePath.basename(file) === "app.asar";
  let guestPins = 0;
  for (const original of text.split("\n")) {
    const source =
      archive && original.includes("pkg:github/")
        ? original.replace(GUEST_PIN, () => {
            guestPins++;
            return '""';
          })
        : original;
    // Read aloud downloads hash-pinned assets. Exempt only the quoted repository slug.
    const line = source.replace(/(["'`])pingdotgg\/audio\.cpp\1/g, '""');
    if (!line.trim()) continue;
    if (/\brelay\.t3\.codes\b/i.test(line)) {
      leaks.push({ file, line: "Upstream relay in bundle", own: false });
      continue;
    }
    const trimmed = line.trim().slice(0, 400);
    const hits = UPSTREAM_PATTERNS.filter((entry) => entry.pattern.test(line));
    // A dependency patch's provenance note is a code comment (bundled diffs keep their "+"), never shown to a user.
    const comment = /^\+?\s*(?:\/\/|\/\*|\*)/.test(line);
    if (hits.some((entry) => !(comment && entry.name === "product name"))) {
      // A line that also names our own project is our own attribution (allowlist entry, comparison, migration note).
      leaks.push({ file, line: trimmed, own: OWN_MARKERS.some((marker) => marker.test(line)) });
      continue;
    }
    if (INTERNAL_IDENTIFIER_PATTERN.test(line)) internal.push({ file, line: trimmed });
  }
  return { leaks, internal, guestPins };
};

export const classify = ({ leaks, internal }) => ({
  foreign: leaks.filter((leak) => !leak.own),
  ownAttribution: leaks.filter((leak) => leak.own),
  internalIdentifiers: internal,
});

const collect = (path, out) => {
  const stats = NodeFS.statSync(path);
  if (stats.isDirectory()) {
    for (const entry of NodeFS.readdirSync(path)) {
      if (SKIP_DIRECTORIES.has(entry)) continue;
      collect(NodePath.join(path, entry), out);
    }
    return out;
  }
  if (!stats.isFile()) return out;
  out.push(path);
  return out;
};

const main = () => {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const roots = args.filter((arg) => !arg.startsWith("--"));
  if (roots.length === 0) {
    console.error("usage: brand-url-guard.mjs <path...> [--json]");
    process.exit(2);
  }
  let files;
  try {
    files = roots.flatMap((root) => collect(root, []));
  } catch (error) {
    console.error("brand-url-guard: cannot read " + roots.join(", ") + ": " + error.message);
    process.exit(2);
  }
  if (files.length === 0) {
    console.error("brand-url-guard: nothing to scan in " + roots.join(", "));
    process.exit(2);
  }
  const found = files.map((file) => {
    let text;
    try {
      // Built files can be archives or binaries; latin1 keeps every byte mappable, so an .asar's strings still read.
      text = NodeFS.readFileSync(file).toString("latin1");
    } catch {
      return { leaks: [], internal: [] };
    }
    return findLeaks(text, NodePath.relative(process.cwd(), file));
  });
  const guestPins = found.reduce((count, entry) => count + (entry.guestPins ?? 0), 0);
  const { foreign, ownAttribution, internalIdentifiers } = classify({
    leaks: found.flatMap((entry) => entry.leaks),
    internal: found.flatMap((entry) => entry.internal),
  });
  if (json) {
    console.log(
      JSON.stringify(
        {
          scanned: files.length,
          roots,
          foreign,
          ownAttribution,
          guestPins,
          internalIdentifierCount: internalIdentifiers.length,
        },
        null,
        2,
      ),
    );
  } else {
    for (const leak of foreign) console.error(leak.file + ": " + leak.line);
    console.log(
      "brand-url-guard: scanned " +
        files.length +
        " file(s), " +
        foreign.length +
        " leak(s), " +
        ownAttribution.length +
        " own-attribution mention(s), " +
        guestPins +
        " pinned launcher guest(s), " +
        internalIdentifiers.length +
        " internal-identifier mention(s) (not a leak)",
    );
  }
  process.exit(foreign.length === 0 ? 0 : 1);
};

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) main();
