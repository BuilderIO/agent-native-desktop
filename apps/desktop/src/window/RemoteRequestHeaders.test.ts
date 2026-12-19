import { assert, describe, it } from "@effect/vitest";

import {
  createOpenDesignRequestGate,
  OPENDESIGN_FRAME_HEADER,
} from "../electron/OpenDesignRuntime.ts";
import {
  presentonRequestGate,
  PRESENTON_FRAME_HEADER,
  createPosthogRequestGate,
  POSTHOG_FRAME_HEADER,
} from "../electron/PosthogRequestGate.ts";
import {
  installMainWindowRemoteRequestHeaderPolicy,
  mainWindowRequestHeaders,
  stripDesktopOriginHeaders,
  type MainWindowRequestHeaderDetails,
  type MainWindowRequestHeaderPolicy,
} from "./RemoteRequestHeaders.ts";

const packagedPolicy: MainWindowRequestHeaderPolicy = {
  desktopOrigin: "t3code://app",
  mainWebContentsId: 42,
  clerkFrontendApiHostname: "clerk.t3.codes",
  isDevelopment: false,
};

const devPolicy: MainWindowRequestHeaderPolicy = {
  desktopOrigin: "t3code-dev://app",
  mainWebContentsId: 42,
  clerkFrontendApiHostname: "clerk.t3.codes",
  devServerOrigin: "http://devbox.internal:5733",
  isDevelopment: true,
};

