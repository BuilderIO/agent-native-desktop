import { describe, expect, it } from "vite-plus/test";

import {
  DESKTOP_GATEWAY_ORIGIN_HEADER,
  desktopGatewayOriginValue,
  installGatewayOriginHeader,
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
  const session: GatewayOriginSession = {
    webRequest: {
      onBeforeSendHeaders: (filter, listener) =>
        registrations.push({ urls: filter.urls, listener }),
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
  return { session, registrations, send };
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
