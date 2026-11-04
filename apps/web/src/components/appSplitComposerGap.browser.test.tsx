import { expect, it } from "vite-plus/test";
import "../index.css";
import { render } from "../../test/render";

// The split chat pane keys its composer gap to the pane; plain chat keeps the wide-window gap.
function pane(split: boolean) {
  return (
    <div style={{ width: "940px" }} {...(split ? { "data-app-split-chat": "true" } : {})}>
      <div className="chat-composer-lane" data-testid="lane" />
    </div>
  );
}

it("gives the composer beside an app the same inline gap as the gap below it", async () => {
  await using screen = await render(pane(true));
  const lane = screen.container.querySelector<HTMLElement>('[data-testid="lane"]')!;
  const computed = window.getComputedStyle(lane);
  // pb-4 below the composer is 1rem = 16px at the default root size.
  expect(computed.paddingInlineStart).toBe("16px");
  expect(computed.paddingInlineEnd).toBe("16px");
});

it("leaves plain chat on its viewport-driven gap", async () => {
  await using screen = await render(pane(false));
  const lane = screen.container.querySelector<HTMLElement>('[data-testid="lane"]')!;
  const computed = window.getComputedStyle(lane);
  // Plain chat keeps the wide-window 3rem, or the 0.75rem base on a narrow viewport; either
  // way it must not be the split pane's gap-below value.
  const wide = window.innerWidth >= 640;
  expect(computed.paddingInlineStart).toBe(wide ? "48px" : "12px");
  expect(computed.paddingInlineStart).not.toBe("16px");
});
