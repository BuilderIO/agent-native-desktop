// @effect-diagnostics nodeBuiltinImport:off -- Pure argv parsing at the main-process boundary.
/** The immutable lease commitment the QA launcher hands the desktop main process. */
export const BUILDER_AUTH_LEASE_ID_FLAG = "--agent-native-builder-auth-lease-id=";
const LEASE_ID = /^[A-Za-z0-9_-]{8,128}$/;

export type BuilderAuthLeaseCommitment = Readonly<{ leaseId: string }>;

function isBuilderAuthLeaseId(value: unknown): value is string {
  return typeof value === "string" && LEASE_ID.test(value);
}

export function builderAuthLeaseId(argv: readonly string[]): string | undefined {
  const matches = argv.filter((argument) => argument.startsWith(BUILDER_AUTH_LEASE_ID_FLAG));
  if (matches.length !== 1) return undefined;
  const leaseId = matches[0]!.slice(BUILDER_AUTH_LEASE_ID_FLAG.length);
  return isBuilderAuthLeaseId(leaseId) ? leaseId : undefined;
}

export function builderAuthLeaseCommitment(
  argv: readonly string[],
): BuilderAuthLeaseCommitment | undefined {
  const leaseId = builderAuthLeaseId(argv);
  return leaseId === undefined ? undefined : Object.freeze({ leaseId });
}
