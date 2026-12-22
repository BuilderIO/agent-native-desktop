// oxlint-disable effecttsgo/node-builtin-import -- Isolated Zed syntax diff helper runs in Electron main and helper scripts.
import * as NodePath from "node:path";

export const ZED_COMPARE_SYNTAX_MOD_ID = "compare-syntax";
export const ZED_COMPARE_SYNTAX_TASK_LABEL = "Compare syntax";
export const ZED_COMPARE_SYNTAX_KEYSTROKE = "alt-shift-cmd-d";

export type SyntaxLanguage = "js-ts" | "json" | "css" | "html" | "generic";

export interface SyntaxToken {
  readonly kind: string;
  readonly norm: string;
  readonly raw: string;
  readonly line: number;
  readonly col: number;
  readonly endCol: number;
}

export interface SyntaxChangeHunk {
  readonly beforeStartLine: number;
  readonly beforeEndLine: number;
  readonly afterStartLine: number;
  readonly afterEndLine: number;
  readonly afterCol: number;
  readonly beforeTokens: readonly SyntaxToken[];
  readonly afterTokens: readonly SyntaxToken[];
  readonly beforeLines: readonly { readonly line: number; readonly text: string }[];
  readonly afterLines: readonly { readonly line: number; readonly text: string }[];
}

export interface SyntaxDiffResult {
  readonly filePath: string;
  readonly language: SyntaxLanguage;
  readonly rawChangedLines: number;
  readonly formattingLinesHidden: number;
  readonly changes: readonly SyntaxChangeHunk[];
  readonly fallbackToLines: boolean;
}

export function zedCompareSyntaxScriptPath(profileDir: string): string {
  return NodePath.join(profileDir, "bin", "an-zed-compare-syntax.sh");
}

export function zedCompareSyntaxTasks(profileDir: string) {
  const helper = zedCompareSyntaxScriptPath(profileDir);
  return [
    {
      label: ZED_COMPARE_SYNTAX_TASK_LABEL,
      command: "/bin/sh",
      args: [helper],
      cwd: "$ZED_WORKTREE_ROOT",
      use_new_terminal: false,
      allow_concurrent_runs: true,
      reveal: "always",
      reveal_target: "dock",
      hide: "never",
      show_summary: false,
      show_command: false,
    },
  ] as const;
}

export function zedCompareSyntaxKeymapEntries() {
  return [
    {
      bindings: {
        [ZED_COMPARE_SYNTAX_KEYSTROKE]: [
          "task::Spawn",
          {
            task_name: ZED_COMPARE_SYNTAX_TASK_LABEL,
          },
        ],
      },
    },
  ] as const;
}

export function detectSyntaxLanguage(filePath: string): SyntaxLanguage {
  const ext = NodePath.extname(filePath).toLowerCase();
  if ([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"].includes(ext)) {
    return "js-ts";
  }
  if ([".json", ".jsonc", ".code-workspace"].includes(ext)) {
    return "json";
  }
  if ([".css", ".scss", ".less"].includes(ext)) {
    return "css";
  }
  if ([".html", ".htm", ".xml", ".svg"].includes(ext)) {
    return "html";
  }
  return "generic";
}

function decodeQuotedString(raw: string): string {
  if (raw.length < 2) return raw;
  const body = raw.slice(1, -1);
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch === "\\" && i + 1 < body.length) {
      const next = body[i + 1]!;
      if (next === "n") out += "\n";
      else if (next === "r") out += "\r";
      else if (next === "t") out += "\t";
      else if (next === "\\" || next === "'" || next === '"') out += next;
      else out += "\\" + next;
      i++;
      continue;
    }
    out += ch;
  }
  return out;
}

function tokenizeJsTs(source: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  let line = 1;
  let col = 1;
  const len = source.length;
  let i = 0;

  const advance = (count = 1) => {
    for (let k = 0; k < count && i < len; k++) {
      if (source[i] === "\n") {
        line++;
        col = 1;
      } else {
        col++;
      }
      i++;
    }
  };

  const multiOps = [
    ">>>=",
    "===",
    "!==",
    ">>>",
    "**=",
    "&&=",
    "||=",
    "??=",
    "<<=",
    ">>=",
    "...",
    "=>",
    "<=",
    ">=",
    "==",
    "!=",
    "&&",
    "||",
    "??",
    "?.",
    "+=",
    "-=",
    "*=",
    "/=",
    "%=",
    "++",
    "--",
    "<<",
    ">>",
    "**",
  ];

  while (i < len) {
    const ch = source[i]!;
    const next = source[i + 1];

    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\uFEFF") {
      advance();
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < len && source[i] !== "\n") advance();
      continue;
    }
    if (ch === "/" && next === "*") {
      advance(2);
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) advance();
      if (i < len) advance(2);
      continue;
    }
    if (ch === "'" || ch === '"') {
      const startLine = line;
      const startCol = col;
      const startIdx = i;
      const quote = ch;
      advance();
      while (i < len) {
        if (source[i] === "\\") {
          advance(2);
          continue;
        }
        if (source[i] === quote) {
          advance();
          break;
        }
        advance();
      }
      const raw = source.slice(startIdx, i);
      tokens.push({
        kind: "string",
        norm: "str:" + decodeQuotedString(raw),
        raw,
        line: startLine,
        col: startCol,
        endCol: col,
      });
      continue;
    }
    if (ch === "`") {
      const startLine = line;
      const startCol = col;
      const startIdx = i;
      advance();
      let depth = 0;
      while (i < len) {
        if (source[i] === "\\") {
          advance(2);
          continue;
        }
        if (source[i] === "$" && source[i + 1] === "{") {
          depth++;
          advance(2);
          continue;
        }
        if (depth > 0 && source[i] === "}") {
          depth--;
          advance();
          continue;
        }
        if (depth === 0 && source[i] === "`") {
          advance();
          break;
        }
        advance();
      }
      const raw = source.slice(startIdx, i);
      tokens.push({
        kind: "template",
        norm: "tpl:" + raw.replace(/\s+/g, " "),
        raw,
        line: startLine,
        col: startCol,
        endCol: col,
      });
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const startLine = line;
      const startCol = col;
      const startIdx = i;
      while (i < len && /[0-9a-fA-FxXoObBn._]/.test(source[i]!)) advance();
      const raw = source.slice(startIdx, i);
      tokens.push({
        kind: "number",
        norm: "num:" + raw.replace(/_/g, ""),
        raw,
        line: startLine,
        col: startCol,
        endCol: col,
      });
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const startLine = line;
      const startCol = col;
      const startIdx = i;
      while (i < len && /[A-Za-z0-9_$]/.test(source[i]!)) advance();
      const raw = source.slice(startIdx, i);
      tokens.push({
        kind: "ident",
        norm: "id:" + raw,
        raw,
        line: startLine,
        col: startCol,
        endCol: col,
      });
      continue;
    }
    let matchedOp = "";
    for (const op of multiOps) {
      if (source.startsWith(op, i)) {
        matchedOp = op;
        break;
      }
    }
    const startLine = line;
    const startCol = col;
    if (matchedOp) {
      advance(matchedOp.length);
      tokens.push({
        kind: "op",
        norm: "op:" + matchedOp,
        raw: matchedOp,
        line: startLine,
        col: startCol,
        endCol: col,
      });
      continue;
    }
    advance();
    tokens.push({
      kind: "punct",
      norm: "p:" + ch,
      raw: ch,
      line: startLine,
      col: startCol,
      endCol: col,
    });
  }

  // Strip purely stylistic trailing commas and statement-ending semicolons (outside for(...) headers).
  const normalized: SyntaxToken[] = [];
  let parenDepth = 0;
  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx]!;
    const nextTok = tokens[idx + 1];
    if (tok.raw === "(") parenDepth++;
    else if (tok.raw === ")" && parenDepth > 0) parenDepth--;

    if (
      tok.kind === "punct" &&
      tok.raw === "," &&
      nextTok &&
      (nextTok.raw === ")" || nextTok.raw === "]" || nextTok.raw === "}")
    ) {
      continue;
    }
    if (tok.kind === "punct" && tok.raw === ";" && parenDepth === 0) {
      continue;
    }
    normalized.push(tok);
  }
  return dropArrowParens(normalized);
}

