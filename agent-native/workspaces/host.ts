import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import type { AtomicStorage, Connection, Identity, IdentitySource, Result } from "./service.ts";

/** The path is selected by the main process, never by a renderer. */
export function privateFileStorage(file: string): AtomicStorage {
  return {
    async load() {
      try {
        return await NodeFSP.readFile(file, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    async replace(value) {
      const dir = NodePath.dirname(file);
      await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
      const temp = NodePath.join(dir, `.${NodePath.basename(file)}.${NodeCrypto.randomUUID()}.tmp`);
      let handle: NodeFSP.FileHandle | undefined;
      try {
        handle = await NodeFSP.open(temp, "wx", 0o600);
        await handle.writeFile(value, "utf8");
        await handle.sync();
        await handle.close();
        handle = undefined;
        await NodeFSP.rename(temp, file);
      } catch (error) {
        await handle?.close().catch(() => {});
        await NodeFSP.unlink(temp).catch(() => {});
        throw error;
      }
    },
  };
}

export type HostIdentityState =
  | { status: "authenticated"; identity: Identity }
  | { status: "unauthenticated" | "unavailable" };
export interface HostIdentityOwner {
  current(connection: Connection): HostIdentityState;
  subscribe(listener: () => void): () => void;
}
/** Owners are explicitly selected by registered connection kind; neither is a fallback. */
export function hostIdentitySource(owners: {
  hosted: HostIdentityOwner;
  localPrivate: HostIdentityOwner;
}): IdentitySource {
  return {
    current(connection): Result<Identity> {
      const state = (connection.kind === "hosted" ? owners.hosted : owners.localPrivate).current(
        connection,
      );
      return state.status === "authenticated" ? { status: "ok", value: state.identity } : state;
    },
    subscribe(listener) {
      const a = owners.hosted.subscribe(listener);
      const b = owners.localPrivate.subscribe(listener);
      return () => {
        a();
        b();
      };
    },
  };
}
export const unavailableIdentityOwner: HostIdentityOwner = {
  current: () => ({ status: "unavailable" }),
  subscribe: () => () => {},
};
