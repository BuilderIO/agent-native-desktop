// NoteCraft's web build keeps notebooks in memory unless its page offers `playgroundFiles`.
// Serialized into the guest, this keeps them in the app's own browser storage on this Mac.
function installNoteFiles(origin: string) {
  const root = "browser:/NoteCraft/";
  const welcome = root + "welcome-to-notecraft/";
  const mine = root + "welcome-notes/";
  const settingsPath = root + ".notecraft/settings.toml";
  const welcomePageKey = "agent-native:notecraft:welcome-page";
  const readWelcomePage = () => {
    try {
      return window.localStorage?.getItem(welcomePageKey) ?? undefined;
    } catch {
      return undefined;
    }
  };
  const writeWelcomePage = (path: string | undefined) => {
    try {
      if (path) window.localStorage?.setItem(welcomePageKey, path);
      else window.localStorage?.removeItem(welcomePageKey);
    } catch {
      return;
    }
  };
  const unquoteToml = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed.startsWith('"')) {
      let out = "";
      for (let i = 1; i < trimmed.length; i++) {
        const ch = trimmed[i]!;
        if (ch === "\\" && i + 1 < trimmed.length) out += trimmed[++i]!;
        else if (ch === '"') break;
        else out += ch;
      }
      return out;
    }
    if (trimmed.startsWith("'")) {
      const end = trimmed.indexOf("'", 1);
      return end === -1 ? trimmed.slice(1) : trimmed.slice(1, end);
    }
    return trimmed.split("#")[0]!.trim();
  };
  const parseTopLevelKey = (line: string): [string, string] | undefined => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("[")) return undefined;
    if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
      const quote = trimmed[0]!;
      let i = 1;
      let key = "";
      while (i < trimmed.length) {
        const ch = trimmed[i]!;
        if (quote === '"' && ch === "\\" && i + 1 < trimmed.length) {
          key += trimmed[++i]!;
          i++;
          continue;
        }
        if (ch === quote) break;
        key += ch;
        i++;
      }
      if (trimmed[i] !== quote) return undefined;
      const rest = trimmed.slice(i + 1).trimStart();
      if (!rest.startsWith("=")) return undefined;
      return [key, unquoteToml(rest.slice(1))];
    }
    const eq = trimmed.indexOf("=");
    if (eq === -1) return undefined;
    return [trimmed.slice(0, eq).trim(), unquoteToml(trimmed.slice(eq + 1))];
  };
  const readTopLevelSetting = (text: string, targetKey: string): string | undefined => {
    for (const line of text.split(/\r?\n/)) {
      if (line.trimStart().startsWith("[")) break;
      const entry = parseTopLevelKey(line);
      if (entry?.[0] === targetKey) return entry[1];
    }
    return undefined;
  };
  const withDefaultTopLevelSetting = (text: string, key: string, value: string): string => {
    if (readTopLevelSetting(text, key) !== undefined) return text;
    const entry = `${key} = ${JSON.stringify(value)}\n`;
    if (!text) return entry;
    const lines = text.split(/(?<=\n)/);
    const section = lines.findIndex((line) => line.trimStart().startsWith("["));
    if (section === -1) return (text.endsWith("\n") ? text : text + "\n") + entry;
    const before = lines.slice(0, section).join("");
    const after = lines.slice(section).join("");
    const prefix = before && !before.endsWith("\n") ? before + "\n" : before;
    return prefix + entry + after;
  };
  const isWelcomeNotebookPath = (value: string) => {
    const normalized = value
      .trim()
      .replaceAll("\\", "/")
      .replace(/^\/?NoteCraft\//, "");
    return (
      normalized === "welcome-to-notecraft" ||
      normalized.startsWith("welcome-to-notecraft/") ||
      normalized === "welcome-notes" ||
      normalized.startsWith("welcome-notes/")
    );
  };
  const settle = <T>(request: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      request.addEventListener("success", () => resolve(request.result));
      request.addEventListener("error", () => reject(request.error));
    });
  const request = indexedDB.open("agent-native-notes", 1);
  request.addEventListener("upgradeneeded", () => request.result.createObjectStore("files"));
  const opening = settle(request);
  let unsaved = false;
  let pending = 0;
  let openFailed = false;
  let failureCount = 0;
  const writeSeq = new Map<string, number>();
  const failedSeq = new Map<string, number>();
  const hasFailed = () => openFailed || failedSeq.size > 0;
  let stopped = false;
  let reopenShown = false;
  let waiting = false;
  let timedOut = false;
  let locked = false;
  let waitTimer: number | undefined;
  let lockTimer: number | undefined;
  let finishReopen: (() => void) | undefined;
  let notice: HTMLParagraphElement | undefined;
  let message: HTMLSpanElement | undefined;
  const lockReopen = () => {
    locked = true;
    window.clearTimeout(lockTimer);
    lockTimer = window.setTimeout(() => {
      lockTimer = undefined;
      locked = false;
    }, 1_000);
  };
  // Reuse one fixed notice and swap only its text span so later failures never cover Reopen or drop focus.
  const showNotice = (text: string) => {
    const previous = message?.textContent;
    if (!notice || !message) {
      notice = document.createElement("p");
      notice.setAttribute("role", "alert");
      notice.style.cssText =
        "position:fixed;inset:0 0 auto;z-index:2147483647;margin:0;padding:10px 16px;background:#b3261e;color:#fff;font:14px system-ui";
      message = document.createElement("span");
      notice.append(message);
      document.body.append(notice);
    }
    message.textContent = text;
    if (reopenShown && previous !== text) lockReopen();
    return notice;
  };
  const stoppedText = () =>
    unsaved || hasFailed()
      ? "NoteCraft stopped working and your last words weren't saved. Write them down before you reopen it."
      : timedOut
        ? "NoteCraft stopped working and your last words may not be saved. Write them down before you reopen it."
        : "NoteCraft stopped working. Anything you type now is lost.";
  const fail = (error: unknown) => {
    // oxlint-disable-next-line effecttsgo/global-console -- Serialized guest code runs in an isolated browser frame without Effect.
    window.console.error("Could not save notes", error);
    failureCount++;
    if (stopped) return void showNotice(stoppedText());
    if (notice) return;
    showNotice(
      "Your notes can't be saved right now. Copy them somewhere else before you close this tab.",
    );
  };
  opening.catch((error) => {
    openFailed = true;
    fail(error);
  });
  const change = async (
    work: (files: IDBObjectStore) => void,
    options?: { paths?: string[]; erasePrefix?: string; after?: (() => void) | undefined },
  ) => {
    pending++;
    const paths = options?.paths ?? [];
    const seqs = paths.map((path) => {
      const next = (writeSeq.get(path) ?? 0) + 1;
      writeSeq.set(path, next);
      return [path, next] as const;
    });
    try {
      const transaction = (await opening).transaction("files", "readwrite");
      work(transaction.objectStore("files"));
      await new Promise<void>((resolve, reject) => {
        transaction.addEventListener("complete", () => resolve());
        transaction.addEventListener("abort", () => reject(transaction.error));
      });
      for (const [path, seq] of seqs) {
        if ((failedSeq.get(path) ?? 0) <= seq) failedSeq.delete(path);
      }
      if (options?.erasePrefix) {
        const prefix = options.erasePrefix;
        for (const path of failedSeq.keys()) {
          if (path === prefix || path.startsWith(prefix + "/")) failedSeq.delete(path);
        }
      }
      if (!stopped && !hasFailed() && notice) {
        notice.remove();
        notice = undefined;
        message = undefined;
      }
      options?.after?.();
    } catch (error) {
      for (const [path, seq] of seqs) {
        failedSeq.set(path, Math.max(failedSeq.get(path) ?? 0, seq));
      }
      fail(error);
    } finally {
      if (--pending === 0) finishReopen?.();
    }
  };

  // Deleting a page, section or notebook names only its folder.
  const erase = (path: string) =>
    void change(
      (files) => {
        files.delete(path);
        files.delete(IDBKeyRange.bound(path + "/", path + "0", false, true));
      },
      {
        paths: [path],
        erasePrefix: path,
        after: () => {
          const saved = readWelcomePage();
          if (saved && (saved === path || saved.startsWith(path + "/")))
            writeWelcomePage(undefined);
        },
      },
    );

  // Its web build can't start the thread that autosaves a page, so press its Save shortcut instead.
  let saving: number | undefined;
  const mac = navigator.platform.startsWith("Mac");
  const press = (type: string, pressed: boolean) =>
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent(type, {
        key: "s",
        code: "KeyS",
        // NoteCraft ignores a key without it.
        keyCode: 83,
        metaKey: pressed && mac,
        ctrlKey: pressed && !mac,
        bubbles: true,
      }),
    );
  const save = () => {
    press("keydown", true);
    window.setTimeout(() => press("keyup", false), 50);
  };
  const saveWhenIdle = () => {
    window.clearTimeout(saving);
    saving = window.setTimeout(() => {
      save();
      if (unsaved) saveWhenIdle();
    }, 600);
  };
  // It ignores keys once the person clicks elsewhere, such as in the chat, so save on the way there.
  document.documentElement.addEventListener("pointerleave", () => {
    if (!stopped && unsaved) save();
  });
  for (const type of ["keydown", "pointerdown", "pointermove"])
    window.addEventListener(
      type,
      (event) => {
        if (stopped || !unsaved || !event.isTrusted) return;
        // A click can stop it, as File does, so the words typed just before have to go first.
        if (type === "pointerdown") save();
        saveWhenIdle();
      },
      true,
    );

  // Once its code stops, the page still looks normal but takes no more input.
  window.addEventListener("error", (event) => {
    if (stopped || !(event.error instanceof WebAssembly.RuntimeError)) return;
    stopped = true;
    window.clearTimeout(saving);
    const reopen = document.createElement("button");
    reopen.type = "button";
    reopen.textContent = "Reopen NoteCraft";
    reopen.style.cssText =
      "margin-left:12px;padding:2px 10px;border:1px solid;border-radius:6px;background:none;color:inherit;font:inherit;cursor:pointer";
    let ignoreRepeatedKeyClick = false;
    reopen.addEventListener("keydown", (keyEvent) => {
      if (keyEvent.key !== "Enter" && keyEvent.key !== " ") return;
      if (keyEvent.repeat) {
        keyEvent.preventDefault();
        ignoreRepeatedKeyClick = true;
        return;
      }
      ignoreRepeatedKeyClick = false;
      if (waiting || locked) keyEvent.preventDefault();
    });
    reopen.addEventListener("keyup", (keyEvent) => {
      if (keyEvent.key === "Enter" || keyEvent.key === " ") ignoreRepeatedKeyClick = false;
    });
    reopen.addEventListener("click", () => {
      if (ignoreRepeatedKeyClick) {
        ignoreRepeatedKeyClick = false;
        return;
      }
      if (waiting || locked) return;
      if (!pending || timedOut) return window.location.reload();
      // Let a running write finish before reopening, up to 5 seconds so a stuck write can't trap the page.
      waiting = true;
      reopen.textContent = "Saving…";
      const before = failureCount;
      finishReopen = () => {
        window.clearTimeout(waitTimer);
        waitTimer = undefined;
        waiting = false;
        finishReopen = undefined;
        if (failureCount === before) return window.location.reload();
        reopen.textContent = "Reopen NoteCraft";
        lockReopen();
      };
      waitTimer = window.setTimeout(() => {
        waitTimer = undefined;
        waiting = false;
        finishReopen = undefined;
        timedOut = true;
        showNotice(stoppedText());
        reopen.textContent = "Reopen anyway";
        lockReopen();
      }, 5_000);
    });
    showNotice(stoppedText()).append(reopen);
    reopenShown = true;
  });

  // NoteCraft reinstalls its Welcome notebook at every start, over anything written in it. Its first
  // batch of writes is that install. Later changes go to a notebook of their own, which it leaves alone.
  const stock = new Map<string, Uint8Array>();
  let installing: boolean | undefined;
  const kept = new Set<string>();
  const folders = new Map<string, string>();
  const taken = (folder: string) => [...kept].some((path) => path.startsWith(folder + "/"));
  const split = (path: string) =>
    /^(?:(.*?)\/)?((?:assets\/)?[^/]+)$/.exec(path.slice(welcome.length))!.slice(1);
  // Everything to store for one change: the file, and once per page its pictures and its headings.
  const copies = (path: string, bytes: Uint8Array) => {
    const [folder = "", file = ""] = split(path);
    const files = new Map<string, Uint8Array>();
    const heading = (at: string) => {
      const name = at + "_node.toml";
      const content = stock.get(welcome + name);
      if (!content || kept.has(mine + name)) return;
      kept.add(mine + name);
      const titled = new TextDecoder()
        .decode(content)
        .replace(/^title\s*=.*$/m, 'title = "Welcome notes"');
      files.set(mine + name, at ? content : new TextEncoder().encode(titled));
    };
    heading("");
    const parts = folder.split("/");
    for (let depth = 1; depth <= parts.length; depth++)
      heading(parts.slice(0, depth).join("/") + "/");
    if (!folder || file === "_node.toml")
      return files.set(mine + path.slice(welcome.length), bytes);
    let to = folders.get(folder);
    if (!to) {
      to = mine + folder;
      for (let copy = 2; taken(to); copy++) to = mine + folder + "-" + copy;
      folders.set(folder, to);
      const page = welcome + folder + "/";
      for (const [name, content] of stock)
        if (name.startsWith(page + "assets/"))
          files.set(to + "/" + name.slice(page.length), content);
    }
    return files.set(to + "/" + file, bytes);
  };
  let openFile: ((file: { name: string; path: string }) => void) | undefined;
  let loaded = false;
  let reopenedWelcome = false;
  const openWelcomePage = () => {
    if (reopenedWelcome || !loaded || !openFile) return;
    reopenedWelcome = true;
    const page = readWelcomePage();
    if (!page) return;
    if (!page.startsWith(mine) || !kept.has(page)) return writeWelcomePage(undefined);
    openFile({ name: "", path: page });
  };
  Object.assign(globalThis, {
    playgroundFiles: {
      onOpen(callback: (file: { name: string; path: string }) => void) {
        openFile = callback;
        openWelcomePage();
      },
      async files(prefix: string) {
        const paths = await settle(
          (await opening).transaction("files").objectStore("files").getAllKeys(),
        );
        for (const path of paths) kept.add(String(path));
        loaded = true;
        openWelcomePage();
        const list = [...kept].filter((path) => path.startsWith(prefix + "/"));
        if (settingsPath.startsWith(prefix + "/") && !kept.has(settingsPath))
          list.push(settingsPath);
        return list;
      },
      async read(path: string) {
        const stored = await settle<unknown>(
          (await opening).transaction("files").objectStore("files").get(path),
        );
        if (path !== settingsPath) return stored;
        // Web NoteCraft cannot load external fonts; default new pages to its built-in interface font.
        const text = ArrayBuffer.isView(stored) ? new TextDecoder().decode(stored) : "";
        const updated = withDefaultTopLevelSetting(text, "new_page_body_font", "interface");
        if (updated === text && stored !== undefined) return stored;
        return new TextEncoder().encode(updated);
      },
      write(path: string, bytes: Uint8Array) {
        if (!path.startsWith(welcome)) {
          let after: (() => void) | undefined;
          if (path === settingsPath) {
            const lastPage = readTopLevelSetting(new TextDecoder().decode(bytes), "last_page");
            if (lastPage && !isWelcomeNotebookPath(lastPage))
              after = () => writeWelcomePage(undefined);
          } else if (!path.startsWith(root + ".") && !path.endsWith(".ocr.json")) {
            if (path.startsWith(mine)) {
              const rel = path.slice(mine.length);
              if (rel.includes("/") && !rel.endsWith("/_node.toml") && !rel.includes("/assets/"))
                after = () => writeWelcomePage(path);
            } else {
              after = () => writeWelcomePage(undefined);
            }
          }
          return void change((files) => files.put(bytes, path), { paths: [path], after });
        }
        if (installing === undefined) {
          installing = true;
          window.setTimeout(() => (installing = false));
        }
        if (installing) return void stock.set(path, bytes);
        // Text it recognized in its own pictures is not something the person wrote.
        if (path.endsWith(".ocr.json")) return;
        const [folder = "", file = ""] = split(path);
        const added = copies(path, bytes);
        const pageDir =
          folder && file !== "_node.toml" && !file.startsWith("assets/")
            ? folders.get(folder)
            : undefined;
        const target = pageDir ? pageDir + "/" + file : undefined;
        void change((files) => added.forEach((content, to) => files.put(content, to)), {
          paths: [...added.keys()],
          after: target ? () => writeWelcomePage(target) : undefined,
        });
      },
      remove(path: string) {
        if (!path.startsWith(welcome)) return erase(path);
        const [folder = "", file = ""] = split(path);
        const page = folders.get(folder);
        if (page) return erase(page + "/" + file);
        const gone = path.slice(welcome.length);
        for (const [from, to] of folders)
          if (from === gone || from.startsWith(gone + "/")) {
            folders.delete(from);
            erase(to);
          }
      },
      setUnsaved(value: boolean) {
        unsaved = value;
        if (value) saveWhenIdle();
        else window.clearTimeout(saving);
      },
    },
  });
  if (window.parent === window) return;
  window.addEventListener("message", (event) => {
    const data = event.data as { channel?: unknown; syncId?: unknown } | null;
    if (event.source !== window.parent || event.origin !== origin) return;
    if (data?.channel !== "agent-native:dirty" || typeof data.syncId !== "number") return;
    window.parent.postMessage(
      { channel: data.channel, syncId: data.syncId, dirty: unsaved || hasFailed() || pending > 0 },
      origin,
    );
  });
}

export function noteFilesScript(origin: string) {
  const target = JSON.stringify(origin).replaceAll("<", "\\u003c");
  return `<script>(${installNoteFiles.toString()})(${target});</script>`;
}
