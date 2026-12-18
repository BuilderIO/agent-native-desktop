export type TerminalAssistMode = "natural-language-terminal" | "fix-this-error";

export interface TerminalAssistPromptInput {
  readonly mode: TerminalAssistMode;
  readonly request: string;
  readonly selectedError?: string | null | undefined;
  readonly cwd?: string | null | undefined;
}

export interface ParsedTerminalAssistOutput {
  readonly command: string;
  readonly explanation: string;
  readonly needsEditor: boolean;
}

export const TERMINAL_ASSIST_SYSTEM_PROMPT = [
  "You are an expert macOS terminal assistant inside Ghostty.",
  "Return ONLY the following three labeled lines with no markdown code fences, no backticks, and no extra commentary:",
  "COMMAND: <exact single-line macOS shell command to paste into the user's prompt>",
  "EXPLANATION: <one concise sentence explaining the flags or why this fixes the error>",
  "NEEDS_EDITOR: <true or false, true only if fixing this error requires editing project source files>",
  "Never suggest destructive commands without safe flags. Keep COMMAND to a single executable line with no trailing newline.",
].join("\n");

export function buildTerminalAssistUserPrompt(input: TerminalAssistPromptInput): string {
  const lines: string[] = [];
  if (input.mode === "natural-language-terminal") {
    lines.push("Task: Suggest the safest macOS shell command for this request.");
    if (input.cwd?.trim()) lines.push(`Working directory: ${input.cwd.trim()}`);
    lines.push(`Request: ${input.request.trim()}`);
  } else {
    lines.push(
      "Task: Suggest the best macOS shell command to fix or diagnose this terminal error.",
    );
    if (input.cwd?.trim()) lines.push(`Working directory: ${input.cwd.trim()}`);
    if (input.request.trim()) lines.push(`User note: ${input.request.trim()}`);
    if (input.selectedError?.trim()) {
      lines.push("Selected terminal error:");
      lines.push(input.selectedError.trim());
    }
  }
  return lines.join("\n");
}

function stripOuterCodeTicks(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("```") && trimmed.endsWith("```")) {
    return trimmed
      .replace(/^```[a-zA-Z0-9_-]*\s*/, "")
      .replace(/```$/, "")
      .trim();
  }
  if (trimmed.startsWith("`") && trimmed.endsWith("`") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function parseTerminalAssistOutput(rawText: string): ParsedTerminalAssistOutput {
  const normalized = rawText.replace(/\r\n?/g, "\n").trim();
  if (!normalized) {
    return { command: "", explanation: "", needsEditor: false };
  }

  let command = "";
  let explanation = "";
  let needsEditor = false;
  let activeField: "command" | "explanation" | "needsEditor" | null = null;

  for (const rawLine of normalized.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("```")) continue;

    const commandMatch = /^COMMAND\s*:\s*(.*)$/i.exec(line);
    if (commandMatch) {
      activeField = "command";
      command = stripOuterCodeTicks(commandMatch[1] ?? "");
      continue;
    }

    const explanationMatch = /^EXPLANATION\s*:\s*(.*)$/i.exec(line);
    if (explanationMatch) {
      activeField = "explanation";
      explanation = (explanationMatch[1] ?? "").trim();
      continue;
    }

    const editorMatch = /^NEEDS_EDITOR\s*:\s*(.*)$/i.exec(line);
    if (editorMatch) {
      activeField = "needsEditor";
      needsEditor = /^true$/i.test((editorMatch[1] ?? "").trim());
      continue;
    }

    if (activeField === "command" && !command) {
      command = stripOuterCodeTicks(line);
    } else if (activeField === "explanation") {
      explanation = explanation ? `${explanation} ${line}` : line;
    }
  }

  // Fallback if a model omits labels and returns a raw command + explanation.
  if (!command && !explanation) {
    const nonEmpty = normalized
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("```"));
    command = stripOuterCodeTicks(nonEmpty[0] ?? "");
    explanation = nonEmpty.slice(1).join(" ").trim();
  }

  return {
    command: command.replace(/[\r\n]+/g, " ").trim(),
    explanation: explanation.replace(/\s+/g, " ").trim(),
    needsEditor,
  };
}
