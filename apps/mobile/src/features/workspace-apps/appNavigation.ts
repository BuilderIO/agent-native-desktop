/** The phone's three full-screen places: the chat, the chat's open app, and the Apps grid. */
export type NavMode = "chat" | "app" | "grid";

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