// Prettier adds or removes the parentheses around a lone arrow parameter: x => y and (x) => y match.
function dropArrowParens(tokens: SyntaxToken[]): SyntaxToken[] {
  return tokens.filter((tok, idx) => {
    if (tok.raw === "(") {
      return !(
        tokens[idx + 1]?.kind === "ident" &&
        tokens[idx + 2]?.raw === ")" &&
        tokens[idx + 3]?.raw === "=>"
      );
    }
    return !(
      tok.raw === ")" &&
      tokens[idx - 2]?.raw === "(" &&
      tokens[idx - 1]?.kind === "ident" &&
      tokens[idx + 1]?.raw === "=>"
    );
  });
}

function tokenizeJson(source: string): SyntaxToken[] {
  const rawTokens = tokenizeJsTs(source);
  return rawTokens.filter((tok) => !(tok.kind === "punct" && tok.raw === ";"));
}

function tokenizeCss(source: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  let line = 1;
  let col = 1;
  const len = source.length;
  let i = 0;

  const advance = (count = 1) => {
    for (let k = 0; k < count && i < len; k++) {
      if (source[i] === "\n") {
        line++;
        col = 1;
      } else {
        col++;
      }
      i++;
    }
  };

  while (i < len) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (/\s/.test(ch)) {
      advance();
      continue;
    }
    if (ch === "/" && next === "*") {
      advance(2);
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) advance();
      if (i < len) advance(2);
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < len && source[i] !== "\n") advance();
      continue;
    }
    if (ch === "'" || ch === '"') {
      const startLine = line;
      const startCol = col;
      const startIdx = i;
      const quote = ch;
      advance();
      while (i < len) {
        if (source[i] === "\\") {
          advance(2);
          continue;
        }
        if (source[i] === quote) {
          advance();
          break;
        }
        advance();
      }
      const raw = source.slice(startIdx, i);
      tokens.push({
        kind: "string",
        norm: "str:" + decodeQuotedString(raw),
        raw,
        line: startLine,
        col: startCol,
        endCol: col,
      });
      continue;
    }
    if (/[A-Za-z0-9_#%.-]/.test(ch)) {
      const startLine = line;
      const startCol = col;
      const startIdx = i;
      while (i < len && /[A-Za-z0-9_#%.-]/.test(source[i]!)) advance();
      const raw = source.slice(startIdx, i);
      tokens.push({
        kind: "ident",
        norm: "css:" + raw,
        raw,
        line: startLine,
        col: startCol,
        endCol: col,
      });
      continue;
    }
    const startLine = line;
    const startCol = col;
    advance();
    tokens.push({
      kind: "punct",
      norm: "p:" + ch,
      raw: ch,
      line: startLine,
      col: startCol,
      endCol: col,
    });
  }

  return tokens.filter((tok, idx) => {
    const nextTok = tokens[idx + 1];
    return !(tok.raw === ";" && nextTok && nextTok.raw === "}");
  });
}

function tokenizeHtml(source: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  let line = 1;
  let col = 1;
  const len = source.length;
  let i = 0;

  const advance = (count = 1) => {
    for (let k = 0; k < count && i < len; k++) {
      if (source[i] === "\n") {
        line++;
        col = 1;
      } else {
        col++;
      }
      i++;
    }
  };

  while (i < len) {
    const ch = source[i]!;
    if (/\s/.test(ch)) {
      advance();
      continue;
    }
    if (source.startsWith("<!--", i)) {
      advance(4);
      while (i < len && !source.startsWith("-->", i)) advance();
      if (i < len) advance(3);
      continue;
    }
    if (ch === "'" || ch === '"') {
      const startLine = line;
      const startCol = col;
      const startIdx = i;
      const quote = ch;
      advance();
      while (i < len && source[i] !== quote) advance();
      if (i < len) advance();
      const raw = source.slice(startIdx, i);
      tokens.push({
        kind: "string",
        norm: "str:" + decodeQuotedString(raw),
        raw,
        line: startLine,
        col: startCol,
        endCol: col,
      });
      continue;
    }
    if (source.startsWith("/>", i) || source.startsWith("</", i)) {
      const startLine = line;
      const startCol = col;
      const raw = source.slice(i, i + 2);
      advance(2);
      tokens.push({
        kind: "punct",
        norm: "p:" + raw,
        raw,
        line: startLine,
        col: startCol,
        endCol: col,
      });
      continue;
    }
    if (ch === "<" || ch === ">" || ch === "=") {
      const startLine = line;
      const startCol = col;
      advance();
      tokens.push({
        kind: "punct",
        norm: "p:" + ch,
        raw: ch,
        line: startLine,
        col: startCol,
        endCol: col,
      });
      continue;
    }
    const startLine = line;
    const startCol = col;
    const startIdx = i;
    while (i < len && !/[\s<>="'/]/.test(source[i]!)) advance();
    const raw = source.slice(startIdx, i);
    if (raw) {
      tokens.push({
        kind: "word",
        norm: "w:" + raw,
        raw,
        line: startLine,
        col: startCol,
        endCol: col,
      });
    } else {
      advance();
    }
  }
  return tokens;
}

function tokenizeGeneric(source: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  const lines = source.split(/\r?\n/);
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const text = lines[lineIdx]!;
    const matcher = /"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|[A-Za-z0-9_]+|[^\s]/g;
    let match: RegExpExecArray | null;
    while ((match = matcher.exec(text)) !== null) {
      const raw = match[0];
      tokens.push({
        kind: "tok",
        norm: raw,
        raw,
        line: lineIdx + 1,
        col: match.index + 1,
        endCol: match.index + 1 + raw.length,
      });
    }
  }
  return tokens;
}

function tokenizeSyntax(source: string, language: SyntaxLanguage): readonly SyntaxToken[] {
  switch (language) {
    case "js-ts":
      return tokenizeJsTs(source);
    case "json":
      return tokenizeJson(source);
    case "css":
      return tokenizeCss(source);
    case "html":
      return tokenizeHtml(source);
    case "generic":
      return tokenizeGeneric(source);
  }
}

interface DiffOp<T> {
  readonly type: "equal" | "delete" | "insert";
  readonly item: T;
}

function diffSequences<T>(
  a: readonly T[],
  b: readonly T[],
  keyOf: (item: T) => string,
  maxCells = 2_500_000,
): { readonly ops: readonly DiffOp<T>[]; readonly truncated: boolean } {
  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && keyOf(a[prefix]!) === keyOf(b[prefix]!)) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    keyOf(a[a.length - 1 - suffix]!) === keyOf(b[b.length - 1 - suffix]!)
  ) {
    suffix++;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  const ops: DiffOp<T>[] = [];
  for (let i = 0; i < prefix; i++) ops.push({ type: "equal", item: a[i]! });

  if (midA.length === 0 && midB.length === 0) {
    for (let i = a.length - suffix; i < a.length; i++) ops.push({ type: "equal", item: a[i]! });
    return { ops, truncated: false };
  }

  if (midA.length * midB.length > maxCells) {
    for (const item of midA) ops.push({ type: "delete", item });
    for (const item of midB) ops.push({ type: "insert", item });
    for (let i = a.length - suffix; i < a.length; i++) ops.push({ type: "equal", item: a[i]! });
    return { ops, truncated: true };
  }

  const m = midA.length;
  const n = midB.length;
  const stride = n + 1;
  const dp = new Uint32Array((m + 1) * stride);
  for (let i = m - 1; i >= 0; i--) {
    const keyA = keyOf(midA[i]!);
    const row = i * stride;
    const nextRow = (i + 1) * stride;
    for (let j = n - 1; j >= 0; j--) {
      if (keyA === keyOf(midB[j]!)) {
        dp[row + j] = dp[nextRow + j + 1]! + 1;
      } else {
        const down = dp[nextRow + j]!;
        const right = dp[row + j + 1]!;
        dp[row + j] = down >= right ? down : right;
      }
    }
  }

  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (keyOf(midA[i]!) === keyOf(midB[j]!)) {
      ops.push({ type: "equal", item: midA[i]! });
      i++;
      j++;
    } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + j + 1]!) {
      ops.push({ type: "delete", item: midA[i]! });
      i++;
    } else {
      ops.push({ type: "insert", item: midB[j]! });
      j++;
    }
  }
  while (i < m) {
    ops.push({ type: "delete", item: midA[i]! });
    i++;
  }
  while (j < n) {
    ops.push({ type: "insert", item: midB[j]! });
    j++;
  }
  for (let k = a.length - suffix; k < a.length; k++) ops.push({ type: "equal", item: a[k]! });
  return { ops, truncated: false };
}

