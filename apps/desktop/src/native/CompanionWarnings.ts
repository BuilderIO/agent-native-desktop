type Warning = "files-retained" | "remote-cleanup-unconfirmed";
/** Only fixed, non-sensitive child statuses reach the main-frame settings surface. */
export function createCompanionWarnings() {
  const warnings = new Set<Warning>();
  return {
    list: (): readonly Warning[] => [...warnings],
    interrupted() {
      warnings.add("files-retained");
      warnings.add("remote-cleanup-unconfirmed");
    },
    collect() {
      let pending = "";
      return (chunk: string) => {
        pending = (pending + chunk).slice(-4096);
        let end: number;
        while ((end = pending.indexOf("\n")) >= 0) {
          const line = pending.slice(0, end);
          pending = pending.slice(end + 1);
          if (
            line === "bridge capture stop unconfirmed; run files preserved" ||
            line === "bridge run preserved because capture stop is unconfirmed" ||
            line === "bridge run cleanup failed"
          )
            warnings.add("files-retained");
          if (
            line === "bridge remote recording cleanup unavailable" ||
            line === "bridge remote recording cleanup unconfirmed after uncertain creation"
          )
            warnings.add("remote-cleanup-unconfirmed");
        }
      };
    },
  };
}
export const companionWarnings = createCompanionWarnings();
