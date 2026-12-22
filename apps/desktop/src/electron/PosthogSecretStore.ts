// oxlint-disable effecttsgo/node-builtin-import -- Keeps one OS-encrypted file next to the launcher packages.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { PosthogSecretStore } from "./PosthogAuth.ts";

export interface PosthogCipher {
  readonly available: () => Promise<boolean>;
  readonly encrypt: (value: string) => Promise<Uint8Array>;
  readonly decrypt: (value: Uint8Array) => Promise<string>;
}

// The refresh token is written only when the OS can encrypt it. Without that, the sign-in lasts
// until the app quits instead of leaving a readable token on disk.
export function createPosthogSecretStore(
  directory: string,
  cipher: PosthogCipher | undefined,
): PosthogSecretStore {
  const file = NodePath.join(directory, "posthog-oauth.bin");
  let usable = false;
  return {
    get persistent() {
      return usable;
    },
    async load() {
      usable = !!cipher && (await cipher.available().catch(() => false));
      if (!cipher || !usable) return null;
      const bytes = await NodeFSP.readFile(file).catch(() => null);
      return bytes ? await cipher.decrypt(bytes).catch(() => null) : null;
    },
    async save(value) {
      if (!cipher || !usable) return;
      await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true, mode: 0o700 });
      const temporary = `${file}.${process.pid}.${NodeCrypto.randomUUID()}.tmp`;
      await NodeFSP.writeFile(temporary, await cipher.encrypt(value), { mode: 0o600 });
      await NodeFSP.rename(temporary, file);
    },
    async clear() {
      await NodeFSP.rm(file, { force: true });
    },
  };
}