describe("RemoteRequestHeaders", () => {
  it.each([
    "https://remote.example.com/.well-known/t3/environment",
    "http://127.0.0.1:8080/api/auth/bootstrap",
    "ws://127.0.0.1:8080/ws?ticket=abc",
    "wss://remote.example.com/ws?ticket=abc",
  ])("strips Origin and Sec-Fetch-* on outbound main-window %s requests", (url) => {
    const headers = stripDesktopOriginHeaders(packagedPolicy, {
      url,
      webContentsId: 42,
      frame: { parent: null },
      requestHeaders: {
        Origin: "t3code://app",
        "Sec-Fetch-Site": "cross-site",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Dest": "empty",
        "sec-fetch-user": "?1",
        Authorization: "Bearer secret",
        DPoP: "proof-jwt",
      },
    });

    assert.deepEqual(headers, {
      Authorization: "Bearer secret",
      DPoP: "proof-jwt",
    });
  });

  it("strips lowercase origin headers and allows null frames (WebSocket upgrades and workers)", () => {
    const headers = stripDesktopOriginHeaders(packagedPolicy, {
      url: "wss://remote.example.com/ws",
      webContentsId: 42,
      frame: null,
      requestHeaders: {
        origin: "t3code://app",
        "Sec-Fetch-Site": "cross-site",
        Upgrade: "websocket",
      },
    });

    assert.deepEqual(headers, {
      Upgrade: "websocket",
    });
  });

  it("preserves headers for Clerk frontend API requests", () => {
    for (const url of ["https://clerk.t3.codes/v1/client", "https://CLERK.T3.CODES./v1/client"]) {
      const headers = stripDesktopOriginHeaders(packagedPolicy, {
        url,
        webContentsId: 42,
        frame: { parent: null },
        requestHeaders: {
          Origin: "t3code://app",
          "Sec-Fetch-Site": "cross-site",
        },
      });
      assert.isUndefined(headers);
    }
  });

  it("keeps Origin only for exact HTTPS PostHog Cloud hosts, so replay config passes CORS", () => {
    const send = (url: string) =>
      mainWindowRequestHeaders(packagedPolicy, {
        url,
        webContentsId: 42,
        frame: { parent: null },
        requestHeaders: { Origin: "t3code://app", "Sec-Fetch-Mode": "cors" },
      });
    for (const url of [
      "https://us-assets.i.posthog.com/array/phc_test/config",
      "https://us.i.posthog.com/s/?ver=1",
      "https://EU.i.posthog.com./flags/",
    ]) {
      assert.isUndefined(send(url), url);
    }
    for (const url of [
      "http://us.i.posthog.com/s/",
      "https://us.i.posthog.com:8443/s/",
      "https://evil.us.i.posthog.com/s/",
      "https://us.i.posthog.com.evil.test/s/",
      "https://app.posthog.com/s/",
    ]) {
      assert.deepEqual(send(url), {}, url);
    }
  });

  it("preserves headers for dev loopback and exact devServerOrigin, while stripping other ports and remote hosts", () => {
    for (const url of [
      "http://localhost:3773/api/health",
      "http://app.localhost:3773/api/health",
      "http://127.0.0.1:3773/api/health",
      "http://[::1]:3773/api/health",
      "ws://127.0.0.1:3773/ws",
      "http://devbox.internal:5733/api/health",
      "ws://devbox.internal:5733/ws",
    ]) {
      assert.isUndefined(
        stripDesktopOriginHeaders(devPolicy, {
          url,
          webContentsId: 42,
          frame: { parent: null },
          requestHeaders: {
            Origin: "t3code-dev://app",
            "Sec-Fetch-Site": "cross-site",
          },
        }),
      );
    }

    for (const url of [
      "http://devbox.internal:8080/api/auth/bootstrap",
      "https://remote.example.com/api/auth/bootstrap",
    ]) {
      assert.deepEqual(
        stripDesktopOriginHeaders(devPolicy, {
          url,
          webContentsId: 42,
          frame: { parent: null },
          requestHeaders: {
            Origin: "t3code-dev://app",
            "Sec-Fetch-Site": "cross-site",
            "Content-Type": "application/json",
          },
        }),
        { "Content-Type": "application/json" },
      );
    }
  });

  it("never touches sandboxed iframes (Origin: null), subframes, or other webContents", () => {
    assert.isUndefined(
      stripDesktopOriginHeaders(packagedPolicy, {
        url: "https://remote.example.com/api/test",
        webContentsId: 42,
        frame: { parent: null },
        requestHeaders: {
          Origin: "null",
          "Sec-Fetch-Site": "cross-site",
        },
      }),
    );

    assert.isUndefined(
      stripDesktopOriginHeaders(packagedPolicy, {
        url: "https://remote.example.com/api/test",
        webContentsId: 42,
        frame: { parent: {} },
        requestHeaders: {
          Origin: "t3code://app",
          "Sec-Fetch-Site": "cross-site",
        },
      }),
    );

    assert.isUndefined(
      stripDesktopOriginHeaders(packagedPolicy, {
        url: "https://remote.example.com/api/test",
        webContentsId: 99,
        frame: { parent: null },
        requestHeaders: {
          Origin: "t3code://app",
          "Sec-Fetch-Site": "cross-site",
        },
      }),
    );

    assert.isUndefined(
      stripDesktopOriginHeaders(packagedPolicy, {
        url: "https://remote.example.com/api/test",
        webContentsId: undefined,
        frame: null,
        requestHeaders: {
          Origin: "t3code://app",
          "Sec-Fetch-Site": "cross-site",
        },
      }),
    );

    assert.isUndefined(
      stripDesktopOriginHeaders(packagedPolicy, {
        url: "https://remote.example.com/api/test",
        webContentsId: 42,
        frame: { parent: null },
        requestHeaders: {
          "Sec-Fetch-Site": "cross-site",
        },
      }),
    );
  });

  it("authorizes only the owning design or deck frame in the main window", () => {
    const openDesignGate = createOpenDesignRequestGate();
    const policy = { ...packagedPolicy, openDesignGate, presentonGate: presentonRequestGate };
    for (const [host, header] of [
      ["opendesign", OPENDESIGN_FRAME_HEADER],
      ["presenton", PRESENTON_FRAME_HEADER],
    ] as const) {
      const guest = "t3code://" + host + ".artcraft.invalid/";
      const url = guest + "api/projects";
      for (const [webContentsId, frameUrl, allowed] of [
        [42, guest, true],
        [43, guest, false],
        [42, "t3code://other.artcraft.invalid/", false],
      ] as const) {
        const headers = mainWindowRequestHeaders(policy, {
          url,
          method: "POST",
          webContentsId,
          frame: { parent: {}, url: frameUrl },
          requestHeaders: { [header]: "forged" },
        });
        const request = new Request(url, { headers: headers ?? {} });
        const authorized =
          host === "presenton"
            ? presentonRequestGate.authorize(request)
            : openDesignGate.authorize(request) === "editor";
        assert.strictEqual(authorized, allowed);
      }
    }
  });

  describe("PostHog frame stamp", () => {
    const gate = createPosthogRequestGate();
    const policy = { ...packagedPolicy, posthogGate: gate };
    const guest = "t3code://posthog.artcraft.invalid";
    const other = "t3code://mail.artcraft.invalid";
    const request = (
      overrides: Partial<MainWindowRequestHeaderDetails> & { from?: string | null },
    ): MainWindowRequestHeaderDetails => ({
      url: `${guest}/api/users/@me/`,
      webContentsId: 42,
      frame: overrides.from === null ? null : { parent: {}, url: overrides.from ?? `${guest}/` },
      requestHeaders: { Accept: "*/*" },
      ...(overrides.url ? { url: overrides.url } : {}),
      ...(overrides.webContentsId !== undefined ? { webContentsId: overrides.webContentsId } : {}),
      ...(overrides.requestHeaders ? { requestHeaders: overrides.requestHeaders } : {}),
    });
    const stamped = (details: MainWindowRequestHeaderDetails) =>
      Object.keys(mainWindowRequestHeaders(policy, details) ?? {}).some(
        (name) => name.toLowerCase() === POSTHOG_FRAME_HEADER,
      );

    it("stamps the PostHog frame's own requests, including a sandboxed one and a page-supplied claim", () => {
      assert.isTrue(stamped(request({})));
      assert.isTrue(stamped(request({ url: `${guest}/uploaded_media/a.png` })));
      assert.isTrue(stamped(request({ requestHeaders: { [POSTHOG_FRAME_HEADER]: "guess" } })));
    });

    it("never stamps another guest, another window, an unseen frame, or a lookalike host", () => {
      assert.isFalse(stamped(request({ from: `${other}/` })));
      assert.isFalse(stamped(request({ from: "t3code://app/" })));
      assert.isFalse(stamped(request({ from: "https://posthog.artcraft.invalid/" })));
      assert.isFalse(stamped(request({ from: null })));
      assert.isFalse(stamped(request({ from: "about:blank" })));
      assert.isFalse(stamped(request({ webContentsId: 7 })));
      assert.isFalse(stamped(request({ url: `${guest}.evil.example/api/`, from: `${guest}/` })));
      assert.isFalse(
        stamped(
          request({ from: `${other}/`, requestHeaders: { [POSTHOG_FRAME_HEADER]: "guess" } }),
        ),
      );
    });

    it("still strips the desktop origin from remote requests, and stamps nothing without a gate", () => {
      assert.deepEqual(
        mainWindowRequestHeaders(policy, {
          url: "https://remote.example.com/x",
          webContentsId: 42,
          frame: { parent: null },
          requestHeaders: { Origin: "t3code://app", Accept: "*/*" },
        }),
        { Accept: "*/*" },
      );
      assert.isUndefined(mainWindowRequestHeaders(packagedPolicy, request({})));
    });

    it("shares the session's single header listener with the remote policy", () => {
      const calls: { urls: string[] }[] = [];
      let listener:
        | ((
            details: MainWindowRequestHeaderDetails,
            callback: (response: { requestHeaders?: Record<string, string> }) => void,
          ) => void)
        | undefined;
      const session = {
        webRequest: {
          onBeforeSendHeaders: (filter: unknown, next: unknown) => {
            if (filter && typeof filter === "object") calls.push(filter as { urls: string[] });
            listener = next as typeof listener;
          },
        },
      };
      const detach = installMainWindowRemoteRequestHeaderPolicy(session as never, policy);
      assert.lengthOf(calls, 1);
      assert.includeMembers(calls[0]!.urls, ["https://*/*", "wss://*/*", `${guest}/*`]);
      const answer = (details: MainWindowRequestHeaderDetails) => {
        let sent: Record<string, string> | undefined;
        listener!(details, (response) => (sent = response.requestHeaders));
        return sent;
      };
      assert.property(answer(request({})) ?? {}, POSTHOG_FRAME_HEADER);
      assert.isUndefined(answer(request({ from: `${other}/` }))?.[POSTHOG_FRAME_HEADER]);
      assert.deepEqual(
        answer({
          url: "https://remote.example.com/x",
          webContentsId: 42,
          frame: { parent: null },
          requestHeaders: { Origin: "t3code://app" },
        }),
        {},
      );
      detach();
    });
  });
});