function countRawChangedLines(before: string, after: string): number {
  const beforeLines = before.split(/\r?\n/);
  const afterLines = after.split(/\r?\n/);
  const { ops } = diffSequences(beforeLines, afterLines, (line) => line);
  let count = 0;
  for (const op of ops) {
    if (op.type !== "equal") count++;
  }
  return count;
}

export function compareSyntaxSources(
  before: string,
  after: string,
  filePath: string,
): SyntaxDiffResult {
  const language = detectSyntaxLanguage(filePath);
  const rawChangedLines = countRawChangedLines(before, after);
  const beforeLinesAll = before.split(/\r?\n/);
  const afterLinesAll = after.split(/\r?\n/);

  const beforeTokens = tokenizeSyntax(before, language);
  const afterTokens = tokenizeSyntax(after, language);
  const { ops, truncated } = diffSequences(beforeTokens, afterTokens, (tok) => tok.norm);

  const rawGroups: Array<{
    beforeTokens: SyntaxToken[];
    afterTokens: SyntaxToken[];
  }> = [];
  let current: { beforeTokens: SyntaxToken[]; afterTokens: SyntaxToken[] } | null = null;
  let equalRun = 0;

  for (const op of ops) {
    if (op.type === "equal") {
      if (current) {
        equalRun++;
        if (equalRun > 1) {
          rawGroups.push(current);
          current = null;
          equalRun = 0;
        }
      }
      continue;
    }
    equalRun = 0;
    if (!current) current = { beforeTokens: [], afterTokens: [] };
    if (op.type === "delete") current.beforeTokens.push(op.item);
    else current.afterTokens.push(op.item);
  }
  if (current) rawGroups.push(current);

  const changes: SyntaxChangeHunk[] = rawGroups.map((group) => {
    const bLines = group.beforeTokens.map((t) => t.line);
    const aLines = group.afterTokens.map((t) => t.line);
    const beforeStartLine = bLines.length > 0 ? Math.min(...bLines) : (aLines[0] ?? 1);
    const beforeEndLine = bLines.length > 0 ? Math.max(...bLines) : beforeStartLine;
    const afterStartLine = aLines.length > 0 ? Math.min(...aLines) : beforeStartLine;
    const afterEndLine = aLines.length > 0 ? Math.max(...aLines) : afterStartLine;
    const afterCol = group.afterTokens[0]?.col ?? group.beforeTokens[0]?.col ?? 1;

    const beforeSnippet: Array<{ line: number; text: string }> = [];
    if (bLines.length > 0) {
      for (let ln = beforeStartLine; ln <= Math.min(beforeEndLine, beforeStartLine + 4); ln++) {
        beforeSnippet.push({ line: ln, text: beforeLinesAll[ln - 1] ?? "" });
      }
    }
    const afterSnippet: Array<{ line: number; text: string }> = [];
    if (aLines.length > 0) {
      for (let ln = afterStartLine; ln <= Math.min(afterEndLine, afterStartLine + 4); ln++) {
        afterSnippet.push({ line: ln, text: afterLinesAll[ln - 1] ?? "" });
      }
    }
    return {
      beforeStartLine,
      beforeEndLine,
      afterStartLine,
      afterEndLine,
      afterCol,
      beforeTokens: group.beforeTokens,
      afterTokens: group.afterTokens,
      beforeLines: beforeSnippet,
      afterLines: afterSnippet,
    };
  });

  const semanticChangedLineSet = new Set<number>();
  for (const hunk of changes) {
    for (const row of hunk.beforeLines) semanticChangedLineSet.add(row.line);
    for (const row of hunk.afterLines) semanticChangedLineSet.add(row.line + 1_000_000);
  }
  const formattingLinesHidden = Math.max(0, rawChangedLines - semanticChangedLineSet.size);

  return {
    filePath,
    language,
    rawChangedLines,
    formattingLinesHidden,
    changes,
    fallbackToLines: truncated,
  };
}

