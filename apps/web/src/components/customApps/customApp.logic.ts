import type { CustomAppRecord } from "@t3tools/contracts";

export function customAppUrl(prodUrl: string, record: CustomAppRecord | undefined): string {
  return record?.mode === "custom" && record.build.state === "success" ? record.url : prodUrl;
}

export function customAppMenuState(record: CustomAppRecord | undefined) {
  const missingReason = "Ask the AI to change this app to create one";
  const ready = record?.build.state === "success";
  return {
    status: !record
      ? "No custom version"
      : `My version · ${
          record.build.state === "pending"
            ? "building…"
            : record.build.state === "success"
              ? "live"
              : record.build.state === "failure"
                ? "build failed"
                : "not built"
        }`,
    customDisabledReason: !record
      ? missingReason
      : !ready
        ? "Wait for a successful custom build"
        : null,
    changesDisabledReason: !record
      ? missingReason
      : record.build.state === "pending"
        ? "Wait for the current build to finish"
        : null,
  };
}
