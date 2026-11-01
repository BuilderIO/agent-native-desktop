import type * as NodeStream from "node:stream";
import type { HostSession, Result } from "../host/transport.ts";
import { NativeMessageReader, writeNativeMessage } from "./stdio.ts";

type NativeRequest =
  | { id: string; op: "begin" }
  | { id: string; op: "accept"; nonce: string; chatPath: string; expiresAt: number }
  | { id: string; op: "inventory"; apps: unknown };
type NativeHostOptions<I> = Readonly<{
  configuredVerifiedExtensionId?: string;
  /** Checks this executable and its private bootstrap against the desktop's ownership record. */
  verifyHostOwnership(origin: string): Promise<boolean>;
  /** Invocation selection is closed over host state; Chrome arguments never select a run. */
  selectHostInvocation(): Promise<I | null>;
  createSession(invocation: I, exactOrigin: string): Promise<Result<HostSession<I>>>;
  input: NodeStream.Readable;
  output: NodeStream.Writable;
  suppliedOrigin?: string;
}>;

const extensionIdPattern = /^[a-p]{32}$/;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
function parseRequest(value: unknown): NativeRequest | null {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    value.id.length > 128 ||
    typeof value.op !== "string"
  )
    return null;
  if (value.op === "begin") return { id: value.id, op: "begin" };
  if (
    value.op === "accept" &&
    typeof value.nonce === "string" &&
    typeof value.chatPath === "string" &&
    typeof value.expiresAt === "number"
  )
    return {
      id: value.id,
      op: "accept",
      nonce: value.nonce,
      chatPath: value.chatPath,
      expiresAt: value.expiresAt,
    };
  if (value.op === "inventory" && Array.isArray(value.apps))
    return { id: value.id, op: "inventory", apps: value.apps };
  return null;
}

/** Chrome native-messaging entry. Missing verified installation/bootstrap stays unavailable. */
export async function runNativeHost<I>(options: NativeHostOptions<I>): Promise<Result<void>> {
  const id = options.configuredVerifiedExtensionId;
  const supplied = options.suppliedOrigin;
  if (
    !id ||
    !extensionIdPattern.test(id) ||
    (supplied !== `chrome-extension://${id}` && supplied !== `chrome-extension://${id}/`) ||
    !(await options.verifyHostOwnership(`chrome-extension://${id}/`))
  )
    return { status: "unavailable" };
  const invocation = await options.selectHostInvocation();
  if (invocation === null) return { status: "unavailable" };
  const sessionResult = await options.createSession(invocation, `chrome-extension://${id}/`);
  if (sessionResult.status !== "ok") return sessionResult;
  const session = sessionResult.value;
  const reader = new NativeMessageReader(options.input);
  const disconnected = reader
    .terminated()
    .then((error) => ({ disconnected: true as const, error }));
  try {
    for (;;) {
      const next = await reader.read();
      if (next.kind === "eof") break;
      const raw = next.value;
      const request = parseRequest(raw);
      if (!request) {
        await writeNativeMessage(options.output, {
          id: isRecord(raw) && typeof raw.id === "string" ? raw.id : "",
          status: "invalid",
        });
        continue;
      }
      const scope = session.scope();
      let result: Result<unknown>;
      const operation =
        request.op === "begin"
          ? session.begin()
          : request.op === "accept"
            ? session.accept(request.nonce, request.chatPath, request.expiresAt)
            : session.inventory(request.apps);
      const completed = await Promise.race([
        operation.then((value) => ({ disconnected: false as const, value })),
        disconnected,
      ]);
      if (completed.disconnected)
        return completed.error ? { status: "unavailable" } : { status: "revoked" };
      result = completed.value;
      if (
        session.scope().target !== scope.target ||
        JSON.stringify(session.scope().context) !== JSON.stringify(scope.context)
      ) {
        session.close();
        return { status: "revoked" };
      }
      await writeNativeMessage(options.output, {
        id: request.id,
        status: result.status,
        ...(result.status === "ok" ? { value: result.value } : {}),
      });
    }
    return { status: "ok", value: undefined };
  } catch {
    return { status: "unavailable" };
  } finally {
    reader.dispose();
    session.close();
  }
}

/** Entry factory for a packaged native host; platform installer supplies no identity or secrets. */
export function createNativeHostEntry<I>(
  dependencies: Omit<NativeHostOptions<I>, "input" | "output" | "suppliedOrigin">,
) {
  return (input: NodeStream.Readable, output: NodeStream.Writable, suppliedOrigin?: string) =>
    runNativeHost({ ...dependencies, input, output, suppliedOrigin });
}

/** Node executable entry: Chrome supplies the extension origin as argv[2]. */
export async function launchNativeHost<I>(
  dependencies: Omit<NativeHostOptions<I>, "input" | "output" | "suppliedOrigin">,
): Promise<Result<void>> {
  return runNativeHost({
    ...dependencies,
    input: process.stdin,
    output: process.stdout,
    suppliedOrigin: process.argv[2],
  });
}
