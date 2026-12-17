import { useGT } from "gt-react";
import { ModCard } from "./ModCard";
import { ModScreenshot } from "./ModScreenshot";

const id = "photocraft-comments";

export function useCommentPreview() {
  const gt = useGT();
  const title = gt("Layer comments");
  const summary = gt(
    "Open Layers → Layer comments to leave a note on the selected layer. Comments last for this session.",
  );
  return { title, id, summary };
}

export function CommentPreview({ sidebar = false }: { sidebar?: boolean }) {
  const gt = useGT();
  const { title, summary } = useCommentPreview();
  return (
    <ModCard
      name={title}
      summary={summary}
      sidebar={sidebar}
      appId="photocraft"
      promoId={id}
      action={null}
      fallbackGallery={<ModScreenshot id={id} name={title} />}
    >
      <p className="text-sm text-muted-foreground">
        {gt("An @agent reply requires a ready provider.")}
      </p>
    </ModCard>
  );
}
