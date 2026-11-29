import { rootNavigationRef, whenRootNavigationReady } from "../../lib/rootNavigation";
import { setChatBackend, usesPhoneChatShell } from "./chatBackend";

export function openServerChats() {
  if (usesPhoneChatShell()) {
    whenRootNavigationReady(() => rootNavigationRef.navigate("ServerChats"));
  } else {
    setChatBackend("servers");
  }
}
