import { useGT } from "gt-react";
import { useRef, useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { copyWebsiteDrawing } from "./drawingPreview";
import { EditorFrame } from "./FigcraftTabs";

const websiteUrl = "https://excalidraw.com/";

export function ExcalidrawEditions({
  url,
  edition,
  visible,
}: {
  url: string;
  edition: number;
  visible: boolean;
}) {
  const gt = useGT();
  const website = useRef<HTMLDivElement>(null);
  const local = useRef<HTMLDivElement>(null);
  const [startedOnWebsite] = useState(url === websiteUrl);
  const [originalAt, setOriginalAt] = useState<number | null>(null);
  const [copying, setCopying] = useState(false);
  const hasLocal = url !== websiteUrl;
  const both = startedOnWebsite && hasLocal;
  const onWebsite = !hasLocal || (both && originalAt === edition);

  async function copy() {
    const from = website.current?.querySelector("iframe");
    const to = local.current?.querySelector("iframe");
    if (!from || !to || copying) return;
    setCopying(true);
    const result = await copyWebsiteDrawing(from, to, () =>
      requestConfirmDialog(
        gt(
          "Copy your website drawing into the empty local board? This mod can read the copy. Your website drawing stays separate.",
        ),
      ),
    ).catch(() => false);
    setCopying(false);
    if (result === undefined || !to.isConnected) return;
    if (result !== true) {
      toastManager.add({
        type: "error",
        title:
          result === "occupied"
            ? gt("The local board already has a drawing. Nothing was replaced.")
            : gt("Could not confirm the copy. Check both drawings before trying again."),
      });
    }
  }

  return (
    <div className="absolute inset-0 flex flex-col">
      {both && (
        <div className="flex flex-wrap items-center gap-1 border-b px-2 py-1">
          <Button
            size="compact"
            variant={onWebsite ? "secondary" : "ghost"}
            aria-pressed={onWebsite}
            onClick={() => setOriginalAt(edition)}
          >
            {gt("Website drawing")}
          </Button>
          <Button
            size="compact"
            variant={onWebsite ? "ghost" : "secondary"}
            aria-pressed={!onWebsite}
            onClick={() => setOriginalAt(null)}
          >
            {gt("Local edition")}
          </Button>
          {!onWebsite && (
            <Button size="compact" variant="outline" disabled={copying} onClick={copy}>
              {gt("Copy website drawing")}
            </Button>
          )}
        </div>
      )}
      {(startedOnWebsite || !hasLocal) && (
        <div className="relative min-h-0 flex-1" ref={website} hidden={!onWebsite}>
          <EditorFrame
            editorId="excalidraw"
            name="Excalidraw"
            url={websiteUrl}
            visible={visible && onWebsite}
            suspended={!onWebsite}
            unified={false}
            appearance={undefined}
          />
        </div>
      )}
      {hasLocal && (
        <div className="relative min-h-0 flex-1" ref={local} hidden={onWebsite}>
          <EditorFrame
            key={edition}
            editorId="excalidraw"
            name="Excalidraw"
            url={url}
            visible={visible && !onWebsite}
            suspended={onWebsite}
            unified={false}
            appearance={undefined}
          />
        </div>
      )}
    </div>
  );
}
