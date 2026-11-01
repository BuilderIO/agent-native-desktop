export interface LocalMacSigningInput {
  readonly platform: string;
  readonly target: string;
  /** SHA-1 fingerprint of an installed public signing certificate; no private material. */
  readonly identity?: string;
  /** Existing release-signing mode is mutually exclusive with this local mode. */
  readonly signed: boolean;
}

export interface LocalMacSigningOptions {
  readonly identity: string;
  readonly forceCodeSigning: true;
  readonly notarize: false;
  readonly hardenedRuntime: true;
}

const CERTIFICATE_FINGERPRINT = /^[A-Fa-f0-9]{40}$/u;

/**
 * Resolve local Developer ID signing for an unpacked macOS app only.
 * The caller supplies electron-builder's `sign` wrapper separately. Local
 * signatures use the installed identity and never discover notarization keys.
 */
export function localMacSigningOptions(
  input: LocalMacSigningInput,
): LocalMacSigningOptions | undefined {
  if (input.identity === undefined) return undefined;
  if (input.platform !== "mac" || input.target !== "dir" || input.signed) {
    throw new TypeError("Local macOS signing is only available for unsigned macOS dir packaging.");
  }
  if (!CERTIFICATE_FINGERPRINT.test(input.identity)) {
    throw new TypeError(
      "Local macOS signing identity must be a 40-character certificate fingerprint.",
    );
  }
  return Object.freeze({
    identity: input.identity,
    forceCodeSigning: true,
    notarize: false,
    hardenedRuntime: true,
  });
}
