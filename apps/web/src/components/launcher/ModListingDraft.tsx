import { postProcessEnvironmentTranscript } from "@t3tools/client-runtime/voice-input";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useGT } from "gt-react";
import { ImagePlusIcon, BotIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";

import { runEnvironmentSpeech } from "~/speech/runEnvironmentSpeech";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentScope, usePreparedConnection } from "~/state/session";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import {
  applyDraft,
  buildListingPrompt,
  LISTING_CAPS,
  LISTING_IMAGE_TYPES,
  listingImageBytes,
  type ModListing,
  type ModListingScreenshot,
  parseListingDraft,
  sanitizeListing,
} from "./submitListing";

const EXTRA_DRAFT_KEYS = ["icon", "whatsChanged", "howToTry"] as const;

/** Re-encodes an oversize image smaller until it fits the cap, or null when it cannot. */
async function shrinkToFit(file: File): Promise<File | null> {
  try {
    const bitmap = await createImageBitmap(file);
    for (const width of [1280, 960, 640]) {
      const scale = Math.min(1, width / bitmap.width);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.8, 0.6, 0.4]) {
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, "image/webp", quality),
        );
        if (blob && blob.type === "image/webp" && blob.size <= LISTING_CAPS.screenshotBytes)
          return new File([blob], "screenshot.webp", { type: "image/webp" });
      }
    }
  } catch {
    // Falls through to the size message.
  }
  return null;
}

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/**
 * Optional listing helper for a mod submission. The agent only drafts after an explicit click and
 * only from the change the author is already submitting; screenshots are files the author picks.
 * `compact` shows just the draft button, for forms that have no place for icon, tags or images.
 */
