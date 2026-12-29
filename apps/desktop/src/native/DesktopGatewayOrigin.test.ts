import type { Session } from "electron";
import { createNativeAppRoutes } from "./NativeAppRoutes.ts";
import { describe, expect, it } from "vite-plus/test";

import {
  DESKTOP_GATEWAY_ORIGIN_HEADER,
  desktopGatewayOriginValue,
  desktopGatewayPortFrom,
  installGatewayOriginHeader,
  usePreviewGatewayHeaders,
  type GatewayOriginSession,
} from "./DesktopGatewayOrigin.ts";

type Listener = (
  details: { url: string; requestHeaders: Record<string, string> },
  callback: (response: { requestHeaders: Record<string, string> }) => void,
) => void;
type Registration = { urls: string[]; listener: Listener };

/**
 * A fake that applies the filter the way Electron does (match pattern with a leading wildcard scheme and
 * host), so a listener registered without an app-origin filter would still be reached by an unrelated URL.
 */
function fakeSession() {
  const registrations: Registration[] = [];
  /** Every call that cleared the listener, so the disposer is checked rather than assumed. */
  const cleared: Array<{ filter: unknown; listener: unknown }> = [];
  const session: GatewayOriginSession = {
    webRequest: {
      onBeforeSendHeaders: (filter, listener) => {
        // Electron's own clear path: a null listener removes the registration.
        if (listener === null) {
          cleared.push({ filter, listener });
          registrations.length = 0;
          return;
        }
        registrations.push({ urls: filter!.urls, listener });
      },
    },
  };
  const matches = (pattern: string, url: string) => {
    const source = pattern
      .split("*")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*");
    return new RegExp(`^${source}$`).test(url);
  };
  /** Returns the headers the request would carry, or undefined when no listener saw it. */
  const send = (url: string, requestHeaders: Record<string, string> = {}) => {
    let response: Record<string, string> | undefined;
    for (const registration of registrations) {
      if (!registration.urls.some((pattern) => matches(pattern, url))) continue;
      registration.listener({ url, requestHeaders }, (next) => {
        response = next.requestHeaders;
      });
    }
    return response;
  };
  return { session, registrations, cleared, send };
}

const labs = "https://labs.agent-native.com";
const origins = [`${labs}/mail-2`, `${labs}/calendar-2`];

