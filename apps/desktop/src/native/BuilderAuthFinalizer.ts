/** Ordered owned-resource cleanup, including exception paths. Never clears a failure report. */
export async function disposeBuilderAuthResources(input: {
  readonly host?: {
    close(): void;
    builderAuthCleanup(): Promise<{ readonly failed: readonly string[] }>;
  };
  readonly launcher?: { close(): void };
}): Promise<void> {
  let failed = false;
  try {
    input.host?.close();
  } catch {
    failed = true;
  }
  try {
    const report = await input.host?.builderAuthCleanup();
    if (report && report.failed.length > 0) failed = true;
  } catch {
    failed = true;
  } finally {
    try {
      input.launcher?.close();
    } catch {
      failed = true;
    }
  }
  if (failed) throw new Error("QA_BACKGROUND_AUTH_CLEANUP_FAILED");
}
