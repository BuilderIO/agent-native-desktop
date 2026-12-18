import { assert, describe, it } from "@effect/vitest";
import { afterEach, vi } from "vite-plus/test";

import { installUnavailablePasskeys } from "./PasskeysUnavailable.ts";

const install = () => {
  const nativeCreate = vi.fn(async () => "native-create");
  const nativeGet = vi.fn(async () => "native-get");
  class FakeCredentialsContainer {
    create() {
      return nativeCreate();
    }
    get() {
      return nativeGet();
    }
  }
  const FakePublicKeyCredential = {
    isUserVerifyingPlatformAuthenticatorAvailable: async () => true,
    isConditionalMediationAvailable: async () => true,
    getClientCapabilities: async () => ({
      passkeyPlatformAuthenticator: true,
      hybridTransport: true,
      relatedOrigins: true,
    }),
  };
  vi.stubGlobal("CredentialsContainer", FakeCredentialsContainer);
  vi.stubGlobal("PublicKeyCredential", FakePublicKeyCredential);
  // The page receives the function's source text alone.
  new Function(`(${installUnavailablePasskeys.toString()})()`)();
  return {
    nativeCreate,
    nativeGet,
    credentials: new FakeCredentialsContainer() as unknown as CredentialsContainer,
    PublicKeyCredential: FakePublicKeyCredential as unknown as typeof PublicKeyCredential,
  };
};

const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => assert.fail("expected the ceremony to fail"),
    (error: unknown) => error,
  );

describe("installUnavailablePasskeys", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fails a passkey sign-in at once so the site can offer another way", async () => {
    const { credentials, nativeGet } = install();

    const error = await rejection(
      credentials.get({ publicKey: { challenge: new Uint8Array([1]), timeout: 300_000 } }),
    );

    assert.instanceOf(error, DOMException);
    assert.strictEqual((error as DOMException).name, "NotAllowedError");
    assert.strictEqual(nativeGet.mock.calls.length, 0);
  });

  it("fails passkey creation the same way", async () => {
    const { credentials, nativeCreate } = install();

    const error = await rejection(
      credentials.create({
        publicKey: {
          challenge: new Uint8Array([1]),
          rp: { name: "Example" },
          user: { id: new Uint8Array([2]), name: "alice", displayName: "Alice" },
          pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        },
      }),
    );

    assert.strictEqual((error as DOMException).name, "NotAllowedError");
    assert.strictEqual(nativeCreate.mock.calls.length, 0);
  });

  it("reports an aborted request with the page's own reason", async () => {
    const { credentials } = install();
    const controller = new AbortController();
    const reason = new Error("navigated away");
    controller.abort(reason);

    const error = await rejection(
      credentials.get({ publicKey: { challenge: new Uint8Array([1]) }, signal: controller.signal }),
    );

    assert.strictEqual(error, reason);
  });

  it("leaves autofill requests and other credential types to the browser", async () => {
    const { credentials, nativeGet, nativeCreate } = install();

    assert.strictEqual(
      await credentials.get({
        publicKey: { challenge: new Uint8Array([1]) },
        mediation: "conditional",
      }),
      "native-get" as unknown as Credential,
    );
    assert.strictEqual(
      await credentials.get({ password: true } as CredentialRequestOptions),
      "native-get" as unknown as Credential,
    );
    assert.strictEqual(
      await credentials.create({
        password: { id: "a", password: "b" },
      } as CredentialCreationOptions),
      "native-create" as unknown as Credential,
    );
    assert.strictEqual(nativeGet.mock.calls.length, 2);
    assert.strictEqual(nativeCreate.mock.calls.length, 1);
  });

  it("tells sites there is no passkey authenticator", async () => {
    const { PublicKeyCredential } = install();

    assert.isFalse(await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
    assert.isFalse(await PublicKeyCredential.isConditionalMediationAvailable());
    assert.deepStrictEqual(await PublicKeyCredential.getClientCapabilities(), {
      passkeyPlatformAuthenticator: false,
      hybridTransport: false,
      relatedOrigins: true,
      conditionalCreate: false,
      conditionalGet: false,
      userVerifyingPlatformAuthenticator: false,
    });
  });
});
