import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";

export const primaryEnvironmentIdAtom = Atom.make((get) => {
  for (const [environmentId, entry] of get(environmentCatalog.catalogValueAtom).entries) {
    if (entry.target._tag === "PrimaryConnectionTarget") {
      return environmentId;
    }
  }
  return null;
}).pipe(Atom.withLabel("web-primary-environment-id"));

export const hostEnvironmentIdAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-host-environment-id"),
);

// This computer's environment: the primary, else a connection to the service sharing the app's T3 home.
export function createLocalEnvironmentIdAtom(input: {
  readonly primaryEnvironmentIdAtom: Atom.Atom<EnvironmentId | null>;
  readonly hostEnvironmentIdAtom: Atom.Atom<string | null>;
  readonly catalogValueAtom: Atom.Atom<{ readonly entries: ReadonlyMap<EnvironmentId, unknown> }>;
}) {
  return Atom.make((get) => {
    const primaryEnvironmentId = get(input.primaryEnvironmentIdAtom);
    if (primaryEnvironmentId !== null) return primaryEnvironmentId;
    const hostEnvironmentId = get(input.hostEnvironmentIdAtom);
    for (const environmentId of get(input.catalogValueAtom).entries.keys()) {
      if (environmentId === hostEnvironmentId) return environmentId;
    }
    return null;
  }).pipe(Atom.withLabel("web-local-environment-id"));
}

export const localEnvironmentIdAtom = createLocalEnvironmentIdAtom({
  primaryEnvironmentIdAtom,
  hostEnvironmentIdAtom,
  catalogValueAtom: environmentCatalog.catalogValueAtom,
});

export function readHostEnvironmentId(): string | null {
  return appAtomRegistry.get(hostEnvironmentIdAtom);
}

const primarySessionGenerationAtom = Atom.make((get) => {
  const primary = get(primaryEnvironmentIdAtom);
  return primary === null ? 0 : get(environmentCatalog.sessionGenerationAtom(primary));
});

export function startHostEnvironmentLookup(
  session: Atom.Atom<number> = primarySessionGenerationAtom,
): void {
  const read = window.desktopBridge?.getHostEnvironmentId;
  if (!read) return;
  // On first launch the renderer can start before the local server writes environment-id.
  // A connection is a reason to read again, never proof that the primary is this host.
  const stop = appAtomRegistry.subscribe(
    session,
    () => {
      void read()
        .then((id) => {
          if (!id) return;
          stop();
          if (readHostEnvironmentId() === null) appAtomRegistry.set(hostEnvironmentIdAtom, id);
        })
        .catch(() => {});
    },
    { immediate: true },
  );
}
