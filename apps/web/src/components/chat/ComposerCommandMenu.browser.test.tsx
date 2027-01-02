import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useRef, useState } from "react";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ComposerCommandMenu } from "./ComposerCommandMenu";
import { createComposerMenuHighlight } from "./composerMenuHighlight";

const UNAVAILABLE = "Pull requests are not available for this project.";

function Composer({ path }: { path?: string }) {
  const composerFormRef = useRef<HTMLFormElement>(null);
  const [open, setOpen] = useState(true);
  const [highlight] = useState(createComposerMenuHighlight);
  return (
    <div>
      <button type="button">Conversation</button>
      <form ref={composerFormRef}>
        <textarea aria-label="Message" defaultValue="#" />
      </form>
      {open && (
        <ComposerCommandMenu
          listId="composer-suggestions"
          composerFormRef={composerFormRef}
          items={
            path
              ? [
                  {
                    id: "entry",
                    type: "path",
                    path,
                    pathKind: "file",
                    label: "notes.md",
                    description: path,
                    searchTarget: {
                      environmentId: EnvironmentId.make("local"),
                      cwd: "/project",
                      query: "notes",
                    },
                  },
                ]
              : []
          }
          resolvedTheme="light"
          isLoading={false}
          triggerKind={path ? "path" : "pull-request"}
          emptyStateText={UNAVAILABLE}
          highlight={highlight}
          searchKey="#"
          onSelect={() => {}}
          onDismiss={() => setOpen(false)}
        />
      )}
    </div>
  );
}

it("closes on a click outside the drawer and the composer, and stays open on clicks inside them", async () => {
  await using _ = await render(<Composer />);
  const notice = page.getByText(UNAVAILABLE);

  await notice.click();
  await page.getByRole("textbox", { name: "Message" }).click();
  await expect.element(notice).toBeVisible();

  await page.getByRole("button", { name: "Conversation" }).click();
  await expect.element(notice).not.toBeInTheDocument();
});

it("keeps mixed-direction file paths left to right in suggestions", async () => {
  const path = "تقارير/notes.md";
  await using _ = await render(<Composer path={path} />);
  await expect.element(page.getByText(path, { exact: true })).toHaveAttribute("dir", "ltr");
});
