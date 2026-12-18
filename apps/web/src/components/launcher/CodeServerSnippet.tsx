import { getFiletypeFromFileName } from "@pierre/diffs";
import { use } from "react";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { resolveDiffThemeName } from "~/lib/diffRendering";
import { getSyntaxHighlighterPromise } from "~/lib/syntaxHighlighting";

export default function CodeServerSnippet({
  location,
  code,
  numbered,
}: {
  readonly location: string;
  readonly code: string;
  readonly numbered: boolean;
}) {
  const theme = useRenderedAppearance();
  const separator = location.lastIndexOf(":");
  const language = getFiletypeFromFileName(location.slice(0, separator));
  const first = Number.parseInt(location.slice(separator + 1), 10);
  const highlighter = use(getSyntaxHighlighterPromise(language));
  const { tokens } = highlighter.codeToTokens(code, {
    lang: language,
    theme: resolveDiffThemeName(theme),
  });
  const lines = tokens.map((line, index) => ({ line, number: first + index }));
  return (
    <pre className="whitespace-pre-wrap wrap-anywhere">
      {lines.map(({ line, number }) => (
        <span className="block" key={number}>
          {numbered && (
            <span
              aria-hidden
              className="mr-5 inline-block w-6 text-right text-muted-foreground select-none"
            >
              {number}
            </span>
          )}
          {line.map((token) => (
            <span
              key={token.offset}
              style={{
                color: token.color
                  ? `color-mix(in srgb, ${token.color} 72%, var(--foreground))`
                  : undefined,
              }}
            >
              {token.content}
            </span>
          ))}
          {line.length === 0 && "\n"}
        </span>
      ))}
    </pre>
  );
}
