/** The phone's three full-screen places: the chat, the chat's open app, and the Apps grid. */
export type NavMode = "chat" | "app" | "grid";

// Chats is the left tab; both the open app and the grid belong to Apps on the right.
const TAB_POSITION = { chat: 0, app: 1, grid: 1 } as const;

/** The incoming page's side: negative is left, positive is right, zero stays in the same tab. */
export function transitionDirection(from: NavMode, to: NavMode) {
  "worklet";
  return Math.sign(TAB_POSITION[to] - TAB_POSITION[from]);
}

export function pagerOffset(page: "chat" | "app", progress: number, width: number) {
  "worklet";
  const other = page === "chat" ? "app" : "chat";
  return transitionDirection(other, page) * (page === "chat" ? 1 - progress : progress) * width;
}

export function swipeActivation(from: "chat" | "app", distance: number): [number, number] {
  const side = transitionDirection(from, from === "chat" ? "app" : "chat");
  return side > 0 ? [-distance, 10_000] : [-10_000, distance];
}

export function swipeProgress(from: "chat" | "app", translationX: number, width: number) {
  "worklet";
  return Math.min(
    1,
    Math.max(
      0,
      (from === "chat" ? 1 : 0) + (translationX / width) * transitionDirection("chat", "app"),
    ),
  );
}

export function swipeCommits(
  from: "chat" | "app",
  translationX: number,
  velocityX: number,
  width: number,
  canceled: boolean,
) {
  "worklet";
  const fingerDirection = -transitionDirection(from, from === "chat" ? "app" : "chat");
  return (
    !canceled && (translationX * fingerDirection > width * 0.3 || velocityX * fingerDirection > 600)
  );
}

export interface NavState {
  readonly mode: NavMode;
  /** Whether the current chat has an app open (shown or swiped away). */
  readonly hasApp: boolean;
}

export type NavEvent =
  | { readonly type: "tab"; readonly tab: "chats" | "apps" }
  | { readonly type: "launch" }
  | { readonly type: "swipe"; readonly to: "chat" | "app" }
  | { readonly type: "back" }
  | { readonly type: "send" }
  | { readonly type: "appClosed" };

export interface NavResult {
  readonly state: NavState;
  /** Tapping Chats while already on the chat starts a fresh one, which has no app. */
  readonly newChat: boolean;
}

const to = (state: NavState, mode: NavMode, newChat = false): NavResult => ({
  state: state.mode === mode ? state : { ...state, mode },
  newChat,
});

export function reduceNavigation(state: NavState, event: NavEvent): NavResult {
  switch (event.type) {
    case "tab":
      if (event.tab === "chats") {
        return state.mode === "chat"
          ? { state: { mode: "chat", hasApp: false }, newChat: true }
          : to(state, "chat");
      }
      // Apps opens the chat's app when there is one beside the chat; otherwise, or from the app, the grid.
      return state.mode === "chat" && state.hasApp ? to(state, "app") : to(state, "grid");
    case "launch":
      return { state: { mode: "app", hasApp: true }, newChat: false };
    case "swipe":
      if (event.to === "chat")
        return state.mode === "app" ? to(state, "chat") : to(state, state.mode);
      return state.mode === "chat" && state.hasApp ? to(state, "app") : to(state, state.mode);
    case "back":
      return state.mode === "app" ? to(state, "grid") : to(state, state.mode);
    case "send":
      return state.mode === "app" ? to(state, "chat") : to(state, state.mode);
    case "appClosed":
      return {
        state: { mode: state.mode === "app" ? "chat" : state.mode, hasApp: false },
        newChat: false,
      };
  }
}
