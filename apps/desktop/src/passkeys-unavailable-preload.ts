import { contextBridge } from "electron";

import { installUnavailablePasskeys } from "./preview/PasskeysUnavailable.ts";

contextBridge.executeInMainWorld({ func: installUnavailablePasskeys });