function highlightLineTokens(
  lineText: string,
  lineNumber: number,
  tokens: readonly SyntaxToken[],
  startCode: string,
  resetCode: string,
): string {
  const onLine = tokens.filter((t) => t.line === lineNumber).sort((a, b) => a.col - b.col);
  if (onLine.length === 0 || !startCode) return lineText;
  let out = "";
  let cursor = 0;
  for (const tok of onLine) {
    const start = Math.max(cursor, tok.col - 1);
    const end = Math.min(lineText.length, Math.max(start, tok.endCol - 1));
    if (start >= end) continue;
    out += lineText.slice(cursor, start) + startCode + lineText.slice(start, end) + resetCode;
    cursor = end;
  }
  out += lineText.slice(cursor);
  return out;
}

export function formatSyntaxDiffReport(
  result: SyntaxDiffResult,
  options: {
    readonly color?: boolean;
    readonly refLabel?: string;
    readonly displayPath?: string;
  } = {},
): string {
  const useColor = options.color !== false;
  const c = {
    reset: useColor ? "\x1b[0m" : "",
    bold: useColor ? "\x1b[1m" : "",
    dim: useColor ? "\x1b[2m" : "",
    cyan: useColor ? "\x1b[36m" : "",
    red: useColor ? "\x1b[31m" : "",
    green: useColor ? "\x1b[32m" : "",
    redHi: useColor ? "\x1b[1;31;48;5;52m" : "",
    greenHi: useColor ? "\x1b[1;32;48;5;22m" : "",
  };
  const labelPath = options.displayPath ?? result.filePath;
  const refLabel = options.refLabel ?? "HEAD -> working tree";
  const out: string[] = [];

  out.push(
    `${c.bold}Compare syntax${c.reset} ${c.dim}·${c.reset} ${c.cyan}${labelPath}${c.reset} ${c.dim}(${refLabel})${c.reset}`,
  );

  if (result.changes.length === 0) {
    const fmtNote =
      result.rawChangedLines > 0
        ? ` (${result.rawChangedLines} formatting ${result.rawChangedLines === 1 ? "line" : "lines"} ignored)`
        : "";
    out.push(`${c.green}No syntax changes${c.reset}${c.dim}${fmtNote}${c.reset}`);
    return out.join("\n");
  }

  const exprWord = result.changes.length === 1 ? "expression" : "expressions";
  const fmtSuffix =
    result.formattingLinesHidden > 0
      ? ` · ${result.formattingLinesHidden} formatting ${result.formattingLinesHidden === 1 ? "line" : "lines"} hidden`
      : "";
  out.push(`${c.dim}${result.changes.length} ${exprWord} changed${fmtSuffix}${c.reset}`);

  for (const hunk of result.changes) {
    out.push("");
    const beforeExpr = hunk.beforeTokens.map((t) => t.raw).join(" ");
    const afterExpr = hunk.afterTokens.map((t) => t.raw).join(" ");
    const summary =
      beforeExpr && afterExpr
        ? `${c.red}${beforeExpr}${c.reset} ${c.dim}->${c.reset} ${c.green}${afterExpr}${c.reset}`
        : beforeExpr
          ? `${c.red}removed ${beforeExpr}${c.reset}`
          : `${c.green}added ${afterExpr}${c.reset}`;
    out.push(`${c.cyan}${labelPath}:${hunk.afterStartLine}:${hunk.afterCol}${c.reset}  ${summary}`);

    const width = Math.max(
      ...hunk.beforeLines.map((row) => String(row.line).length),
      ...hunk.afterLines.map((row) => String(row.line).length),
      2,
    );
    for (const row of hunk.beforeLines) {
      const ln = String(row.line).padStart(width, " ");
      const highlighted = highlightLineTokens(
        row.text,
        row.line,
        hunk.beforeTokens,
        c.redHi,
        c.reset + c.red,
      );
      out.push(`  ${c.dim}${ln}${c.reset} ${c.red}- ${highlighted}${c.reset}`);
    }
    for (const row of hunk.afterLines) {
      const ln = String(row.line).padStart(width, " ");
      const highlighted = highlightLineTokens(
        row.text,
        row.line,
        hunk.afterTokens,
        c.greenHi,
        c.reset + c.green,
      );
      out.push(`  ${c.dim}${ln}${c.reset} ${c.green}+ ${highlighted}${c.reset}`);
    }
  }
  return out.join("\n");
}

