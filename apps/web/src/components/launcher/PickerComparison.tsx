import { useGT } from "gt-react";
import { MessageSquareTextIcon, MousePointerClickIcon } from "lucide-react";
import browser from "./previews/picker-browser.webp";
import composer from "./previews/picker-composer.webp";

export function PickerStep({ before }: { before: boolean }) {
  const gt = useGT();
  const Icon = before ? MousePointerClickIcon : MessageSquareTextIcon;
  const label = before ? gt("Browser") : gt("Composer");
  return (
    <span className="grid min-w-0 gap-1.5 text-start">
      <span className="flex items-center gap-1.5 text-xs font-semibold">
        <Icon className="size-3.5" />
        {label}
      </span>
      <img
        src={before ? browser : composer}
        alt={before ? gt("Before") : gt("After")}
        width={before ? 810 : 760}
        height={before ? 192 : 180}
        className="w-full rounded-lg shadow-sm"
      />
    </span>
  );
}

export function PickerComparison() {
  return (
    <span className="@container block w-full">
      <span className="mx-auto grid max-w-96 gap-3 @2xl:max-w-3xl @2xl:grid-cols-2 @2xl:gap-5">
        <PickerStep before />
        <PickerStep before={false} />
      </span>
    </span>
  );
}
