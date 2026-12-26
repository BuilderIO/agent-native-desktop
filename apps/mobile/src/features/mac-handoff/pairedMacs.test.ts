import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  isInstallableDesktopPackage,
  resolvePairedMacDestinations,
  selectPairedMac,
  type PairedMacEnvironmentInput,
} from "./pairedMacs";

const macStudio = EnvironmentId.make("env-mac-studio");
const macBook = EnvironmentId.make("env-macbook");
const linuxBox = EnvironmentId.make("env-linux");

function makeEnv(
  environmentId: EnvironmentId,
  label: string,
  options: {
    readonly os: "darwin" | "linux" | "windows" | "unknown";
    readonly phase: string;
    readonly desktopHandoff?: boolean;
  },
): PairedMacEnvironmentInput {
  return {
    environmentId,
    label,
    connection: { phase: options.phase },
    serverConfig: {
      environment: {
        platform: { os: options.os },
        capabilities:
          options.desktopHandoff !== undefined ? { desktopHandoff: options.desktopHandoff } : {},
      },
    },
  };
}

describe("pairedMacs discovery and gating", () => {
  it("identifies only artcraftCatalog apps with verified web packages as installable", () => {
    expect(isInstallableDesktopPackage("figcraft")).toBe(true);
    expect(isInstallableDesktopPackage("photocraft")).toBe(true);
    expect(isInstallableDesktopPackage("artcraft")).toBe(false);
    expect(isInstallableDesktopPackage("anicraft")).toBe(false);
    expect(isInstallableDesktopPackage("../escape")).toBe(false);
  });

  it("classifies ready, offline, read-only, and unsupported Macs while skipping non-Macs", () => {
    const destinations = resolvePairedMacDestinations(
      [
        makeEnv(linuxBox, "Linux Dev", { os: "linux", phase: "connected", desktopHandoff: true }),
        makeEnv(macBook, "Steve's MacBook", {
          os: "darwin",
          phase: "offline",
          desktopHandoff: true,
        }),
        makeEnv(macStudio, "Studio Mac", {
          os: "darwin",
          phase: "connected",
          desktopHandoff: true,
        }),
      ],
      new Set([macStudio, macBook]),
    );

    expect(destinations).toHaveLength(2);
    expect(destinations.find((d) => d.environmentId === macBook)?.availability).toBe("offline");
    expect(destinations.find((d) => d.environmentId === macStudio)?.availability).toBe("ready");

    // Picks ready Mac over offline Mac by default, and honors explicit preference.
    expect(selectPairedMac(destinations, null)?.environmentId).toBe(macStudio);
    expect(selectPairedMac(destinations, macBook)?.environmentId).toBe(macBook);
  });

  it("marks connected capable Macs without maintain scope as read_only and older Macs as unsupported", () => {
    const destinations = resolvePairedMacDestinations(
      [
        makeEnv(macStudio, "Studio Mac", {
          os: "darwin",
          phase: "connected",
          desktopHandoff: true,
        }),
        makeEnv(macBook, "Old Mac", {
          os: "darwin",
          phase: "connected",
          desktopHandoff: false,
        }),
      ],
      new Set(),
    );

    expect(destinations.find((d) => d.environmentId === macStudio)?.availability).toBe("read_only");
    expect(destinations.find((d) => d.environmentId === macBook)?.availability).toBe("unsupported");
  });
});
