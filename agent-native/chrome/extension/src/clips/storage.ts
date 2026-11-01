export type SavedClip = {
  blob: Blob;
  createdAt: number;
  interactions: Array<{ kind: string; time: number; target?: string }>;
};
export type SavedClipSummary = { id: string; createdAt: number; size: number };

function openRecordings(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("clips-recordings", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("recordings");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function readSavedClip(id: string): Promise<SavedClip | undefined> {
  const db = await openRecordings();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("recordings", "readonly");
      const request = tx.objectStore("recordings").get(id);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export async function listSavedClips(): Promise<SavedClipSummary[]> {
  const db = await openRecordings();
  try {
    return await new Promise((resolve, reject) => {
      const clips: SavedClipSummary[] = [];
      const tx = db.transaction("recordings", "readonly");
      const request = tx.objectStore("recordings").openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const clip = cursor.value as SavedClip;
        if (
          typeof cursor.key === "string" &&
          clip?.blob instanceof Blob &&
          Number.isFinite(clip.createdAt)
        ) {
          clips.push({ id: cursor.key, createdAt: clip.createdAt, size: clip.blob.size });
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve(clips.sort((a, b) => b.createdAt - a.createdAt));
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
