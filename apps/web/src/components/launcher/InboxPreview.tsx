import { StoreHighlights } from "./StoreHighlights";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, InboxIcon, PanelLeftIcon } from "lucide-react";
import { useState } from "react";
import { Dialog, DialogClose, DialogPopup, DialogTitle, DialogTrigger } from "../ui/dialog";
import { Button } from "../ui/button";
import { galleryImages } from "./StoreGallery";
import { descriptionFor } from "./storeDescriptions";
import styles from "./launcher-art.module.css";

// Full captures from the same reviewed stack. Coordinates are in guest pixels.
function CloseUp({ step }: { step: "stock" | "sidebar" | "footer" | "inbox" | "answered" }) {
  const frames = galleryImages("needs-you")!;
  const crop = {
    stock: [0, "0 92 512 320"],
    sidebar: [1, "0 92 512 320"],
    footer: [1, "0 1460 512 248"],
    inbox: [0, "948 535 1024 638"],
    answered: [2, "948 658 1024 392"],
  } as const;
  const [index, viewBox] = crop[step];
  return (
    <svg
      aria-hidden="true"
      viewBox={viewBox}
      className="w-full overflow-hidden rounded-xl shadow-xl"
    >
      <image
        href={step === "stock" ? galleryImages("sidebar")?.[0] : frames[index]}
        width={step === "stock" ? 2200 : 2920}
        height="1708"
      />
      {step === "footer" ? (
        <g
          transform="translate(0 1460)"
          fill="none"
          stroke="currentColor"
          className={styles.annotation}
          strokeWidth="4"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="126" cy="194" r="40" />
          <path d="M276 31Q184 19 144 141m-7-26 7 26 25-14" />
        </g>
      ) : null}
    </svg>
  );
}

export function InboxPreview({
  kind,
  installed,
  onSelect,
}: {
  kind: "inbox" | "sidebar";
  installed: boolean;
  onSelect: () => void;
}) {
  const gt = useGT();
  const sidebar = kind === "sidebar";
  const Icon = sidebar ? PanelLeftIcon : InboxIcon;
  const title = sidebar ? gt("Blocked chats") : gt("Needs you");
  const [full, setFull] = useState(false);
  const [zoom, setZoom] = useState<string | null>(null);
  const screenshots = galleryImages("needs-you")!;
  const fullImage =
    zoom === "stock"
      ? galleryImages("sidebar")?.[0]
      : zoom === "answered"
        ? screenshots[2]
        : sidebar || zoom === "footer"
          ? screenshots[1]
          : screenshots[0];
  const message = descriptionFor(kind);
  const steps = sidebar
    ? [
        { label: gt("Before"), step: "stock" as const },
        { label: gt("Below Search"), step: "sidebar" as const },
      ]
    : [
        { label: gt("Beside Settings"), step: "footer" as const },
        { label: gt("Two chats need your input"), step: "inbox" as const },
        { label: gt("One approval remains"), step: "answered" as const },
      ];
  return (
    <div className="min-w-0 py-3">
      <Dialog>
        <DialogTrigger
          onClick={() => {
            setFull(false);
            setZoom(null);
          }}
          render={<button type="button" className={styles.modCover} data-mod={kind} />}
        >
          <span className="flex items-center gap-1.5 text-xs font-semibold">
            <Icon className="size-4" /> T3
          </span>
          <span className="mt-2 text-2xl font-bold tracking-tight">{title}</span>
          <span className="mt-1 text-sm">
            {sidebar ? gt("Below Search") : gt("Beside Settings")}
          </span>
          <span className="mt-6 flex items-center text-xs font-semibold">
            <T>View mod</T>
            <ChevronRightIcon className="size-4" />
          </span>
          <span className={styles.modScreen}>
            <CloseUp step={sidebar ? "sidebar" : "footer"} />
          </span>
        </DialogTrigger>
        <DialogPopup className="w-full max-w-5xl overflow-y-auto scrollbar-gutter-both">
          <div className="flex flex-col gap-5 p-5 sm:p-6">
            <div className="flex flex-wrap items-center gap-3 pr-8">
              <span
                className={
                  sidebar
                    ? "rounded-xl bg-info/15 p-3 text-info"
                    : "rounded-xl bg-warning/15 p-3 text-warning"
                }
              >
                <Icon />
              </span>
              <div className="flex-1">
                <DialogTitle>{title}</DialogTitle>
                <p className="text-sm text-muted-foreground">T3</p>
              </div>
              <DialogClose render={<Button size="sm-pill" onClick={onSelect} />}>
                {installed ? gt("Installed") : gt("Review code")}
              </DialogClose>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
              <h3 className="font-semibold">{gt("Screenshots")}</h3>
              <Button
                size="sm"
                variant="outline"
                aria-pressed={full}
                onClick={() => {
                  setFull(!full);
                }}
              >
                {full ? gt("Zoom in") : gt("Show full window")}
              </Button>
            </div>
            {full ? (
              <img
                src={fullImage}
                alt={title}
                className="mx-auto max-h-[55vh] rounded-lg object-contain"
              />
            ) : (
              <div className={styles.steps} data-mod={kind}>
                {steps
                  .filter(({ step }) => !zoom || zoom === step)
                  .map(({ step, label }) => (
                    <button
                      type="button"
                      key={step}
                      className={styles.step}
                      data-step={step}
                      aria-pressed={zoom === step}
                      onClick={() => setZoom(zoom ? null : step)}
                    >
                      <span>{label}</span>
                      <span>
                        <CloseUp step={step} />
                      </span>
                    </button>
                  ))}
              </div>
            )}
            <div>
              <p className="max-w-3xl text-base leading-relaxed">{message}</p>
              <StoreHighlights id={kind} />
            </div>
          </div>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
