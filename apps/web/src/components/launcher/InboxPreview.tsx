import { StoreHighlights } from "./StoreHighlights";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, InboxIcon, PanelLeftIcon } from "lucide-react";
import { ModScreenshot } from "./ModScreenshot";
import { Dialog, DialogClose, DialogPopup, DialogTitle, DialogTrigger } from "../ui/dialog";
import { Button } from "../ui/button";
import { galleryImages } from "./StoreGallery";
import { descriptionFor } from "./storeDescriptions";
import styles from "./launcher-art.module.css";

export function InboxPreview({
  kind,
  installed,
  onSelect,
  onDetail,
}: {
  kind: "inbox" | "sidebar";
  installed: boolean;
  onSelect: () => void;
  onDetail?: () => void;
}) {
  const gt = useGT();
  const sidebar = kind === "sidebar";
  const Icon = sidebar ? PanelLeftIcon : InboxIcon;
  const title = sidebar ? gt("Blocked chats") : gt("Needs you");
  const frame = galleryImages("needs-you")?.[1];
  const card = (
    <button type="button" className={styles.modCover} data-mod={kind} onClick={onDetail}>
      <span className="flex items-center gap-1.5 text-xs font-semibold">
        <Icon className="size-4" /> T3
      </span>
      <span className="mt-2 text-2xl font-bold tracking-tight">{title}</span>
      <span className="mt-1 text-sm">{sidebar ? gt("Below Search") : gt("Beside Settings")}</span>
      <span className="mt-6 flex items-center text-xs font-semibold">
        <T>View mod</T>
        <ChevronRightIcon className="size-4" />
      </span>
      <span className={styles.modScreen}>
        {frame && (
          <svg
            aria-hidden="true"
            viewBox={sidebar ? "0 92 512 320" : "0 1460 512 248"}
            className="w-full overflow-hidden rounded-xl shadow-xl"
          >
            <image href={frame} width="2920" height="1708" />
          </svg>
        )}
      </span>
    </button>
  );
  if (onDetail) return <div className="min-w-0 py-3">{card}</div>;
  return (
    <div className="min-w-0 py-3">
      <Dialog>
        <DialogTrigger render={card} />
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
            <ModScreenshot id={kind} name={title} />
            <div>
              <p className="max-w-3xl text-base leading-relaxed">{descriptionFor(kind)}</p>
              <StoreHighlights id={kind} />
            </div>
          </div>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
