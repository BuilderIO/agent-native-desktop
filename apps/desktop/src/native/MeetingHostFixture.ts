// oxlint-disable effecttsgo/global-date -- the isolated menu fixture mirrors the native helper's wall-clock lead window outside Effect.
import { net } from "electron";
import * as NodeEvents from "node:events";
import type * as Electron from "electron";
import type { PermissionStatuses } from "@agent-native/native/meeting-desktop-electron";

export function createMeetingHostFixture(args: readonly string[]) {
  const raw = args
    .find((arg) => arg.startsWith("--agent-native-menu-fixture-url="))
    ?.split("=")
    .slice(1)
    .join("=");
  if (!raw) return;
  if (
    !args.includes("--agent-native-proof-profile=qa-menubar") ||
    !args.includes("--use-mock-keychain") ||
    !args.includes("--agent-native-background-proof") ||
    !args.includes("--agent-native-native-fixture")
  )
    throw new Error("Isolated menu proof flags required");
  const url = new URL(raw);
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("Menu fixture must use loopback");
  const statuses: PermissionStatuses = {
    microphone: "denied",
    "system-audio": "denied",
    accessibility: "denied",
    calendar: "granted",
  };
  const requests: string[] = [];
  const attached = new WeakMap<
    Electron.Session["protocol"],
    { bases: Set<string>; ready: Promise<void> }
  >();
  const helpers: Array<
    NodeEvents.EventEmitter & {
      request(method: string, params: Record<string, unknown>): Promise<unknown>;
      stop(): Promise<void>;
    }
  > = [];
  return {
    statuses: (): PermissionStatuses => ({ ...statuses }),
    requests,
    setPermissions(next: PermissionStatuses) {
      for (const key of ["microphone", "system-audio", "accessibility", "calendar"] as const) {
        if (!["granted", "denied", "unknown"].includes(next[key]))
          throw new Error("Invalid fixture permission");
      }
      Object.assign(statuses, next);
    },
    async request(kind: string) {
      requests.push(kind);
    },
    async attach(session: Electron.Session, baseUrl: string) {
      const protocol = session.protocol;
      const existing = attached.get(protocol);
      if (existing) {
        existing.bases.add(baseUrl);
        await existing.ready;
        return;
      }
      const registration = { bases: new Set([baseUrl]), ready: Promise.resolve() };
      attached.set(protocol, registration);
      registration.ready = Promise.resolve().then(() =>
        protocol.handle("https", async (request) => {
          const target = new URL(request.url);
          const base = [...registration.bases]
            .map((value) => new URL(value))
            .find((candidate) => {
              const prefix = candidate.pathname.replace(/\/$/, "");
              return (
                target.origin === candidate.origin &&
                (target.pathname === prefix || target.pathname.startsWith(`${prefix}/`))
              );
            });
          if (!base) return new Response("Fixture origin blocked", { status: 403 });
          const prefix = base.pathname.replace(/\/$/, "");
          const route = target.pathname.slice(prefix.length) || "/";
          const body =
            request.method === "GET" || request.method === "HEAD"
              ? undefined
              : await request.arrayBuffer();
          return net.fetch(new URL(route + target.search, url).href, {
            bypassCustomProtocolHandlers: true,
            method: request.method,
            headers: {
              "Content-Type": request.headers.get("Content-Type") ?? "application/json",
              "X-Agent-Native-CSRF": request.headers.get("X-Agent-Native-CSRF") ?? "",
            },
            ...(body === undefined ? {} : { body }),
          });
        }),
      );
      try {
        await registration.ready;
      } catch (error) {
        if (attached.get(protocol) === registration) attached.delete(protocol);
        throw error;
      }
    },
    createDetectionHelper() {
      const helper = Object.assign(new NodeEvents.EventEmitter(), {
        request: async (method: string, params: Record<string, unknown>) => {
          requests.push(method);
          if (method === "meetings.detect.updateCalendar") {
            const owner = typeof params.owner === "string" ? params.owner : undefined;
            const leadMs =
              typeof params.notificationLeadSeconds === "number"
                ? params.notificationLeadSeconds * 1000
                : 60_000;
            const meetings = Array.isArray(params.meetings) ? params.meetings : [];
            const now = Date.now();
            for (const meeting of meetings) {
              if (!meeting || typeof meeting !== "object") continue;
              const start = Date.parse(String((meeting as Record<string, unknown>).scheduledStart));
              const end = Date.parse(String((meeting as Record<string, unknown>).scheduledEnd));
              if (
                Number.isFinite(start) &&
                Number.isFinite(end) &&
                end > now &&
                start - now <= leadMs
              ) {
                queueMicrotask(() => {
                  helper.emit("meetings.detect.detected", {
                    source: "calendar",
                    ...(owner ? { owner } : {}),
                    meeting,
                  });
                });
              }
            }
          }
          return { started: true };
        },
        stop: async () => {
          requests.push("detect-stop");
        },
      });
      helpers.push(helper);
      return helper;
    },
    detect(event: Record<string, unknown>) {
      for (const helper of helpers) helper.emit("meetings.detect.detected", event);
    },
    end(event: Record<string, unknown>) {
      for (const helper of helpers) helper.emit("meetings.detect.ended", event);
    },
    disconnect() {
      for (const helper of helpers) helper.emit("disconnected");
    },
    detach(session: Electron.Session) {
      if (attached.delete(session.protocol)) session.protocol.unhandle("https");
    },
  };
}