export function ModListingDraft(props: {
  value: ModListing;
  onChange: (next: ModListing) => void;
  patch: string;
  compact?: boolean;
}) {
  const gt = useGT();
  const { value, onChange, patch, compact } = props;
  const environmentId = usePrimaryEnvironmentId();
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const canDraft = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [drafting, setDrafting] = useState(false);
  const [message, setMessage] = useState("");
  const [tagsText, setTagsText] = useState(value.tags.join(", "));
  const fileInput = useRef<HTMLInputElement>(null);
  const ready = canDraft && prepared !== null && patch.trim().length > 0;

  const draft = async () => {
    if (!prepared || drafting) return;
    setDrafting(true);
    setMessage("");
    const { instructions, transcript } = buildListingPrompt(patch, value);
    const result = await runEnvironmentSpeech(
      postProcessEnvironmentTranscript(
        prepared,
        transcript,
        { text: "", selection: { start: 0, end: 0 } },
        {
          speechCustomWords: [],
          speechPostProcessingPrompt: { mode: "custom", customInstructions: instructions },
        },
        () => true,
      ),
    ).catch(() => null);
    setDrafting(false);
    if (!result) {
      setMessage(gt("The agent could not draft this. Write it yourself or try again."));
      return;
    }
    const parsed = parseListingDraft(result.text);
    if (!parsed) {
      setMessage(gt("The agent's draft was not usable. Write it yourself or try again."));
      return;
    }
    const next = applyDraft(value, parsed);
    setTagsText(next.tags.join(", "));
    onChange(next);
  };

  const addScreenshots = async (files: FileList | null) => {
    if (!files) return;
    const added: ModListingScreenshot[] = [];
    let problem = "";
    for (const picked of Array.from(files)) {
      if (value.screenshots.length + added.length >= LISTING_CAPS.screenshots) {
        problem = gt("Up to {count} screenshots.", { count: LISTING_CAPS.screenshots });
        break;
      }
      let file: File | null = picked;
      let verdict = listingImageBytes(picked);
      if (verdict === "size") {
        file = await shrinkToFit(picked);
        verdict = file ? "ok" : "size";
      }
      if (!file || verdict !== "ok") {
        problem =
          verdict === "type"
            ? gt("Screenshots must be PNG, JPEG or WebP.")
            : gt("That screenshot is too large to fit. Try a smaller one.");
        continue;
      }
      try {
        const dataUrl = await readDataUrl(file);
        if (value.screenshots.some((shot) => shot.dataUrl === dataUrl)) continue;
        added.push({
          dataUrl,
          mimeType: file.type as ModListingScreenshot["mimeType"],
          byteLength: file.size,
          caption: "",
        });
      } catch {
        problem = gt("That image could not be read.");
      }
    }
    setMessage(problem);
    if (added.length > 0)
      onChange(sanitizeListing({ ...value, screenshots: [...value.screenshots, ...added] }));
    if (fileInput.current) fileInput.current.value = "";
  };

  const setExtra = (key: (typeof EXTRA_DRAFT_KEYS)[number], text: string) =>
    onChange({ ...value, extras: { ...value.extras, [key]: text } });

  const draftRow = (
    <div className="flex items-center gap-2">
      <Button
        size="sm"
        variant="outline"
        disabled={!ready || drafting}
        onClick={() => void draft()}
      >
        <BotIcon />
        {drafting ? gt("Drafting...") : gt("Draft with agent")}
      </Button>
      {message ? (
        <p className="text-xs text-muted-foreground" role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
  if (compact) return draftRow;

  return (
    <div className="space-y-3">
      {draftRow}
      <div className="grid grid-cols-[4.5rem_1fr] gap-3">
        <label className="block space-y-1.5">
          <span className="text-xs font-medium">{gt("Icon")}</span>
          <Input
            value={value.extras.icon ?? ""}
            onChange={(event) => setExtra("icon", event.target.value)}
            maxLength={LISTING_CAPS.icon}
            placeholder="🎨"
          />
        </label>
        <label className="block space-y-1.5">
          <span className="text-xs font-medium">{gt("Tags")}</span>
          <Input
            value={tagsText}
            onChange={(event) => {
              setTagsText(event.target.value);
              onChange({
                ...value,
                tags: sanitizeListing({ tags: event.target.value.split(",") }).tags,
              });
            }}
            placeholder={gt("layout, density")}
          />
        </label>
      </div>
      <label className="block space-y-1.5">
        <span className="text-xs font-medium">{gt("What changed")}</span>
        <Textarea
          value={value.extras.whatsChanged ?? ""}
          onChange={(event) => setExtra("whatsChanged", event.target.value)}
          rows={2}
          maxLength={LISTING_CAPS.whatsChanged}
        />
      </label>
      <label className="block space-y-1.5">
        <span className="text-xs font-medium">{gt("How to try it")}</span>
        <Textarea
          value={value.extras.howToTry ?? ""}
          onChange={(event) => setExtra("howToTry", event.target.value)}
          rows={2}
          maxLength={LISTING_CAPS.howToTry}
        />
      </label>
      <div className="space-y-1.5">
        <span className="text-xs font-medium">{gt("Screenshots")}</span>
        <p className="text-xs text-muted-foreground">
          {gt(
            "Pick up to {count} images that show the change, {kb} KB each. Nothing is captured for you.",
            {
              count: LISTING_CAPS.screenshots,
              kb: Math.round(LISTING_CAPS.screenshotBytes / 1000),
            },
          )}
        </p>
        {value.screenshots.length > 0 ? (
          <ul className="space-y-2">
            {value.screenshots.map((shot) => (
              <li key={shot.dataUrl} className="flex items-center gap-2">
                <img
                  src={shot.dataUrl}
                  alt={shot.caption || gt("Screenshot")}
                  className="h-12 w-16 shrink-0 rounded-md border object-cover"
                />
                <Input
                  value={shot.caption}
                  onChange={(event) =>
                    onChange({
                      ...value,
                      screenshots: value.screenshots.map((other) =>
                        other === shot
                          ? { ...other, caption: event.target.value.slice(0, LISTING_CAPS.caption) }
                          : other,
                      ),
                    })
                  }
                  maxLength={LISTING_CAPS.caption}
                  placeholder={gt("Caption")}
                  aria-label={gt("Caption")}
                />
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={gt("Remove screenshot")}
                  onClick={() =>
                    onChange({
                      ...value,
                      screenshots: value.screenshots.filter((other) => other !== shot),
                    })
                  }
                >
                  <XIcon />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <input
          ref={fileInput}
          type="file"
          hidden
          multiple
          accept={LISTING_IMAGE_TYPES.join(",")}
          onChange={(event) => void addScreenshots(event.target.files)}
        />
        <Button
          size="sm"
          variant="outline"
          disabled={value.screenshots.length >= LISTING_CAPS.screenshots}
          onClick={() => fileInput.current?.click()}
        >
          <ImagePlusIcon />
          {gt("Add screenshot")}
        </Button>
      </div>
    </div>
  );
}
