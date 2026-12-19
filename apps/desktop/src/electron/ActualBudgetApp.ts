import type { EditorActiveDist } from "./EditorSourceEditions.ts";
import { createIsolatedEditorTab } from "./IsolatedEditorTab.ts";
import {
  actualBudgetOrigin,
  actualBudgetRequest,
  actualBudgetExport,
  serveActualBudget,
} from "./ActualBudgetSource.ts";

export function createActualBudget(
  root: string,
  activeDist: () => Promise<EditorActiveDist | undefined>,
) {
  return createIsolatedEditorTab({
    id: "actual-budget",
    name: "Actual Budget",
    root,
    origin: actualBudgetOrigin,
    activeDist,
    navigate(input) {
      const url = URL.parse(input);
      return (
        !!url &&
        url.protocol === "https:" &&
        !url.pathname.includes(".") &&
        actualBudgetRequest(url, "GET")
      );
    },
    request: actualBudgetRequest,
    download(event, item) {
      if (!actualBudgetExport(item.getURL(), item.getFilename())) event.preventDefault();
    },
    serve: serveActualBudget,
  });
}
