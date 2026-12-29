import * as Schema from "effect/Schema";

import { getLocalStorageItem, setLocalStorageItem } from "../../hooks/useLocalStorage";

const INTRODUCED_KEY = "t3code:always-on-agent-introduced:v1";

/** True once this device has been taken to the Agent. Unreadable storage throws; the caller decides. */
export const agentIntroduced = () => getLocalStorageItem(INTRODUCED_KEY, Schema.Boolean) === true;

export const markAgentIntroduced = () => setLocalStorageItem(INTRODUCED_KEY, true, Schema.Boolean);