describe("desktop gateway origin header", () => {
  it("names the port this launch bound on a request to the app host", () => {
    const fake = fakeSession();
    installGatewayOriginHeader(fake.session, { origins, boundPort: () => 41234 });

    // One origin serves every app, so one filter covers the apps the catalog points at.
    expect(fake.registrations).toHaveLength(1);
    expect(fake.registrations[0]?.urls).toEqual([`${labs}/*`]);

    expect(fake.send(`${labs}/mail-2/home`)![DESKTOP_GATEWAY_ORIGIN_HEADER]).toBe(
      "http://127.0.0.1:41234",
    );
    expect(fake.send(`${labs}/calendar-2/home`)![DESKTOP_GATEWAY_ORIGIN_HEADER]).toBe(
      "http://127.0.0.1:41234",
    );
  });

  it("sends no header at all for a port it cannot claim", () => {
    for (const port of [null, 0, 70000, 3773.5, Number.NaN]) {
      const fake = fakeSession();
      installGatewayOriginHeader(fake.session, { origins, boundPort: () => port });
      const headers = fake.send(`${labs}/mail-2/home`);
      // A header carrying a guess would send a real sign-in to whatever answers on that port.
      expect(headers).not.toHaveProperty(DESKTOP_GATEWAY_ORIGIN_HEADER);
    }
    expect(desktopGatewayOriginValue(null)).toBeUndefined();
    expect(desktopGatewayOriginValue(0)).toBeUndefined();
    expect(desktopGatewayOriginValue(70000)).toBeUndefined();
    expect(desktopGatewayOriginValue(65536)).toBeUndefined();
    expect(desktopGatewayOriginValue(1)).toBe("http://127.0.0.1:1");
    expect(desktopGatewayOriginValue(65535)).toBe("http://127.0.0.1:65535");
  });

  it("leaves every other origin untouched", () => {
    const fake = fakeSession();
    installGatewayOriginHeader(fake.session, { origins, boundPort: () => 41234 });

    // Google is where the sign-in goes; it must never see our gateway.
    expect(fake.send("https://accounts.google.com/o/oauth2/auth")).toBeUndefined();
    // A look-alike host that merely starts with the app host is not the app host.
    expect(fake.send("https://labs.agent-native.com.example.net/mail-2/home")).toBeUndefined();
    // The local gateway itself is reached by the renderer and the hosted page alike; the header belongs
    // on the way to the app host, not on traffic it already answers for.
    expect(fake.send("http://127.0.0.1:41234/api/auth/session")).toBeUndefined();
  });

  it("drops a value the page set for itself and keeps the rest of the request", () => {
    const fake = fakeSession();
    installGatewayOriginHeader(fake.session, { origins, boundPort: () => 41234 });

    const spoofed = fake.send(`${labs}/mail-2/home`, {
      accept: "text/html",
      [DESKTOP_GATEWAY_ORIGIN_HEADER]: "http://127.0.0.1:9999",
    })!;

    // Only this process may state which port is the gateway.
    expect(spoofed[DESKTOP_GATEWAY_ORIGIN_HEADER]).toBe("http://127.0.0.1:41234");
    expect(spoofed.accept).toBe("text/html");

    const none = fakeSession();
    installGatewayOriginHeader(none.session, { origins, boundPort: () => null });
    const stripped = none.send(`${labs}/mail-2/home`, {
      [DESKTOP_GATEWAY_ORIGIN_HEADER]: "http://127.0.0.1:9999",
    })!;
    expect(stripped).not.toHaveProperty(DESKTOP_GATEWAY_ORIGIN_HEADER);
  });

  it("drops a value the page set in any casing, not just the one we write", () => {
    const mixedCase = "X-Agent-Native-Desktop-Gateway-Origin";

    // No port to claim: the page's claim must not survive, in either casing.
    const none = fakeSession();
    installGatewayOriginHeader(none.session, { origins, boundPort: () => null });
    const stripped = none.send(`${labs}/mail-2/home`, { [mixedCase]: "http://127.0.0.1:9999" })!;
    expect(stripped).not.toHaveProperty(DESKTOP_GATEWAY_ORIGIN_HEADER);
    expect(Object.keys(stripped).map((name) => name.toLowerCase())).not.toContain(
      DESKTOP_GATEWAY_ORIGIN_HEADER,
    );

    // A real port: exactly one claim leaves the request, and it is this process's.
    const fake = fakeSession();
    installGatewayOriginHeader(fake.session, { origins, boundPort: () => 41234 });
    const spoofed = fake.send(`${labs}/mail-2/home`, {
      [mixedCase]: "http://127.0.0.1:9999",
      [DESKTOP_GATEWAY_ORIGIN_HEADER]: "http://127.0.0.1:9998",
    })!;
    const claims = Object.keys(spoofed).filter(
      (name) => name.toLowerCase() === DESKTOP_GATEWAY_ORIGIN_HEADER,
    );
    expect(claims).toEqual([DESKTOP_GATEWAY_ORIGIN_HEADER]);
    expect(spoofed[claims[0]!]).toBe("http://127.0.0.1:41234");
  });

  it("takes the port from a loopback http URL and nothing else", () => {
    // The rule that used to live inside the desktop effect, now covered: a mutant that always returns null,
    // that accepts any host, or that accepts https fails here.
    expect(desktopGatewayPortFrom("http://127.0.0.1:41234")).toBe(41234);
    expect(desktopGatewayPortFrom(new URL("http://localhost:41235"))).toBe(41235);
    // URL keeps the brackets on an IPv6 literal; the old inline check compared against "::1" and never matched.
    expect(desktopGatewayPortFrom("http://[::1]:41236")).toBe(41236);
    // No explicit port means 80 here, which is not a port this process bound.
    expect(desktopGatewayPortFrom("http://127.0.0.1")).toBeNull();
    expect(desktopGatewayPortFrom("https://127.0.0.1:41234")).toBeNull();
    expect(desktopGatewayPortFrom("http://192.168.1.5:41234")).toBeNull();
    expect(desktopGatewayPortFrom("http://labs.agent-native.com:41234")).toBeNull();
    expect(desktopGatewayPortFrom("not a url")).toBeNull();
    expect(desktopGatewayPortFrom(null)).toBeNull();
    expect(desktopGatewayPortFrom(undefined)).toBeNull();
  });

  it("says so when the port lookup throws, and still sends no header", () => {
    const failures: unknown[] = [];
    const fake = fakeSession();
    installGatewayOriginHeader(fake.session, {
      origins,
      boundPort: () => {
        throw new Error("backend pool is gone");
      },
      onError: (failure) => {
        failures.push(failure);
        throw new Error("logger unavailable");
      },
    });

    // Fails closed (a listener that throws would fail the request) but not silently: a lookup that always
    // throws is exactly how this feature turns itself off without a trace.
    expect(fake.send(`${labs}/mail-2/home`)).not.toHaveProperty(DESKTOP_GATEWAY_ORIGIN_HEADER);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toBeInstanceOf(Error);
    expect((failures[0] as Error).message).toBe("backend pool is gone");
  });

  it("removes its listener again, so a closed window leaves no hop on the session", () => {
    const fake = fakeSession();
    const dispose = installGatewayOriginHeader(fake.session, {
      origins,
      boundPort: () => 41234,
    });
    expect(fake.send(`${labs}/mail-2/home`)![DESKTOP_GATEWAY_ORIGIN_HEADER]).toBe(
      "http://127.0.0.1:41234",
    );

    dispose();
    expect(fake.cleared).toHaveLength(1);
    expect(fake.registrations).toHaveLength(0);
    expect(fake.send(`${labs}/mail-2/home`)).toBeUndefined();
  });

  it("reads the port on each request, so a backend that comes up late is picked up", () => {
    const fake = fakeSession();
    let port: number | null = null;
    installGatewayOriginHeader(fake.session, { origins, boundPort: () => port });
    expect(fake.send(`${labs}/mail-2/home`)).not.toHaveProperty(DESKTOP_GATEWAY_ORIGIN_HEADER);

    port = 41235;
    expect(fake.send(`${labs}/mail-2/home`)![DESKTOP_GATEWAY_ORIGIN_HEADER]).toBe(
      "http://127.0.0.1:41235",
    );
  });
});

it("preserves the preview listener when two routed apps share a session", () => {
  const fake = fakeSession();
  const raw = Object.assign(fake.session, { cookies: {} }) as unknown as Session;
  const routes = createNativeAppRoutes([]);
  const calendar = routes.session(raw, "https://beta.calendar-2.agent-native.com");
  const clips = routes.session(raw, "https://beta.clips.agent-native.com");
  const options = { origins, boundPort: () => 41234 };
  const first = installGatewayOriginHeader(calendar, options);
  const apply = usePreviewGatewayHeaders(raw);
  const second = installGatewayOriginHeader(clips, options);
  expect(fake.registrations).toHaveLength(1);
  first();
  const headers = { Accept: "text/html" };
  expect(apply({ url: labs, requestHeaders: headers })).toHaveProperty(
    DESKTOP_GATEWAY_ORIGIN_HEADER,
  );
  expect(apply({ url: "https://example.com", requestHeaders: headers })).toBe(headers);
  second();
  expect(fake.cleared).toHaveLength(0);
  expect(apply({ url: labs, requestHeaders: headers })).toBe(headers);
});
