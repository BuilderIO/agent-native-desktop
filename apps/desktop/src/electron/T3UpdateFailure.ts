// oxlint-disable effecttsgo/global-console -- Electron main process diagnostic log outside Effect runtime.
const generic = "Check your connection and save your changes, then try again.";

// Messages the T3 update path writes itself are already plain English. Anything else
// (git, build tools, the network) can carry raw output, so it is logged but not shown.
const plain = [
  /^Discard or save your draft/,
  /^Finish your (current )?changes/,
  /^Could not merge saved changes/,
  /^The update changed during setup/,
  /^The saved edition changed during the update/,
  /^Update T3 before/,
  /^Confirm T3 setup/,
  /^The managed T3 workspace is missing/,
  /^Reopen T3 to use your updated edition/,
  /^Could not (open|update|sync) /,
];

export function describeT3UpdateFailure(error: unknown, fallback?: string): string {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (plain.some((pattern) => pattern.test(message))) return message;
  if (fallback && plain.some((pattern) => pattern.test(fallback))) return fallback;
  return generic;
}

export function logT3UpdateFailure(error: unknown) {
  console.error("[t3-update] Could not update T3", error);
}
