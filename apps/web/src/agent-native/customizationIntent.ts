import type { ShellAppEntry } from "@agent-native/shell";

export function matchAppCustomizationPrompt(text: string, entries: readonly ShellAppEntry[]) {
  const prompt = text.trim();
  if (
    !/^(?:please\s+)?(?:can you\s+|could you\s+|i want (?:you )?to\s+)?(?:change|customize|redesign|reskin|restyle|modify|edit|add|build|make)\b/i.test(
      prompt,
    )
  )
    return null;
  if (
    /^(?:please\s+)?(?:add|change|edit)\s+(?:a|the|my|this)\s+(?:task|email|message|event)\b/i.test(
      prompt,
    )
  )
    return null;
  return (
    entries.find((entry) => {
      const name = entry.displayName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const explicitApp = new RegExp(
        `\\b${name}\\s+(?:app|application|software|UI|interface)\\b`,
        "i",
      );
      const directDesign = new RegExp(
        `\\b(?:customize|redesign|reskin|restyle)\\s+(?:the\\s+|my\\s+)?${name}\\b`,
        "i",
      );
      return explicitApp.test(prompt) || directDesign.test(prompt);
    }) ?? null
  );
}
