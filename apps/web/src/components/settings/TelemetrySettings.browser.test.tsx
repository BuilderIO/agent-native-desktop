import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { primaryTelemetryLockAtom, telemetryFleet } from "../../lib/telemetryFleet";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { TelemetrySettings } from "./TelemetrySettings";

it.each([false, true])(
  "shows Off when the host stops collection (policy lock %s)",
  async (locked) => {
    const environmentId = EnvironmentId.make("local");
    const host = {
      environmentId,
      label: "Local",
      state: locked ? ("locked" as const) : ("editable" as const),
      choice: { tier: "full" as const },
      status: {
        configuredTier: locked ? ("full" as const) : ("off" as const),
        effectiveTier: "off" as const,
        ...(locked ? { lockedBy: "managed_policy" as const, lockDetail: "Example" } : {}),
      },
    };
    using _tier = vi.spyOn(telemetryFleet, "localTier").mockReturnValue("full");
    const registry = AtomRegistry.make({
      initialValues: [
        Atom.initialValue(primaryEnvironmentIdAtom, environmentId),
        Atom.initialValue(telemetryFleet.hostsAtom, [host]),
        Atom.initialValue(primaryTelemetryLockAtom, locked ? host : null),
      ],
    });
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <TelemetrySettings />
      </RegistryContext.Provider>,
    );
    const selector = screen.getByRole("combobox", { name: "Telemetry level" });
    await expect.element(selector).toHaveTextContent("Off");
    if (locked) await expect.element(selector).toBeDisabled();
    else await expect.element(selector).toBeEnabled();
  },
);
