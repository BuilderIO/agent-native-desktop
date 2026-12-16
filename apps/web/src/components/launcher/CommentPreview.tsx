import { useGT } from "gt-react";
import { ModCard } from "./ModCard";
import { ModScreenshot } from "./ModScreenshot";

export function useCommentPreview(photo: boolean) {
  const gt = useGT();
  const title = photo ? gt("Layer comments") : gt("Comment tool");
  const id = photo ? "photocraft-comments" : "figcraft-comments";
  const summary = photo
    ? gt(
        "Open Layers → Layer comments to leave a note on the selected layer. Comments last for this session.",
      )
    : gt("Choose Comment in the toolbar, then click the canvas to start a thread there.");
  return { title, id, summary };
}

export function CommentPreview({ photo }: { photo: boolean }) {
  const gt = useGT();
  const { title, id, summary } = useCommentPreview(photo);
  return (
    <ModCard
      name={title}
      summary={summary}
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
