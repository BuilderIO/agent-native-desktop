import { normalizeAllowedOrigin, parseNativeRequest } from "../../control/policy.ts";
import type { NativeRequest } from "../../control/protocol.ts";
import type { Context } from "../../protocol/bridge.ts";
import { bounded, record } from "../../protocol/native-auth.ts";
import type { HostBridge } from "./host.ts";

export type ControlMessage =
  | {
      type: "grant";
      taskId: string;
      tabId: number;
      url: string;
      origins: string[];
      expiresAt: number;
    }
  | { type: "command"; request: NativeRequest }
  | { type: "revoke"; taskId: string }
  | { type: "stop" }
  | { type: "selected" };

type Control = {
  grant(taskId: string, tabId: number, origins: string[]): void;
  execute(request: NativeRequest): Promise<unknown>;
  revoke(taskId: string): Promise<void>;
  emergencyStopAll(): Promise<void>;
};

export function createControlHost(options: {
  bridge: Pick<HostBridge, "authorized">;
  control: Control;
  captureBusy: () => boolean;
  selectedTab?: () => Promise<{ id: number; url: string; title: string } | null>;
}) {
  const grants = new Map<string, { expiresAt: number; timer: ReturnType<typeof setTimeout> }>();
  let generation = 0;
  const revoke = async () => {
    generation++;
    for (const grant of grants.values()) clearTimeout(grant.timer);
    grants.clear();
    await options.control.emergencyStopAll();
  };
  const remove = async (taskId: string) => {
    const grant = grants.get(taskId);
    if (!grant) return;
    grants.delete(taskId);
    clearTimeout(grant.timer);
    await options.control.revoke(taskId);
  };
  const dispatch = async (payload: unknown, context: Context): Promise<unknown> => {
    const current = generation;
    if (!bounded(payload) || !record(payload)) throw new Error("Invalid control payload");
    if (!(await options.bridge.authorized(context))) {
      await revoke();
      throw new Error("Control is not authorized");
    }
    if (current !== generation) throw new Error("Control session changed");
    let result: unknown = null;
    if (payload.type === "selected") {
      if (Object.keys(payload).length !== 1 || !options.selectedTab)
        throw new Error("Selected tab unavailable");
      const tab = await options.selectedTab();
      if (
        !tab ||
        !Number.isSafeInteger(tab.id) ||
        tab.id <= 0 ||
        typeof tab.title !== "string" ||
        tab.title.length > 512 ||
        typeof tab.url !== "string" ||
        tab.url.length > 4096
      )
        throw new Error("Selected tab unavailable");
      const url = new URL(tab.url);
      if (url.origin !== context.authority || url.username || url.password)
        throw new Error("Selected tab outside authority");
      result = { tabId: tab.id, url: url.href, title: tab.title };
    } else if (payload.type === "grant") {
      const { taskId, tabId, url, origins, expiresAt } = payload;
      if (
        typeof taskId !== "string" ||
        !taskId ||
        taskId.length > 256 ||
        !Number.isSafeInteger(tabId) ||
        (tabId as number) < 0 ||
        (tabId as number) > 2_147_483_647 ||
        typeof url !== "string" ||
        url.length > 4096 ||
        !Array.isArray(origins) ||
        !origins.length ||
        origins.length > 32 ||
        typeof expiresAt !== "number" ||
        !Number.isSafeInteger(expiresAt) ||
        expiresAt <= Date.now() ||
        expiresAt > Date.now() + 120_000 ||
        grants.has(taskId) ||
        grants.size >= 16 ||
        options.captureBusy()
      )
        throw new Error("Invalid or unavailable control grant");
      const normalized = origins.map(normalizeAllowedOrigin);
      if (new Set(normalized).size !== normalized.length) throw new Error("Duplicate origins");
      if (!options.selectedTab || normalized.length !== 1 || normalized[0] !== context.authority)
        throw new Error("Selected tab unavailable");
      const selected = await options.selectedTab();
      if (!selected || selected.id !== tabId || selected.url !== url)
        throw new Error("Selected tab changed");
      const selectedUrl = new URL(selected.url);
      if (selectedUrl.origin !== context.authority || selectedUrl.username || selectedUrl.password)
        throw new Error("Selected tab outside authority");
      if (
        current !== generation ||
        !(await options.bridge.authorized(context)) ||
        options.captureBusy()
      )
        throw new Error("Control session changed");
      options.control.grant(taskId, tabId as number, normalized);
      const timer = setTimeout(() => {
        void remove(taskId).catch(() => undefined);
      }, expiresAt - Date.now());
      grants.set(taskId, { expiresAt, timer });
    } else if (payload.type === "command") {
      const request = parseNativeRequest(payload.request);
      const grant = grants.get(request.taskId);
      if (!grant || grant.expiresAt <= Date.now()) {
        await remove(request.taskId);
        throw new Error("Task has no active grant");
      }
      result = await options.control.execute(request);
      if (grants.get(request.taskId) !== grant || grant.expiresAt <= Date.now()) {
        await revoke();
        throw new Error("Task grant expired or revoked");
      }
    } else if (payload.type === "revoke") {
      if (typeof payload.taskId !== "string" || !payload.taskId || payload.taskId.length > 256)
        throw new Error("Invalid task");
      await remove(payload.taskId);
    } else if (payload.type === "stop") await revoke();
    else throw new Error("Invalid control operation");
    if (
      (payload.type !== "stop" && current !== generation) ||
      !(await options.bridge.authorized(context))
    ) {
      await revoke();
      throw new Error("Control session changed");
    }
    return result;
  };
  return { dispatch, revoke, busy: () => grants.size > 0 };
}
