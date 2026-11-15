import { createApprovalRefreshKey as createSharedApprovalRefreshKey } from "@t3tools/client-runtime/app-action-approval";
import type { TimelineEntry } from "../../session-logic";

export { appCallRefreshKey } from "@t3tools/client-runtime/app-action-approval";

export const createApprovalRefreshKey = () =>
  createSharedApprovalRefreshKey((entry: TimelineEntry) => ({
    id: entry.id,
    entry: entry.kind === "work" ? entry.entry : undefined,
  }));
