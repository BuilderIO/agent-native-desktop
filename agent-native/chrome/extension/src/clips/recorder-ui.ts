import { createBrowserRecorder } from "./browser-recorder";
import { requestAccessFromGesture } from "./permissions";
import { listSavedClips, readSavedClip } from "./storage";

/** Mount in a persistent extension tab. The opener supplies the invoked tab ID. */
export function mountRecorder(root: HTMLElement, scriptPath: string) {
  const tabId = Number(new URL(location.href).searchParams.get("tabId"));
  const hasTab = Number.isInteger(tabId) && tabId > 0;
  const recorder = createBrowserRecorder();
  let origins: string[] = [];
  if (hasTab)
    void chrome.tabs
      .get(tabId)
      .then((tab) => {
        const url = new URL(tab.url || "");
        if (!["http:", "https:"].includes(url.protocol))
          throw new Error("Choose a web page to record.");
        origins = [`${url.protocol}//${url.hostname}/*`];
        access.disabled = false;
      })
      .catch((error) => {
        status.textContent = error instanceof Error ? error.message : String(error);
      });
  const heading = document.createElement("h1");
  heading.textContent = "Record tab";
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.textContent = "Allow access, then start recording.";
  const access = document.createElement("button");
  access.textContent = "Allow recording access";
  access.disabled = true;
  const start = document.createElement("button");
  start.textContent = "Start recording";
  start.disabled = true;
  const stop = document.createElement("button");
  stop.textContent = "Stop and save";
  stop.disabled = true;
  const video = document.createElement("video");
  video.controls = true;
  video.hidden = true;
  const download = document.createElement("a");
  download.textContent = "Download recording";
  download.hidden = true;
  download.download = "recording.webm";
  const listHeading = document.createElement("h2");
  listHeading.textContent = "Saved recordings";
  const listStatus = document.createElement("p");
  listStatus.setAttribute("role", "status");
  const list = document.createElement("ul");
  root.replaceChildren(
    heading,
    status,
    access,
    start,
    stop,
    listHeading,
    listStatus,
    list,
    video,
    download,
  );
  if (!hasTab) status.textContent = "Open the recorder from a web page to start a new recording.";
  let playbackUrl: string | undefined;
  let stoppedAwaitingSave = false;
  async function openSaved(id: string) {
    const saved = await readSavedClip(id);
    if (!saved) throw new Error("Saved recording could not be read.");
    if (playbackUrl) URL.revokeObjectURL(playbackUrl);
    playbackUrl = URL.createObjectURL(saved.blob);
    video.src = playbackUrl;
    video.hidden = false;
    download.href = playbackUrl;
    download.hidden = false;
  }
  async function refreshList() {
    const clips = await listSavedClips();
    list.replaceChildren();
    listStatus.textContent = clips.length ? "" : "No saved recordings yet.";
    for (const clip of clips) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.textContent = `${new Date(clip.createdAt).toLocaleString()} · ${(clip.size / 1024 / 1024).toFixed(1)} MB`;
      button.addEventListener("click", () => {
        void openSaved(clip.id).catch((error) => {
          listStatus.textContent = error instanceof Error ? error.message : String(error);
        });
      });
      item.append(button);
      list.append(item);
    }
  }
  const showListError = (error: unknown) => {
    listStatus.textContent = error instanceof Error ? error.message : String(error);
  };
  void refreshList().catch(showListError);
  access.addEventListener("click", () => {
    access.disabled = true;
    // Calling directly inside the handler preserves the permission request gesture.
    void requestAccessFromGesture(origins, scriptPath, tabId)
      .then(() => {
        status.textContent = "Ready to record.";
        start.disabled = false;
      })
      .catch((error) => {
        status.textContent = error instanceof Error ? error.message : String(error);
        access.disabled = false;
      });
  });
  start.addEventListener("click", () => {
    start.disabled = true;
    void recorder
      .startFromGesture(tabId)
      .then(() => {
        status.textContent = "Recording this tab.";
        stop.textContent = "Stop and save";
        stop.disabled = false;
      })
      .catch((error) => {
        status.textContent = error instanceof Error ? error.message : String(error);
        start.disabled = false;
      });
  });
  stop.addEventListener("click", () => {
    stop.disabled = true;
    status.textContent = "Saving recording…";
    const prepare = stoppedAwaitingSave
      ? Promise.resolve()
      : recorder.stop().then(() => {
          stoppedAwaitingSave = true;
        });
    void prepare
      .then(() => recorder.save())
      .then(async (id) => {
        stoppedAwaitingSave = false;
        await openSaved(id);
        void refreshList().catch(showListError);
        status.textContent = "Recording saved on this device.";
        start.disabled = false;
      })
      .catch((error) => {
        status.textContent = error instanceof Error ? error.message : String(error);
        if (stoppedAwaitingSave) {
          stop.textContent = "Retry save";
          stop.disabled = false;
        } else start.disabled = false;
      });
  });
  window.addEventListener(
    "pagehide",
    () => {
      if (playbackUrl) URL.revokeObjectURL(playbackUrl);
    },
    { once: true },
  );
}
