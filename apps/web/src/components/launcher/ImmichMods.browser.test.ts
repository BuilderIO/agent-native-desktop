import { expect, it, onTestFinished } from "vite-plus/test";
import rank from "../../../../../agent-native/upstream/mods/immich/rank-sharpness/mod.js?raw";
import compare from "../../../../../agent-native/upstream/mods/immich/compare-details/mod.js?raw";
import privacy from "../../../../../agent-native/upstream/mods/immich/thumbnail-privacy/mod.css?raw";

function guest(pathname: string, markup: string, script: string) {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  onTestFinished(() => frame.remove());
  const doc = frame.contentDocument!;
  doc.body.innerHTML = markup;
  const route = { pathname, search: "" };
  const navigation = new EventTarget();
  new Function("document", "location", "window", script)(doc, route, { navigation });
  return { doc, route, navigation };
}

it("ranks a hard edge before a flat preview without changing Keep or exposing blurred images", async () => {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d")!;
  context.fillStyle = "white";
  context.fillRect(0, 0, 300, 150);
  const flat = canvas.toDataURL();
  context.fillStyle = "black";
  context.fillRect(0, 0, 150, 150);
  const { doc } = guest(
    "/utilities/duplicates",
    `<style>${privacy}</style>
    <div><button>Keep all</button></div>
    <div class="overflow-x-auto"><div class="flex-nowrap">
    <div><button aria-pressed="true"><img src="${flat}"></button></div>
    <div><button aria-pressed="false"><img src="${canvas.toDataURL()}"></button></div>
    </div></div>`,
    rank,
  );
  const action = doc.querySelector<HTMLButtonElement>("[popover] button")!;
  const trigger = doc.querySelector<HTMLButtonElement>("[data-sharpness]")!;
  trigger.click();
  const done = new Promise<void>((resolve) => {
    new MutationObserver((_, observer) => {
      if (!trigger.disabled) {
        observer.disconnect();
        resolve();
      }
    }).observe(trigger, { attributes: true });
  });
  action.click();
  await done;
  const cards = doc.querySelectorAll<HTMLElement>(".flex-nowrap > div");
  expect([...cards].map((card) => card.style.order)).toEqual(["1", "0"]);
  expect(cards[1]!.querySelector('[aria-pressed="false"] [data-rank]')?.textContent).toContain(
    "Sharpest",
  );
  expect(getComputedStyle(doc.querySelector("img")!).filter).toBe("blur(18px)");
  trigger.click();
  action.click();
  expect([...cards].map((card) => card.style.order)).toEqual(["", ""]);
});

it("ranks the readable photos and puts one that will not load last", async () => {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d")!;
  context.fillRect(0, 0, 300, 150);
  const sharp = canvas.toDataURL();
  const { doc } = guest(
    "/utilities/duplicates",
    `<div><button>Keep all</button></div>
    <div class="overflow-x-auto"><div class="flex-nowrap">
    <div><button aria-pressed="true"><img src="data:image/png;base64,broken"></button></div>
    <div><button aria-pressed="false"><img src="${sharp}"></button></div>
    </div></div>`,
    rank,
  );
  const trigger = doc.querySelector<HTMLButtonElement>("[data-sharpness]")!;
  trigger.click();
  doc.querySelector<HTMLButtonElement>("[popover] button")!.click();
  await expect.poll(() => trigger.disabled).toBe(false);
  const cards = doc.querySelectorAll<HTMLElement>(".flex-nowrap > div");
  expect([...cards].map((card) => card.style.order)).toEqual(["1", "0"]);
  expect(trigger.textContent).toBe("Sharpness ▾");
  expect(cards[0]!.querySelector("[data-rank]")?.textContent).toBe("2");
});

it("shares viewer zoom, routes Favorite to the active photo and leaves the pair selected on close", async () => {
  const { doc, route, navigation } = guest(
    "/photos",
    `
    <div data-testid="control-bar"><p class="block">2</p>
    <button id="context-menu-button-1" aria-controls="menu" aria-expanded="true"></button>
    <ul id="menu"><li role="menuitem">Download</li></ul></div>
    <div id="asset-grid"><div data-selected data-asset="a"></div><div data-selected data-asset="b"></div></div>`,
    compare,
  );
  const viewer = doc.createElement("div");
  viewer.id = "immich-asset-viewer";
  doc.addEventListener("click", (event) => {
    const target = doc.querySelector("a");
    if (!target || target !== event.target) return;
    event.preventDefault();
    route.pathname = target.pathname;
    doc.body.append(viewer);
    navigation.dispatchEvent(new Event("currententrychange"));
  });
  const trigger = doc.querySelector("button")!;
  trigger.onclick = () => trigger.setAttribute("aria-expanded", "false");
  const first = doc.querySelector("[data-asset]")!;
  first.remove();
  await Promise.resolve();
  doc.getElementById("compare-details")!.click();
  doc.getElementById("asset-grid")!.prepend(first);
  expect(route.pathname).toBe("/photos/a");
  const panes = viewer.querySelectorAll("button");
  const images = viewer.querySelectorAll("img");
  for (const img of images) {
    img.parentElement!.style.cssText = "width:120px;height:100px";
    img.src = document.createElement("canvas").toDataURL();
    await img.decode();
  }
  panes[1]!.dispatchEvent(new WheelEvent("wheel", { deltaY: -300 }));
  expect(images[0]!.style.transform).toContain("scale(2.");
  expect(images[0]!.style.transform).toBe(images[1]!.style.transform);
  const zoomed = images[0]!.style.transform;
  // Synthetic pointer events have no hardware pointer to capture.
  panes[0]!.setPointerCapture = () => {};
  panes[0]!.dispatchEvent(new PointerEvent("pointerdown", { clientX: 60 }));
  panes[0]!.dispatchEvent(new PointerEvent("pointermove", { clientX: 32 }));
  panes[0]!.dispatchEvent(new PointerEvent("lostpointercapture"));
  expect(images[0]!.style.transform).not.toBe(zoomed);
  expect(images[0]!.style.transform).toBe(images[1]!.style.transform);
  panes[1]!.click();
  expect(route.pathname).toBe("/photos/b");
  expect(panes[1]!.ariaPressed).toBe("true");
  route.pathname = "/photos";
  navigation.dispatchEvent(new Event("currententrychange"));
  expect(viewer.children.length).toBe(0);
  expect(doc.querySelectorAll("[data-selected]")).toHaveLength(2);
});

it("keeps comparison out of the selection menu for videos and larger selections", async () => {
  const { doc } = guest(
    "/photos",
    `
    <div data-testid="control-bar"><p class="block">2</p>
    <button id="context-menu-button-1" aria-controls="menu"></button>
    <ul id="menu"><li role="menuitem">Download</li></ul></div>
    <div id="asset-grid"><div data-selected data-asset="a"><span class="tabular-nums">1:23</span></div>
    <div data-selected data-asset="b"></div></div>`,
    compare,
  );
  expect(doc.getElementById("compare-details")).toBeNull();
  doc.querySelector("span")!.remove();
  await Promise.resolve();
  expect(doc.getElementById("compare-details")).not.toBeNull();
  doc.querySelector("p")!.textContent = "3";
  await Promise.resolve();
  expect(doc.getElementById("compare-details")).toBeNull();
});
