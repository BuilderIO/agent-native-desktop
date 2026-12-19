import { msg, type useMessages } from "gt-react";

export const nativeDetailListings = [
  {
    appId: "appflowy",
    id: "agent-mentions",
    name: msg("Agent mentions"),
    summary: msg(
      "Tag @Claude or @ChatGPT in a note or comment on selected text. Press Command + Return to review and send.",
    ),
  },
  {
    appId: "appflowy",
    id: "export-markdown",
    name: msg("Export Markdown"),
    summary: msg("Turn a folder of notes into readable Markdown files without opening each page."),
  },
  {
    appId: "dbeaver",
    id: "assistant",
    name: msg("Ask an assistant about SQL"),
    summary: msg(
      "Select SQL in a DBeaver editor, right-click and choose Ask assistant about selection. Only that selection and your question are sent. Connections, credentials, results and schema stay in DBeaver, and nothing runs for you.",
    ),
  },
  {
    appId: "dbeaver",
    id: "copy-mermaid",
    name: msg("Copy Mermaid"),
    summary: msg("Paste an editable database relationship diagram straight into a README."),
  },
  {
    appId: "dbeaver",
    id: "compare-results",
    name: msg("Compare results"),
    summary: msg("Find added, removed and changed cells across two open SQL results."),
  },
] as const;

export function nativeDetailListing(appId: string, id: string, m: ReturnType<typeof useMessages>) {
  const item = nativeDetailListings.find((item) => item.appId === appId && item.id === id)!;
  return { id: item.id, name: m(item.name), summary: m(item.summary) };
}
