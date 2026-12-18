import type { StoreLink } from "@t3tools/shared/storeLink";
import { createContext, useContext, useEffect, useEffectEvent } from "react";
import { requestStoreDetail } from "./library";
import type { StoreRequest } from "./storeLinks";

// Only an explicit Get carries this in-memory intent. Store URLs, reloads and
// restored searches can reach the same listing but can never initiate an install.
type Get = { id: string; take: (id: string) => boolean };
export const StoreGet = createContext<Get | undefined>(undefined);
const requests = new WeakMap<StoreLink, Get>();

export function requestStoreGet(
  tab: "apps" | "mods",
  query: string,
  target: string,
  filter: string | null = null,
) {
  const request = { tab, query, filter };
  let taken = false;
  requests.set(request, {
    id: target,
    take(id) {
      if (taken || id !== target) return false;
      taken = true;
      return true;
    },
  });
  requestStoreDetail(request);
}

export function storeGetForVisit(destination: StoreRequest) {
  return destination && typeof destination !== "string" && "query" in destination
    ? requests.get(destination)
    : undefined;
}

export function useRequestedStoreGet() {
  return useContext(StoreGet);
}

export function useStoreGet(id: string | undefined, start: (() => void) | undefined) {
  const request = useContext(StoreGet);
  const run = useEffectEvent(() => start?.());
  const ready = !!start;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Deliver a palette request once to the mounted Store action, including when its catalog arrives asynchronously.
  useEffect(() => {
    if (id && ready && request?.take(id)) run();
  }, [id, ready, request]);
}
