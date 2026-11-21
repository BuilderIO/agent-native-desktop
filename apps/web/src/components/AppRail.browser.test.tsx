import { expect, it } from "vite-plus/test";
import "../index.css";
import { render } from "../../test/render";

// Import through the package alias so the app's tsconfig project never pulls shell sources in.
const { WorkspaceAppRail } = await import("@agent-native/shell");

it("keeps the app icons at the bottom of the collapsed rail", async () => {
  await using screen = await render(
    <div style={{ height: "600px" }}>
      <WorkspaceAppRail
        onExpand={() => {}}
        onOpen={() => {}}
        renderTooltip={(_label, control) => control}
      />
    </div>,
  );
  const rail = screen.container.querySelector<HTMLElement>('[data-slot="collapsed-app-rail"]')!;
  // Force a tall window so the vertical anchoring is actually discriminated (the test viewport is
  // short, and mt-auto has nothing to push against in a rail the icons already fill).
  rail.style.height = "600px";
  const buttons = [...rail.querySelectorAll<HTMLElement>("[data-app-id]")];
  expect(buttons.length).toBeGreaterThan(1);
  const railBox = rail.getBoundingClientRect();
  const lastIconBox = buttons[buttons.length - 1]!.getBoundingClientRect();
  const firstIconBox = buttons[0]!.getBoundingClientRect();
  // Bottom-anchored: only the fixed footer reserve sits below the last icon, so the free space
  // stays above the stack instead of below it.
  expect(railBox.bottom - lastIconBox.bottom).toBeLessThan(60);
  // The free space sits above the stack, not below it.
  const spaceAbove = firstIconBox.top - railBox.top;
  const spaceBelow = railBox.bottom - lastIconBox.bottom;
  expect(spaceAbove).toBeGreaterThan(Math.max(spaceBelow * 2, 40));
});

it("keeps the expand control at the top", async () => {
  await using screen = await render(
    <div style={{ height: "600px" }}>
      <WorkspaceAppRail
        onExpand={() => {}}
        onOpen={() => {}}
        renderTooltip={(_label, control) => control}
      />
    </div>,
  );
  const rail = screen.container.querySelector<HTMLElement>('[data-slot="collapsed-app-rail"]')!;
  const expand = rail.querySelector<HTMLElement>('[aria-label="Expand sidebar"]')!;
  const box = expand.getBoundingClientRect();
  const lastIcon = [...rail.querySelectorAll<HTMLElement>("[data-app-id]")].at(-1)!;
  expect(box.top - rail.getBoundingClientRect().top).toBeLessThan(120);
  expect(box.top).toBeLessThan(lastIcon.getBoundingClientRect().top);
});
