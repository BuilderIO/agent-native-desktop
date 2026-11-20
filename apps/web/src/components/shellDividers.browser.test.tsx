import { expect, it } from "vite-plus/test";
import "../index.css";
import { render } from "../../test/render";

// The collapsed rail's title-bar row must be one bar to the window's left edge: a rail filled with the bar's
// background (no differently shaded corner behind the traffic lights), the rail's divider starting below it, and no vertical line across the row the window controls sit in (Steve 11/5).
const resolveToken = (token: string) => {
  const probe = document.createElement("div");
  probe.style.color = `var(${token})`;
  document.body.append(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  return value;
};

it("collapsed rail leaves the title-bar row unbroken", async () => {
  await using screen = await render(
    <nav data-slot="collapsed-app-rail" className="flex h-dvh w-12 shrink-0 flex-col items-center">
      <ul data-slot="collapsed-app-rail-list" />
    </nav>,
  );
  const rail = screen.container.querySelector<HTMLElement>('[data-slot="collapsed-app-rail"]')!;
  const computed = getComputedStyle(rail);
  const divider = getComputedStyle(rail, "::after");
  const topbar = getComputedStyle(document.documentElement)
    .getPropertyValue("--workspace-topbar-height")
    .trim();

  // nothing vertical crosses the row the window controls sit in
  expect(computed.borderRightWidth).toBe("0px");

  // the rail is the title bar's own background top to bottom, so no corner shows behind the lights
  expect(computed.backgroundColor).toBe(resolveToken("--background"));
  expect(getComputedStyle(rail, "::before").content).toBe("none");

  // the divider exists, but only below the bar
  expect(divider.content).not.toBe("none");
  expect(divider.top).toBe(topbar);
  expect(divider.bottom).toBe("0px");
  expect(divider.width).toBe("1px");
  expect(divider.backgroundColor).toBe(resolveToken("--sidebar-border"));
});
