import { HomeRouteScreen } from "../home/HomeRouteScreen";
import { AgentNativeChatScreen } from "./AgentNativeChatScreen";
import { useChatBackend, usesPhoneChatShell } from "./chatBackend";

/** The one Chats tab: Agent Native's hosted chat by default, your own servers when switched. */
export function ChatsTab() {
  return usesPhoneChatShell() ? <AgentNativeChatScreen /> : <SwitchableChatsTab />;
}

function SwitchableChatsTab() {
  return useChatBackend() === "agent-native" ? <AgentNativeChatScreen /> : <HomeRouteScreen />;
}
