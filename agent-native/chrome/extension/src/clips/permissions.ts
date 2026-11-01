import { requestRecordingAccess } from "./recorder.ts";

/** Called synchronously by the recorder page's user gesture. */
export function requestAccessFromGesture(origins: string[], script: string, tabId: number) {
  return requestRecordingAccess(
    {
      request: (permissions) =>
        chrome.permissions.request({ ...permissions, permissions: ["tabCapture"] }),
      register: async (scripts) => {
        const current = await chrome.scripting.getRegisteredContentScripts({
          ids: ["clips-recorder"],
        });
        if (current.length)
          await chrome.scripting.unregisterContentScripts({ ids: ["clips-recorder"] });
        await chrome.scripting.registerContentScripts(
          scripts as chrome.scripting.RegisteredContentScript[],
        );
        await chrome.scripting.executeScript({ target: { tabId }, files: [script] });
      },
    },
    origins,
    script,
  );
}
