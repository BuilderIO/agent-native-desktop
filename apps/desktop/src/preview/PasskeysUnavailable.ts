/**
 * Runs in the page's own world of a session with no macOS passkey authenticator, where Chromium
 * never settles a modal ceremony, not even at its timeout. Failing it at once lets a site such as
 * Google offer another way to sign in. `executeInMainWorld` sends this function's source text
 * alone, so it must not reference anything outside its body.
 */
export function installUnavailablePasskeys() {
  if (typeof CredentialsContainer === "undefined" || typeof PublicKeyCredential === "undefined") {
    return;
  }
  const unavailable = (signal: AbortSignal | null | undefined) =>
    Promise.reject(
      signal?.aborted
        ? (signal.reason ?? new DOMException("The operation was aborted.", "AbortError"))
        : new DOMException(
            "The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#sctn-privacy-considerations-client.",
            "NotAllowedError",
          ),
    );
  const container = CredentialsContainer.prototype;
  const nativeCreate = container.create;
  const nativeGet = container.get;
  const define = (target: object, key: string, value: unknown) =>
    Object.defineProperty(target, key, { value, configurable: true, writable: true });

  // Conditional requests stay native: a browser keeps them pending until the page aborts them.
  define(
    container,
    "create",
    function create(
      this: CredentialsContainer,
      options?: CredentialCreationOptions & { readonly mediation?: CredentialMediationRequirement },
    ) {
      return options?.publicKey && options.mediation !== "conditional"
        ? unavailable(options.signal)
        : Reflect.apply(nativeCreate, this, [options]);
    },
  );
  define(
    container,
    "get",
    function get(this: CredentialsContainer, options?: CredentialRequestOptions) {
      return options?.publicKey && options.mediation !== "conditional"
        ? unavailable(options.signal)
        : Reflect.apply(nativeGet, this, [options]);
    },
  );

  define(PublicKeyCredential, "isUserVerifyingPlatformAuthenticatorAvailable", async () => false);
  define(PublicKeyCredential, "isConditionalMediationAvailable", async () => false);
  const nativeCapabilities = PublicKeyCredential.getClientCapabilities;
  if (typeof nativeCapabilities === "function") {
    define(PublicKeyCredential, "getClientCapabilities", async () => ({
      ...(await Reflect.apply(nativeCapabilities, PublicKeyCredential, [])),
      conditionalCreate: false,
      conditionalGet: false,
      hybridTransport: false,
      passkeyPlatformAuthenticator: false,
      userVerifyingPlatformAuthenticator: false,
    }));
  }
}
