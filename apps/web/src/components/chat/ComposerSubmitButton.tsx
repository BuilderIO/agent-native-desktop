import type { ComponentProps } from "react";
import { cn } from "~/lib/utils";

export function ComposerSubmitButton({
  backdrop,
  sharedPill,
  children,
  ...props
}: Omit<ComponentProps<"button">, "className"> & { backdrop?: boolean; sharedPill?: boolean }) {
  return (
    <button
      type="submit"
      className={
        sharedPill
          ? "relative flex h-9 w-9 items-center justify-center rounded-full text-current outline-none transition-colors duration-150 enabled:cursor-pointer enabled:hover:bg-white/16 focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50 sm:h-8 sm:w-8 [&_svg]:pointer-events-none"
          : cn(
              "relative isolate flex h-9 w-9 items-center justify-center overflow-hidden rounded-full shadow-xs transition-all duration-150 enabled:cursor-pointer enabled:inset-shadow-control-highlight hover:scale-105 active:inset-shadow-control-pressed active:shadow-none disabled:pointer-events-none disabled:shadow-none disabled:hover:scale-100 sm:h-8 sm:w-8 [&_svg]:pointer-events-none",
              backdrop
                ? "bg-transparent text-white enabled:shadow-black/24 enabled:hover:brightness-110 disabled:opacity-64"
                : "bg-message-action text-message-action-foreground enabled:shadow-message-action/24 hover:bg-message-action-hover disabled:bg-foreground/12 disabled:text-muted-foreground",
            )
      }
      {...props}
    >
      {children}
    </button>
  );
}

export function ComposerSubmitIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path
        d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