const COMPARE_SYNTAX_HELPER_NODE_BODY = `
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const rawArgs = process.argv.slice(1);
if (rawArgs[0] === "-" || rawArgs[0] === "--") rawArgs.shift();
const scriptPath = rawArgs.shift();
if (!scriptPath) {
  console.error("Missing helper script path.");
  process.exit(1);
}

let forceBuiltin = false;
let staged = false;
let jsonOutput = false;
let noColor = Boolean(process.env.NO_COLOR);
const positional = [];

for (const arg of rawArgs) {
  if (arg === "--builtin") forceBuiltin = true;
  else if (arg === "--staged") staged = true;
  else if (arg === "--json") jsonOutput = true;
  else if (arg === "--no-color") noColor = true;
  else if (arg) positional.push(arg);
}

function isRegularFile(target) {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

function findDifftastic() {
  if (forceBuiltin || jsonOutput) return null;
  const envOverride = process.env.AGENT_NATIVE_DIFFT_BIN || "";
  const candidates = [envOverride, "/opt/homebrew/bin/difft", "/usr/local/bin/difft"];
  for (const candidate of candidates) {
    if (candidate && isRegularFile(candidate)) return candidate;
  }
  try {
    const resolved = cp.execFileSync("/usr/bin/which", ["difft"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (resolved && isRegularFile(resolved)) return resolved;
  } catch {}
  return null;
}

function detectLanguage(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if ([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"].includes(ext)) return "js-ts";
  if ([".json", ".jsonc", ".code-workspace"].includes(ext)) return "json";
  if ([".css", ".scss", ".less"].includes(ext)) return "css";
  if ([".html", ".htm", ".xml", ".svg"].includes(ext)) return "html";
  return "generic";
}

function decodeQuotedString(raw) {
  if (raw.length < 2) return raw;
  const body = raw.slice(1, -1);
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "\\\\" && i + 1 < body.length) {
      const next = body[i + 1];
      if (next === "n") out += "\\n";
      else if (next === "r") out += "\\r";
      else if (next === "t") out += "\\t";
      else if (next === "\\\\" || next === "'" || next === '"') out += next;
      else out += "\\\\" + next;
      i++;
      continue;
    }
    out += ch;
  }
  return out;
}

function tokenizeJsTs(source) {
  const tokens = [];
  let line = 1;
  let col = 1;
  const len = source.length;
  let i = 0;
  const advance = (count = 1) => {
    for (let k = 0; k < count && i < len; k++) {
      if (source[i] === "\\n") { line++; col = 1; } else { col++; }
      i++;
    }
  };
  const multiOps = [
    ">>>=", "===", "!==", ">>>", "**=", "&&=", "||=", "??=", "<<=", ">>=", "...",
    "=>", "<=", ">=", "==", "!=", "&&", "||", "??", "?.", "+=", "-=", "*=", "/=", "%=",
    "++", "--", "<<", ">>", "**",
  ];
  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === " " || ch === "\\t" || ch === "\\r" || ch === "\\n" || ch === "\\uFEFF") { advance(); continue; }
    if (ch === "/" && next === "/") { while (i < len && source[i] !== "\\n") advance(); continue; }
    if (ch === "/" && next === "*") {
      advance(2);
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) advance();
      if (i < len) advance(2);
      continue;
    }
    if (ch === "'" || ch === '"') {
      const startLine = line, startCol = col, startIdx = i, quote = ch;
      advance();
      while (i < len) {
        if (source[i] === "\\\\") { advance(2); continue; }
        if (source[i] === quote) { advance(); break; }
        advance();
      }
      const raw = source.slice(startIdx, i);
      tokens.push({ kind: "string", norm: "str:" + decodeQuotedString(raw), raw, line: startLine, col: startCol, endCol: col });
      continue;
    }
    if (ch === "\`") {
      const startLine = line, startCol = col, startIdx = i;
      advance();
      let depth = 0;
      while (i < len) {
        if (source[i] === "\\\\") { advance(2); continue; }
        if (source[i] === "$" && source[i + 1] === "{") { depth++; advance(2); continue; }
        if (depth > 0 && source[i] === "}") { depth--; advance(); continue; }
        if (depth === 0 && source[i] === "\`") { advance(); break; }
        advance();
      }
      const raw = source.slice(startIdx, i);
      tokens.push({ kind: "template", norm: "tpl:" + raw.replace(/\\s+/g, " "), raw, line: startLine, col: startCol, endCol: col });
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const startLine = line, startCol = col, startIdx = i;
      while (i < len && /[0-9a-fA-FxXoObBn._]/.test(source[i])) advance();
      const raw = source.slice(startIdx, i);
      tokens.push({ kind: "number", norm: "num:" + raw.replace(/_/g, ""), raw, line: startLine, col: startCol, endCol: col });
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const startLine = line, startCol = col, startIdx = i;
      while (i < len && /[A-Za-z0-9_$]/.test(source[i])) advance();
      const raw = source.slice(startIdx, i);
      tokens.push({ kind: "ident", norm: "id:" + raw, raw, line: startLine, col: startCol, endCol: col });
      continue;
    }
    let matchedOp = "";
    for (const op of multiOps) {
      if (source.startsWith(op, i)) { matchedOp = op; break; }
    }
    const startLine = line, startCol = col;
    if (matchedOp) {
      advance(matchedOp.length);
      tokens.push({ kind: "op", norm: "op:" + matchedOp, raw: matchedOp, line: startLine, col: startCol, endCol: col });
      continue;
    }
    advance();
    tokens.push({ kind: "punct", norm: "p:" + ch, raw: ch, line: startLine, col: startCol, endCol: col });
  }
  const normalized = [];
  let parenDepth = 0;
  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx];
    const nextTok = tokens[idx + 1];
    if (tok.raw === "(") parenDepth++;
    else if (tok.raw === ")" && parenDepth > 0) parenDepth--;
    if (tok.kind === "punct" && tok.raw === "," && nextTok && (nextTok.raw === ")" || nextTok.raw === "]" || nextTok.raw === "}")) continue;
    if (tok.kind === "punct" && tok.raw === ";" && parenDepth === 0) continue;
    normalized.push(tok);
  }
  return dropArrowParens(normalized);
}

function dropArrowParens(tokens) {
  return tokens.filter((tok, idx) => {
    if (tok.raw === "(") {
      return !(tokens[idx + 1]?.kind === "ident" && tokens[idx + 2]?.raw === ")" && tokens[idx + 3]?.raw === "=>");
    }
    return !(tok.raw === ")" && tokens[idx - 2]?.raw === "(" && tokens[idx - 1]?.kind === "ident" && tokens[idx + 1]?.raw === "=>");
  });
}

function tokenizeCss(source) {
  const tokens = [];
  let line = 1, col = 1, i = 0;
  const len = source.length;
  const advance = (count = 1) => {
    for (let k = 0; k < count && i < len; k++) {
      if (source[i] === "\\n") { line++; col = 1; } else { col++; }
      i++;
    }
  };
  while (i < len) {
    const ch = source[i], next = source[i + 1];
    if (/\\s/.test(ch)) { advance(); continue; }
    if (ch === "/" && next === "*") {
      advance(2);
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) advance();
      if (i < len) advance(2);
      continue;
    }
    if (ch === "/" && next === "/") { while (i < len && source[i] !== "\\n") advance(); continue; }
    if (ch === "'" || ch === '"') {
      const startLine = line, startCol = col, startIdx = i, quote = ch;
      advance();
      while (i < len) {
        if (source[i] === "\\\\") { advance(2); continue; }
        if (source[i] === quote) { advance(); break; }
        advance();
      }
      const raw = source.slice(startIdx, i);
      tokens.push({ kind: "string", norm: "str:" + decodeQuotedString(raw), raw, line: startLine, col: startCol, endCol: col });
      continue;
    }
    if (/[A-Za-z0-9_#%.-]/.test(ch)) {
      const startLine = line, startCol = col, startIdx = i;
      while (i < len && /[A-Za-z0-9_#%.-]/.test(source[i])) advance();
      const raw = source.slice(startIdx, i);
      tokens.push({ kind: "ident", norm: "css:" + raw, raw, line: startLine, col: startCol, endCol: col });
      continue;
    }
    const startLine = line, startCol = col;
    advance();
    tokens.push({ kind: "punct", norm: "p:" + ch, raw: ch, line: startLine, col: startCol, endCol: col });
  }
  return tokens.filter((tok, idx) => !(tok.raw === ";" && tokens[idx + 1] && tokens[idx + 1].raw === "}"));
}

function tokenizeHtml(source) {
  const tokens = [];
  let line = 1, col = 1, i = 0;
  const len = source.length;
  const advance = (count = 1) => {
    for (let k = 0; k < count && i < len; k++) {
      if (source[i] === "\\n") { line++; col = 1; } else { col++; }
      i++;
    }
  };
  while (i < len) {
    const ch = source[i];
    if (/\\s/.test(ch)) { advance(); continue; }
    if (source.startsWith("<!--", i)) {
      advance(4);
      while (i < len && !source.startsWith("-->", i)) advance();
      if (i < len) advance(3);
      continue;
    }
    if (ch === "'" || ch === '"') {
      const startLine = line, startCol = col, startIdx = i, quote = ch;
      advance();
      while (i < len && source[i] !== quote) advance();
      if (i < len) advance();
      const raw = source.slice(startIdx, i);
      tokens.push({ kind: "string", norm: "str:" + decodeQuotedString(raw), raw, line: startLine, col: startCol, endCol: col });
      continue;
    }
    if (source.startsWith("/>", i) || source.startsWith("</", i)) {
      const startLine = line, startCol = col, raw = source.slice(i, i + 2);
      advance(2);
      tokens.push({ kind: "punct", norm: "p:" + raw, raw, line: startLine, col: startCol, endCol: col });
      continue;
    }
    if (ch === "<" || ch === ">" || ch === "=") {
      const startLine = line, startCol = col;
      advance();
      tokens.push({ kind: "punct", norm: "p:" + ch, raw: ch, line: startLine, col: startCol, endCol: col });
      continue;
    }
    const startLine = line, startCol = col, startIdx = i;
    while (i < len && !/[\\s<>="'/]/.test(source[i])) advance();
    const raw = source.slice(startIdx, i);
    if (raw) tokens.push({ kind: "word", norm: "w:" + raw, raw, line: startLine, col: startCol, endCol: col });
    else advance();
  }
  return tokens;
}

function tokenizeGeneric(source) {
  const tokens = [];
  const lines = source.split(/\\r?\\n/);
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const text = lines[lineIdx];
    const matcher = /"(?:\\\\.|[^"])*"|'(?:\\\\.|[^'])*'|[A-Za-z0-9_]+|[^\\s]/g;
    let match;
    while ((match = matcher.exec(text)) !== null) {
      const raw = match[0];
      tokens.push({ kind: "tok", norm: raw, raw, line: lineIdx + 1, col: match.index + 1, endCol: match.index + 1 + raw.length });
    }
  }
  return tokens;
}

function tokenize(source, lang) {
  if (lang === "js-ts") return tokenizeJsTs(source);
  if (lang === "json") return tokenizeJsTs(source).filter((t) => !(t.kind === "punct" && t.raw === ";"));
  if (lang === "css") return tokenizeCss(source);
  if (lang === "html") return tokenizeHtml(source);
  return tokenizeGeneric(source);
}

function diffSeq(a, b, keyOf) {
  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && keyOf(a[prefix]) === keyOf(b[prefix])) prefix++;
  let suffix = 0;
  while (suffix < minLen - prefix && keyOf(a[a.length - 1 - suffix]) === keyOf(b[b.length - 1 - suffix])) suffix++;
  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  const ops = [];
  for (let i = 0; i < prefix; i++) ops.push({ type: "equal", item: a[i] });
  if (midA.length === 0 && midB.length === 0) {
    for (let i = a.length - suffix; i < a.length; i++) ops.push({ type: "equal", item: a[i] });
    return ops;
  }
  if (midA.length * midB.length > 2500000) {
    for (const item of midA) ops.push({ type: "delete", item });
    for (const item of midB) ops.push({ type: "insert", item });
    for (let i = a.length - suffix; i < a.length; i++) ops.push({ type: "equal", item: a[i] });
    return ops;
  }
  const m = midA.length, n = midB.length, stride = n + 1;
  const dp = new Uint32Array((m + 1) * stride);
  for (let i = m - 1; i >= 0; i--) {
    const keyA = keyOf(midA[i]);
    const row = i * stride, nextRow = (i + 1) * stride;
    for (let j = n - 1; j >= 0; j--) {
      if (keyA === keyOf(midB[j])) dp[row + j] = dp[nextRow + j + 1] + 1;
      else dp[row + j] = Math.max(dp[nextRow + j], dp[row + j + 1]);
    }
  }
  let i = 0, j = 0;
  while (i < m && j < n) {
    if (keyOf(midA[i]) === keyOf(midB[j])) { ops.push({ type: "equal", item: midA[i] }); i++; j++; }
    else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) { ops.push({ type: "delete", item: midA[i] }); i++; }
    else { ops.push({ type: "insert", item: midB[j] }); j++; }
  }
  while (i < m) { ops.push({ type: "delete", item: midA[i] }); i++; }
  while (j < n) { ops.push({ type: "insert", item: midB[j] }); j++; }
  for (let k = a.length - suffix; k < a.length; k++) ops.push({ type: "equal", item: a[k] });
  return ops;
}

function highlightLine(lineText, lineNumber, tokens, startCode, resetCode) {
  const onLine = tokens.filter((t) => t.line === lineNumber).sort((a, b) => a.col - b.col);
  if (onLine.length === 0 || !startCode) return lineText;
  let out = "", cursor = 0;
  for (const tok of onLine) {
    const start = Math.max(cursor, tok.col - 1);
    const end = Math.min(lineText.length, Math.max(start, tok.endCol - 1));
    if (start >= end) continue;
    out += lineText.slice(cursor, start) + startCode + lineText.slice(start, end) + resetCode;
    cursor = end;
  }
  return out + lineText.slice(cursor);
}

function runBuiltinDiff(before, after, filePath, displayPath, refLabel) {
  const lang = detectLanguage(filePath);
  const beforeLinesAll = before.split(/\\r?\\n/);
  const afterLinesAll = after.split(/\\r?\\n/);
  const rawOps = diffSeq(beforeLinesAll, afterLinesAll, (l) => l);
  let rawChangedLines = 0;
  for (const op of rawOps) if (op.type !== "equal") rawChangedLines++;

  const ops = diffSeq(tokenize(before, lang), tokenize(after, lang), (t) => t.norm);
  const groups = [];
  let cur = null, eqRun = 0;
  for (const op of ops) {
    if (op.type === "equal") {
      if (cur) { eqRun++; if (eqRun > 1) { groups.push(cur); cur = null; eqRun = 0; } }
      continue;
    }
    eqRun = 0;
    if (!cur) cur = { beforeTokens: [], afterTokens: [] };
    if (op.type === "delete") cur.beforeTokens.push(op.item);
    else cur.afterTokens.push(op.item);
  }
  if (cur) groups.push(cur);

  const changes = groups.map((group) => {
    const bLines = group.beforeTokens.map((t) => t.line);
    const aLines = group.afterTokens.map((t) => t.line);
    const beforeStartLine = bLines.length ? Math.min(...bLines) : (aLines[0] || 1);
    const beforeEndLine = bLines.length ? Math.max(...bLines) : beforeStartLine;
    const afterStartLine = aLines.length ? Math.min(...aLines) : beforeStartLine;
    const afterEndLine = aLines.length ? Math.max(...aLines) : afterStartLine;
    const afterCol = (group.afterTokens[0] && group.afterTokens[0].col) || (group.beforeTokens[0] && group.beforeTokens[0].col) || 1;
    const beforeLines = [];
    if (bLines.length) {
      for (let ln = beforeStartLine; ln <= Math.min(beforeEndLine, beforeStartLine + 4); ln++) {
        beforeLines.push({ line: ln, text: beforeLinesAll[ln - 1] || "" });
      }
    }
    const afterLines = [];
    if (aLines.length) {
      for (let ln = afterStartLine; ln <= Math.min(afterEndLine, afterStartLine + 4); ln++) {
        afterLines.push({ line: ln, text: afterLinesAll[ln - 1] || "" });
      }
    }
    return { beforeStartLine, beforeEndLine, afterStartLine, afterEndLine, afterCol, beforeTokens: group.beforeTokens, afterTokens: group.afterTokens, beforeLines, afterLines };
  });

  const semanticLines = new Set();
  for (const h of changes) {
    for (const r of h.beforeLines) semanticLines.add(r.line);
    for (const r of h.afterLines) semanticLines.add(r.line + 1000000);
  }
  const formattingLinesHidden = Math.max(0, rawChangedLines - semanticLines.size);

  if (jsonOutput) {
    console.log(JSON.stringify({ filePath, displayPath, language: lang, engine: "builtin", rawChangedLines, formattingLinesHidden, changes }));
    return;
  }

  const useColor = !noColor;
  const c = {
    reset: useColor ? "\\x1b[0m" : "",
    bold: useColor ? "\\x1b[1m" : "",
    dim: useColor ? "\\x1b[2m" : "",
    cyan: useColor ? "\\x1b[36m" : "",
    red: useColor ? "\\x1b[31m" : "",
    green: useColor ? "\\x1b[32m" : "",
    redHi: useColor ? "\\x1b[1;31;48;5;52m" : "",
    greenHi: useColor ? "\\x1b[1;32;48;5;22m" : "",
  };
  console.log(c.bold + "Compare syntax" + c.reset + " " + c.dim + "·" + c.reset + " " + c.cyan + displayPath + c.reset + " " + c.dim + "(" + refLabel + ")" + c.reset);
  if (changes.length === 0) {
    const note = rawChangedLines > 0 ? " (" + rawChangedLines + " formatting " + (rawChangedLines === 1 ? "line" : "lines") + " ignored)" : "";
    console.log(c.green + "No syntax changes" + c.reset + c.dim + note + c.reset);
    return;
  }
  const exprWord = changes.length === 1 ? "expression" : "expressions";
  const fmtSuffix = formattingLinesHidden > 0 ? " · " + formattingLinesHidden + " formatting " + (formattingLinesHidden === 1 ? "line" : "lines") + " hidden" : "";
  console.log(c.dim + changes.length + " " + exprWord + " changed" + fmtSuffix + c.reset);
  for (const hunk of changes) {
    console.log("");
    const beforeExpr = hunk.beforeTokens.map((t) => t.raw).join(" ");
    const afterExpr = hunk.afterTokens.map((t) => t.raw).join(" ");
    const summary = beforeExpr && afterExpr
      ? c.red + beforeExpr + c.reset + " " + c.dim + "->" + c.reset + " " + c.green + afterExpr + c.reset
      : beforeExpr ? c.red + "removed " + beforeExpr + c.reset : c.green + "added " + afterExpr + c.reset;
    console.log(c.cyan + displayPath + ":" + hunk.afterStartLine + ":" + hunk.afterCol + c.reset + "  " + summary);
    const width = Math.max(...hunk.beforeLines.map((r) => String(r.line).length), ...hunk.afterLines.map((r) => String(r.line).length), 2);
    for (const row of hunk.beforeLines) {
      const ln = String(row.line).padStart(width, " ");
      console.log("  " + c.dim + ln + c.reset + " " + c.red + "- " + highlightLine(row.text, row.line, hunk.beforeTokens, c.redHi, c.reset + c.red) + c.reset);
    }
    for (const row of hunk.afterLines) {
      const ln = String(row.line).padStart(width, " ");
      console.log("  " + c.dim + ln + c.reset + " " + c.green + "+ " + highlightLine(row.text, row.line, hunk.afterTokens, c.greenHi, c.reset + c.green) + c.reset);
    }
  }
}

let beforeText = "";
let afterText = "";
let targetFile = "";
let displayPath = "";
let refLabel = "HEAD -> working tree";

function diffSingleGitFile(repoRoot, canonicalRoot, filePath, isStaged) {
  let canonicalTarget = filePath;
  try {
    canonicalTarget = fs.realpathSync(filePath);
  } catch {}
  const relPath = path.relative(canonicalRoot, canonicalTarget).split(path.sep).join("/");
  let headText = "";
  try {
    headText = cp.execFileSync("git", ["-C", repoRoot, "show", "HEAD:" + relPath], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return { error: "Compare syntax: " + relPath + " has no committed HEAD revision to compare against." };
  }
  let nextText = "";
  let nextRefLabel = "HEAD -> working tree";
  if (isStaged) {
    nextRefLabel = "HEAD -> staged";
    try {
      nextText = cp.execFileSync("git", ["-C", repoRoot, "show", ":" + relPath], {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      nextText = fs.readFileSync(filePath, "utf8");
    }
  } else {
    nextText = fs.readFileSync(filePath, "utf8");
  }
  return { beforeText: headText, afterText: nextText, targetFile: filePath, displayPath: relPath, refLabel: nextRefLabel };
}

function runDiffPair(pair) {
  const difft = findDifftastic();
  if (difft) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "an-zed-compare-syntax-"));
    const beforeTmp = path.join(tmpDir, "before" + path.extname(pair.targetFile));
    const afterTmp = path.join(tmpDir, "after" + path.extname(pair.targetFile));
    try {
      fs.writeFileSync(beforeTmp, pair.beforeText, "utf8");
      fs.writeFileSync(afterTmp, pair.afterText, "utf8");
      console.log("Compare syntax · " + pair.displayPath + " (" + pair.refLabel + " · difftastic)");
      const result = cp.spawnSync(difft, [
        "--color=" + (noColor ? "never" : "always"),
        "--display=inline",
        "--context=2",
        beforeTmp,
        afterTmp,
      ], { stdio: "inherit" });
      return result.status || 0;
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
  runBuiltinDiff(pair.beforeText, pair.afterText, pair.targetFile, pair.displayPath, pair.refLabel);
  return 0;
}

if (positional.length >= 2) {
  const beforeFile = path.resolve(positional[0]);
  targetFile = path.resolve(positional[1]);
  if (!isRegularFile(beforeFile) || !isRegularFile(targetFile)) {
    console.error("Compare syntax: file not found.");
    process.exit(1);
  }
  beforeText = fs.readFileSync(beforeFile, "utf8");
  afterText = fs.readFileSync(targetFile, "utf8");
  displayPath = path.basename(targetFile);
  refLabel = path.basename(beforeFile) + " -> " + path.basename(targetFile);
  process.exit(runDiffPair({ beforeText, afterText, targetFile, displayPath, refLabel }));
}

const active = positional[0] || process.env.ZED_FILE || "";
if (active && isRegularFile(active)) {
  targetFile = path.resolve(active);
  let canonicalTarget = targetFile;
  try {
    canonicalTarget = fs.realpathSync(targetFile);
  } catch {}
  const fileDir = path.dirname(canonicalTarget);
  let repoRoot = "";
  try {
    repoRoot = cp.execFileSync("git", ["-C", fileDir, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    console.error("Compare syntax: " + path.basename(targetFile) + " is not inside a Git repository.");
    process.exit(1);
  }
  let canonicalRoot = repoRoot;
  try {
    canonicalRoot = fs.realpathSync(repoRoot);
  } catch {}
  const pair = diffSingleGitFile(repoRoot, canonicalRoot, targetFile, staged);
  if (pair.error) {
    console.error(pair.error);
    process.exit(1);
  }
  process.exit(runDiffPair(pair));
}

const searchDir = process.env.ZED_WORKTREE_ROOT || process.cwd();
let repoRoot = "";
try {
  repoRoot = cp.execFileSync("git", ["-C", searchDir, "rev-parse", "--show-toplevel"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
} catch {
  console.error("Compare syntax: open a tracked file inside a Git repository first.");
  process.exit(1);
}
let canonicalRoot = repoRoot;
try {
  canonicalRoot = fs.realpathSync(repoRoot);
} catch {}
const changedRaw = cp.execFileSync(
  "git",
  ["-C", repoRoot, "diff", "--name-only", ...(staged ? ["--cached"] : []), "HEAD"],
  { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
).trim();
const changedFiles = changedRaw ? changedRaw.split(/\\r?\\n/).filter(Boolean).slice(0, 10) : [];
if (changedFiles.length === 0) {
  console.log("Compare syntax · " + path.basename(repoRoot) + " (" + (staged ? "HEAD -> staged" : "HEAD -> working tree") + ")");
  console.log("No modified tracked files.");
  process.exit(0);
}
let exitCode = 0;
for (let idx = 0; idx < changedFiles.length; idx++) {
  const fullPath = path.join(repoRoot, changedFiles[idx]);
  if (!isRegularFile(fullPath)) continue;
  const pair = diffSingleGitFile(repoRoot, canonicalRoot, fullPath, staged);
  if (pair.error) continue;
  if (idx > 0 && !jsonOutput) console.log("");
  exitCode = runDiffPair(pair) || exitCode;
}
process.exit(exitCode);
`.trim();

export function buildZedCompareSyntaxScript(runtimeResolverPrelude: readonly string[]): string {
  return [
    ...runtimeResolverPrelude,
    'exec "$runtime" - "$0" "$@" <<\'__AGENT_NATIVE_ZED_COMPARE_SYNTAX__\'',
    COMPARE_SYNTAX_HELPER_NODE_BODY,
    "__AGENT_NATIVE_ZED_COMPARE_SYNTAX__",
    "",
  ].join("\n");
}
