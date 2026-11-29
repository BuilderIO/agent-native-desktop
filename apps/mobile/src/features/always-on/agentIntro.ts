import * as SecureStore from "expo-secure-store";

import { whenProtectedDataAvailable } from "../../lib/protectedData";

const INTRODUCED_KEY = "t3code.always-on-agent-introduced.v1";

/** True once this install has been taken to the Agent. Unreadable storage throws; the caller decides. */
export async function agentIntroduced(): Promise<boolean> {
  await whenProtectedDataAvailable();
  return (await SecureStore.getItemAsync(INTRODUCED_KEY)) === "1";
}

export async function markAgentIntroduced(): Promise<void> {
  await whenProtectedDataAvailable();
  await SecureStore.setItemAsync(INTRODUCED_KEY, "1");
}
