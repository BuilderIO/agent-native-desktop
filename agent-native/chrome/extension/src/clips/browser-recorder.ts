import { Recorder } from "./recorder";
import { captureTabStream } from "./capture";

export function createBrowserRecorder() {
  let streamId: string | undefined;
  let activeTab: number | undefined;
  let interactions: Array<{ kind: string; target?: string; time: number }> = [];
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (
      message?.type === "CLIPS_RECORDING_STATUS" &&
      activeTab !== undefined &&
      sender.tab?.id === activeTab
    ) {
      respond({ active: true });
      return;
    }
    if (
      message?.type === "CLIPS_INTERACTION" &&
      activeTab !== undefined &&
      sender.tab?.id === activeTab &&
      ["click", "input", "navigation"].includes(message.kind) &&
      typeof message.time === "number" &&
      interactions.length < 10000
    ) {
      interactions.push({
        kind: message.kind,
        time: message.time,
        ...(typeof message.target === "string" && /^[a-z]{1,30}$/.test(message.target)
          ? { target: message.target }
          : {}),
      });
    }
  });
  const recorder = new Recorder({
    async acquire(tabId) {
      const response = await chrome.runtime.sendMessage({ type: "CLIPS_CAPTURE_START", tabId });
      if (
        !response?.ok ||
        typeof response.streamId !== "string" ||
        typeof response.leaseId !== "string"
      )
        throw new Error(
          response?.error ||
            "Unable to start tab capture. Invoke the extension on the tab and try again.",
        );
      streamId = response.streamId;
      const leaseId = response.leaseId;
      return async () => {
        await chrome.runtime.sendMessage({ type: "CLIPS_CAPTURE_RELEASE", leaseId });
      };
    },
    async start() {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined")
        throw new Error("Tab recording is not supported in this context.");
      if (!streamId) throw new Error("No tab capture stream is available.");
      const stream = await captureTabStream(streamId);
      streamId = undefined;
      let recorder: MediaRecorder;
      try {
        recorder = new MediaRecorder(stream);
      } catch (error) {
        stream.getTracks().forEach((track) => track.stop());
        throw error;
      }
      const chunks: Blob[] = [];
      let failure: Error | undefined;
      recorder.addEventListener("dataavailable", (event) => {
        if (event.data.size) chunks.push(event.data);
      });
      recorder.addEventListener("error", () => {
        failure = new Error("Media recording failed.");
      });
      recorder.start(1000);
      return {
        stop: () =>
          new Promise<Blob>((resolve, reject) => {
            const finish = () => {
              stream.getTracks().forEach((track) => track.stop());
              if (failure) reject(failure);
              else if (!chunks.length) reject(new Error("No video was captured."));
              else resolve(new Blob(chunks, { type: recorder.mimeType || "video/webm" }));
            };
            if (recorder.state === "inactive") finish();
            else {
              recorder.addEventListener("stop", finish, { once: true });
              recorder.stop();
            }
          }),
      };
    },
    async save(blob) {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("clips-recordings", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("recordings");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const id = crypto.randomUUID();
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = database.transaction("recordings", "readwrite");
          tx.objectStore("recordings").put({ blob, interactions, createdAt: Date.now() }, id);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });
      } finally {
        database.close();
      }
      return id;
    },
  });
  return {
    startFromGesture(tabId: number) {
      interactions = [];
      return recorder.start(tabId).then(async () => {
        activeTab = tabId;
        await chrome.tabs
          .sendMessage(tabId, { type: "CLIPS_RECORDING_STATE", active: true })
          .catch(() => {});
      });
    },
    stop: async () => {
      const tabId = activeTab;
      activeTab = undefined;
      if (tabId !== undefined)
        await chrome.tabs
          .sendMessage(tabId, { type: "CLIPS_RECORDING_STATE", active: false })
          .catch(() => {});
      await recorder.stop();
    },
    save: () => recorder.save(),
  };
}
