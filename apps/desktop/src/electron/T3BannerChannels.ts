export const readBanners = "launcher:t3:banners:read";
export const bannerState = "launcher:t3:banners:state";
export const openBanners = "launcher:t3:banners:open";

// macOS can still return the previous authorization just after leaving Settings.
export function refreshBannersOnFocus(
  target: EventTarget & Pick<Window, "setTimeout" | "clearTimeout">,
  read: () => void,
) {
  let followUp: number | undefined;
  const cancel = () => target.clearTimeout(followUp);
  target.addEventListener("focus", () => {
    cancel();
    read();
    followUp = target.setTimeout(read, 1_000);
  });
  target.addEventListener("blur", cancel);
}
