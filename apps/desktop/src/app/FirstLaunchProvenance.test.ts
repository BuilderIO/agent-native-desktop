import { expect, it } from "vite-plus/test";
import { resolveFirstLaunchProvenance } from "./FirstLaunchProvenance.ts";

it("reports a fresh install when the base dir and marker are both absent", () => {
  expect(
    resolveFirstLaunchProvenance({
      marker: "missing",
      baseDirPreexisting: false,
      isolated: false,
    }),
  ).toBe("fresh");
});

it("treats an upgrade with no native-preferences file as existing, not fresh", () => {
  // A pre-existing install can have app state (and no native-preferences) while
  // OS startup is explicitly disabled; the pre-existing base dir proves a prior
  // launch, so this must never be treated as a first run.
  expect(
    resolveFirstLaunchProvenance({
      marker: "missing",
      baseDirPreexisting: true,
      isolated: false,
    }),
  ).toBe("existing");
});

it("treats a recorded marker as existing even if the base dir check disagrees", () => {
  expect(
    resolveFirstLaunchProvenance({
      marker: "present",
      baseDirPreexisting: false,
      isolated: false,
    }),
  ).toBe("existing");
});

it("treats an unreadable marker as unknown, not fresh", () => {
  expect(
    resolveFirstLaunchProvenance({
      marker: "unreadable",
      baseDirPreexisting: false,
      isolated: false,
    }),
  ).toBe("unknown");
});

it("treats an unknown base dir signal as unknown", () => {
  expect(
    resolveFirstLaunchProvenance({
      marker: "missing",
      baseDirPreexisting: "unknown",
      isolated: false,
    }),
  ).toBe("unknown");
});

it("never treats a QA/proof profile as a fresh end-user install", () => {
  expect(
    resolveFirstLaunchProvenance({
      marker: "missing",
      baseDirPreexisting: false,
      isolated: true,
    }),
  ).toBe("unknown");
});
