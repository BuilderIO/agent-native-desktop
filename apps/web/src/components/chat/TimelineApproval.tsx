import type { ComponentProps, ReactNode } from "react";
import { WorkLogRow } from "./WorkLog";

export function TimelineApprovalRow(props: ComponentProps<typeof WorkLogRow>) {
  return <WorkLogRow {...props} wrapLabel />;
}

export function TimelineApprovalBody({ children }: { children: ReactNode }) {
  return <div className="ms-7.5 flex min-w-0 flex-col gap-1 pb-1 text-xs">{children}</div>;
}

export function TimelineApprovalSecondary({ children }: { children: ReactNode }) {
  return <span className="text-muted-foreground select-text wrap-anywhere">{children}</span>;
}

export function TimelineApprovalTitle({ children, className, ...props }: ComponentProps<"span">) {
  return (
    <span
      {...props}
      className={
        className
          ? `text-sm leading-relaxed text-foreground ${className}`
          : "text-sm leading-relaxed text-foreground"
      }
    >
      {children}
    </span>
  );
}
