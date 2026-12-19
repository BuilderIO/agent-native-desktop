import type {
  ComposerImageAttachment,
  PersistedComposerImageAttachment,
} from "../../composerDraftStore";
import { readFileAsDataUrl } from "../../lib/imageCompression";

// Intake and a mounted (or returning) composer can request the same read.
const pendingReads = new WeakMap<ComposerImageAttachment, Promise<string>>();

export async function serializeComposerImages(
  images: ReadonlyArray<ComposerImageAttachment>,
  persistedAttachments: ReadonlyArray<PersistedComposerImageAttachment>,
): Promise<PersistedComposerImageAttachment[]> {
  const existingPersistedById = new Map(
    persistedAttachments.map((attachment) => [attachment.id, attachment]),
  );
  const started: ComposerImageAttachment[] = [];
  function readImage(image: ComposerImageAttachment) {
    const pending = pendingReads.get(image);
    if (pending) return pending;
    const read = readFileAsDataUrl(image.file);
    pendingReads.set(image, read);
    started.push(image);
    return read;
  }
  const staged = await Promise.all(
    images.map(async (image) => {
      try {
        const dataUrl = existingPersistedById.get(image.id)?.dataUrl ?? (await readImage(image));
        return {
          id: image.id,
          name: image.name,
          mimeType: image.mimeType,
          sizeBytes: image.sizeBytes,
          dataUrl,
          ...(image.source ? { source: image.source } : {}),
        };
      } catch {
        return existingPersistedById.get(image.id);
      }
    }),
  );
  for (const image of started) pendingReads.delete(image);
  return staged.filter((attachment) => attachment !== undefined);
}
