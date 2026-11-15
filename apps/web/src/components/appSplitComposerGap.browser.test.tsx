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
  // The inset below the composer card, measured on a real build (0.2.269 at 1440 and 1880 wide), is
  // 1.25rem = 20px: the overlay's pb-4 plus the composer shell's own 4px. This expectation used to say
  // 16px, from the wrong premise that the gap below was pb-4 alone; that left the pane 4px tighter at
  // the sides than below the card, so the value is retired here in the open with the measurement.
  expect(computed.paddingInlineStart).toBe("20px");
  expect(computed.paddingInlineEnd).toBe("20px");
  // The timeline stays aligned with the composer: no side padding drifts from the card's edge.
  expect(computed.paddingInlineStart).toBe(computed.paddingInlineEnd);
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
