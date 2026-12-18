(function () {
  "use strict";

  const ARCHIVE_STORAGE_KEY = "browserTools.tabCleanup.archive";
  const DEFAULT_INACTIVE_MS = 24 * 60 * 60 * 1000;
  const MAX_HISTORY_FETCH = 200;
  const MAX_HISTORY_RENDER = 50;

  const INACTIVE_THRESHOLDS = [
    { id: "1h", label: "1h", ms: 60 * 60 * 1000 },
    { id: "24h", label: "24h", ms: 24 * 60 * 60 * 1000 },
    { id: "7d", label: "7d", ms: 7 * 24 * 60 * 60 * 1000 },
    { id: "30d", label: "30d", ms: 30 * 24 * 60 * 60 * 1000 },
  ];

  const HISTORY_PRESETS = [
    { id: "any", label: "Any" },
    { id: "today", label: "Today" },
    { id: "7d", label: "7d" },
    { id: "30d", label: "30d" },
  ];

  const DIRTY_HOSTS = new Set([
    "meet.google.com",
    "forms.google.com",
    "docs.google.com",
    "sheets.google.com",
    "slides.google.com",
    "teams.microsoft.com",
    "app.gather.town",
  ]);

  const DIRTY_PATH_RE =
    /(?:^|\/)(?:compose|new|edit|editor|draft|drafts|checkout|cart|payment|billing|signin|login|oauth|authorize|sso|verify|2fa|submit|wizard)(?:\/|$)/i;
  const DIRTY_QUERY_HASH_RE =
    /[?&#](?:compose|draft|eventedit|mode=edit|action=edit|editing=1|editing=true)(?:=|&|#|$)/i;
  const UNSAVED_TITLE_RE = /^(?:[*●•]\s)|(?:\bunsaved\b)/i;
  const TRUNCATE_STYLE = {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  };
  const SPLIT_ROW_STYLE = { alignItems: "center", justifyContent: "space-between" };

  function notifyDone(api, message) {
    if (api && typeof api.done === "function") {
      api.done(message);
    }
  }

  function notifyFail(api, error) {
    if (api && typeof api.fail === "function") {
      api.fail(formatError(error, "Unexpected error."));
    }
  }

  function formatError(err, fallback) {
    if (typeof err === "string" && err.trim()) return err.trim();
    if (err && typeof err.message === "string" && err.message.trim()) return err.message.trim();
    return fallback;
  }

  function clearNode(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function createEl(doc, tag, props, children) {
    const node = doc.createElement(tag);
    if (props) {
      if (props.className) node.className = props.className;
      if (props.text !== undefined) node.textContent = String(props.text);
      if (props.type) node.type = props.type;
      if (props.value !== undefined) node.value = props.value;
      if (props.placeholder) node.placeholder = props.placeholder;
      if (props.checked !== undefined) node.checked = Boolean(props.checked);
      if (props.disabled !== undefined) node.disabled = Boolean(props.disabled);
      if (props.attrs) {
        for (const [key, val] of Object.entries(props.attrs)) {
          if (val !== undefined && val !== null) {
            node.setAttribute(key, String(val));
          }
        }
      }
      if (props.style) {
        for (const [key, val] of Object.entries(props.style)) {
          node.style[key] = val;
        }
      }
      if (props.on) {
        for (const [eventName, handler] of Object.entries(props.on)) {
          node.addEventListener(eventName, handler);
        }
      }
    }
    if (children) {
      for (const child of children) {
        if (child) node.appendChild(child);
      }
    }
    return node;
  }

  function parseSafeHttpUrl(rawUrl) {
    if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function formatHost(rawUrl) {
    const parsed = parseSafeHttpUrl(rawUrl);
    if (!parsed) return "";
    return parsed.hostname.replace(/^www\./i, "");
  }

  function canonicalizeUrl(rawUrl) {
    const parsed = parseSafeHttpUrl(rawUrl);
    if (!parsed) return null;
    const pathname = parsed.pathname || "/";
    const hash = parsed.hash.startsWith("#/") || parsed.hash.startsWith("#!") ? parsed.hash : "";
    return `${parsed.origin}${pathname}${parsed.search}${hash}`;
  }

  function duplicateKey(tab) {
    const canonical = canonicalizeUrl(tab.url);
    if (!canonical) return null;
    const container = typeof tab.cookieStoreId === "string" ? tab.cookieStoreId : "";
    return `${container}\0${canonical}`;
  }

  function formatRelativeAge(ageMs) {
    if (typeof ageMs !== "number" || !Number.isFinite(ageMs) || ageMs < 0) return "";
    const minutes = Math.floor(ageMs / 60000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h`;
    const days = Math.floor(hours / 24);
    return `${days}d`;
  }

  function formatTimestamp(ms, now) {
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "";
    const diff = now - ms;
    if (diff >= 0 && diff < 24 * 60 * 60 * 1000) {
      const age = formatRelativeAge(diff);
      return age === "just now" ? "just now" : `${age} ago`;
    }
    const d = new Date(ms);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function getDirtyRiskReason(tab, parsedUrl) {
    if (tab.dirty === true) return "dirty: unsaved changes";
    if (tab.attention === true) return "dirty: needs attention";
    if (
      tab.sharingState &&
      (tab.sharingState.camera || tab.sharingState.microphone || tab.sharingState.screen)
    ) {
      return "dirty: sharing media";
    }
    if (tab.status === "loading") return "dirty: page loading";
    if (typeof tab.title === "string" && UNSAVED_TITLE_RE.test(tab.title.trim())) {
      return "dirty: unsaved title";
    }
    if (parsedUrl) {
      const host = parsedUrl.hostname.toLowerCase();
      if (DIRTY_HOSTS.has(host)) return "dirty: live editor or call";
      if (
        (host === "zoom.us" || host.endsWith(".zoom.us")) &&
        /^\/(?:wc|j)\//i.test(parsedUrl.pathname)
      ) {
        return "dirty: live meeting";
      }
      if (
        DIRTY_PATH_RE.test(parsedUrl.pathname) ||
        DIRTY_QUERY_HASH_RE.test(`${parsedUrl.search}${parsedUrl.hash}`)
      ) {
        return "dirty: active form or editor";
      }
    }
    return null;
  }

  function getProtectionReason(tab, activeTabId) {
    if (!tab || typeof tab.id !== "number") return "unavailable";
    if (tab.incognito === true) return "private";
    if (tab.active === true || (typeof activeTabId === "number" && tab.id === activeTabId)) {
      return "active";
    }
    if (tab.pinned === true) return "pinned";
    if (tab.audible === true) return "audible";
    const parsedUrl = parseSafeHttpUrl(tab.url);
    if (!parsedUrl) return "internal page";
    const dirtyReason = getDirtyRiskReason(tab, parsedUrl);
    if (dirtyReason) return dirtyReason;
    return null;
  }

  function keeperRank(protectionReason) {
    if (protectionReason === "active") return 4;
    if (protectionReason === "pinned") return 3;
    if (protectionReason === "audible") return 2;
    if (protectionReason !== null) return 1;
    return 0;
  }

  function compareKeepers(a, b) {
    if (a.rank !== b.rank) return b.rank - a.rank;
    const aTime = typeof a.tab.lastAccessed === "number" ? a.tab.lastAccessed : -1;
    const bTime = typeof b.tab.lastAccessed === "number" ? b.tab.lastAccessed : -1;
    if (aTime !== bTime) return bTime - aTime;
    const aIndex = typeof a.tab.index === "number" ? a.tab.index : Number.MAX_SAFE_INTEGER;
    const bIndex = typeof b.tab.index === "number" ? b.tab.index : Number.MAX_SAFE_INTEGER;
    if (aIndex !== bIndex) return aIndex - bIndex;
    return a.tab.id - b.tab.id;
  }

  function analyzeTabs(tabs, options) {
    const now = options.now;
    const inactiveMs = options.inactiveMs;
    const activeTabId = options.activeTabId;
    const protectionById = new Map();
    const protectedTabs = [];
    const duplicateGroups = new Map();

    for (const tab of tabs) {
      const reason = getProtectionReason(tab, activeTabId);
      if (typeof tab?.id === "number") {
        protectionById.set(tab.id, reason);
      }
      if (reason !== null) {
        protectedTabs.push({
          id: typeof tab?.id === "number" ? tab.id : null,
          title:
            (typeof tab?.title === "string" && tab.title.trim()) ||
            formatHost(tab?.url) ||
            (typeof tab?.url === "string" && tab.url) ||
            "Untitled tab",
          reason,
        });
      }
      if (!tab || typeof tab.id !== "number" || tab.incognito === true) continue;
      const key = duplicateKey(tab);
      if (!key) continue;
      let group = duplicateGroups.get(key);
      if (!group) {
        group = [];
        duplicateGroups.set(key, group);
      }
      group.push({ tab, rank: keeperRank(reason) });
    }

    const duplicateIds = new Set();
    for (const group of duplicateGroups.values()) {
      if (group.length < 2) continue;
      group.sort(compareKeepers);
      for (let i = 1; i < group.length; i += 1) {
        const entry = group[i];
        if (protectionById.get(entry.tab.id) === null) {
          duplicateIds.add(entry.tab.id);
        }
      }
    }

    const candidates = [];
    for (const tab of tabs) {
      if (!tab || typeof tab.id !== "number") continue;
      if (protectionById.get(tab.id) !== null) continue;
      const canonical = canonicalizeUrl(tab.url);
      if (!canonical) continue;

      const isDuplicate = duplicateIds.has(tab.id);
      const hasLastAccessed =
        typeof tab.lastAccessed === "number" && Number.isFinite(tab.lastAccessed);
      const ageMs = hasLastAccessed ? Math.max(0, now - tab.lastAccessed) : null;
      const isInactive = ageMs !== null && ageMs >= inactiveMs;

      if (!isDuplicate && !isInactive) continue;

      const reasons = [];
      if (isDuplicate) reasons.push("duplicate");
      if (isInactive) reasons.push("inactive");

      candidates.push({
        id: tab.id,
        title: (typeof tab.title === "string" && tab.title.trim()) || formatHost(tab.url),
        url: tab.url,
        canonicalUrl: canonical,
        host: formatHost(tab.url),
        lastAccessed: hasLastAccessed ? tab.lastAccessed : null,
        ageMs,
        cookieStoreId: typeof tab.cookieStoreId === "string" ? tab.cookieStoreId : null,
        isDuplicate,
        isInactive,
        reasons,
      });
    }

    candidates.sort((a, b) => {
      if (a.isDuplicate !== b.isDuplicate) return a.isDuplicate ? -1 : 1;
      if (a.isDuplicate && b.isDuplicate && a.canonicalUrl !== b.canonicalUrl) {
        return a.canonicalUrl.localeCompare(b.canonicalUrl);
      }
      const aTime = a.lastAccessed === null ? Number.MAX_SAFE_INTEGER : a.lastAccessed;
      const bTime = b.lastAccessed === null ? Number.MAX_SAFE_INTEGER : b.lastAccessed;
      if (aTime !== bTime) return aTime - bTime;
      return a.id - b.id;
    });

    return { candidates, protectedTabs, totalTabs: tabs.length };
  }

  function sanitizeArchive(raw) {
    if (!Array.isArray(raw)) return [];
    const batches = [];
    for (const item of raw) {
      if (!item || typeof item !== "object" || typeof item.id !== "string") continue;
      if (!Array.isArray(item.tabs)) continue;
      const cleanTabs = [];
      for (const entry of item.tabs) {
        if (!entry || typeof entry !== "object") continue;
        if (!parseSafeHttpUrl(entry.url)) continue;
        cleanTabs.push({
          title: (typeof entry.title === "string" && entry.title.trim()) || formatHost(entry.url),
          url: entry.url,
          host: formatHost(entry.url),
          reasons: Array.isArray(entry.reasons)
            ? entry.reasons.filter((r) => typeof r === "string")
            : [],
          lastAccessed:
            typeof entry.lastAccessed === "number" && Number.isFinite(entry.lastAccessed)
              ? entry.lastAccessed
              : null,
          cookieStoreId: typeof entry.cookieStoreId === "string" ? entry.cookieStoreId : null,
        });
      }
      if (cleanTabs.length === 0) continue;
      batches.push({
        id: item.id,
        createdAt:
          typeof item.createdAt === "number" && Number.isFinite(item.createdAt)
            ? item.createdAt
            : 0,
        tabs: cleanTabs,
      });
    }
    return batches;
  }

  async function readArchive(browser) {
    if (!browser || !browser.storage || !browser.storage.local) return [];
    const stored = await browser.storage.local.get(ARCHIVE_STORAGE_KEY);
    return sanitizeArchive(stored ? stored[ARCHIVE_STORAGE_KEY] : null);
  }

  async function writeArchive(browser, batches) {
    if (!browser || !browser.storage || !browser.storage.local) {
      throw new Error("Local archive storage is unavailable.");
    }
    await browser.storage.local.set({ [ARCHIVE_STORAGE_KEY]: batches });
  }

  let batchCounter = 0;

  function createBatchId(now) {
    batchCounter += 1;
    return `batch-${now}-${batchCounter}`;
  }

  async function openRecoverableTab(browser, entry, active) {
    if (!parseSafeHttpUrl(entry.url)) {
      throw new Error("Refused to open non-HTTP URL.");
    }
    const createProps = { url: entry.url, active: Boolean(active) };
    if (entry.cookieStoreId && entry.cookieStoreId !== "firefox-default") {
      try {
        return await browser.tabs.create({
          ...createProps,
          cookieStoreId: entry.cookieStoreId,
        });
      } catch {
        return browser.tabs.create(createProps);
      }
    }
    return browser.tabs.create(createProps);
  }

  function formatCandidateReasons(candidate) {
    const parts = [];
    if (candidate.host) parts.push(candidate.host);
    if (candidate.isDuplicate) parts.push("Duplicate");
    if (candidate.isInactive) {
      const age = formatRelativeAge(candidate.ageMs);
      parts.push(age ? `Inactive ${age}` : "Inactive");
    }
    return parts.join(" - ");
  }

  function cleanup(api) {
    const browser = api && api.browser;
    const root = api && api.root;
    const doc = (root && root.ownerDocument) || document;
    const activeTabId = api && api.tab && typeof api.tab.id === "number" ? api.tab.id : null;

    let disposed = false;
    let loadSeq = 0;
    let busy = false;
    let filter = "all";
    let inactiveMs = DEFAULT_INACTIVE_MS;
    let showProtected = false;
    let lastBatchId = null;
    let analysis = { candidates: [], protectedTabs: [], totalTabs: 0 };
    let selectedIds = new Set();
    let archiveBatches = [];
    let statusMessage = "";

    function getVisibleCandidates() {
      if (filter === "duplicates") {
        return analysis.candidates.filter((c) => c.isDuplicate);
      }
      if (filter === "inactive") {
        return analysis.candidates.filter((c) => c.isInactive);
      }
      return analysis.candidates;
    }

    function getVisibleSelected() {
      return getVisibleCandidates().filter((c) => selectedIds.has(c.id));
    }

    async function refresh(preserveSelection) {
      if (!browser || !browser.tabs || typeof browser.tabs.query !== "function") {
        statusMessage = "Tabs API is unavailable.";
        render();
        notifyFail(api, statusMessage);
        return;
      }
      const seq = ++loadSeq;
      try {
        const [rawTabs, archive] = await Promise.all([
          browser.tabs.query({ currentWindow: true }),
          readArchive(browser).catch(() => []),
        ]);
        if (disposed || seq !== loadSeq) return;
        const tabs = Array.isArray(rawTabs) ? rawTabs : [];
        const liveActive = tabs.find((t) => t && t.active && typeof t.id === "number");
        const nextActiveId = liveActive ? liveActive.id : activeTabId;
        analysis = analyzeTabs(tabs, {
          now: Date.now(),
          inactiveMs,
          activeTabId: nextActiveId,
        });
        archiveBatches = archive;
        if (lastBatchId && !archiveBatches.some((b) => b.id === lastBatchId)) {
          lastBatchId = null;
        }
        const nextCandidateIds = new Set(analysis.candidates.map((c) => c.id));
        if (preserveSelection) {
          const retained = new Set();
          for (const id of selectedIds) {
            if (nextCandidateIds.has(id)) retained.add(id);
          }
          selectedIds = retained;
        } else {
          selectedIds = nextCandidateIds;
        }
        render();
      } catch (err) {
        if (disposed || seq !== loadSeq) return;
        statusMessage = formatError(err, "Could not inspect open tabs.");
        render();
        notifyFail(api, statusMessage);
      }
    }

    async function archiveAndCloseSelected() {
      if (busy) return;
      const chosen = getVisibleSelected();
      if (chosen.length === 0) return;

      if (
        !browser ||
        !browser.storage ||
        !browser.storage.local ||
        typeof browser.storage.local.get !== "function" ||
        typeof browser.storage.local.set !== "function"
      ) {
        statusMessage = "Local archive storage is unavailable. No tabs were closed.";
        render();
        notifyFail(api, statusMessage);
        return;
      }
      if (!browser.tabs || typeof browser.tabs.remove !== "function") {
        statusMessage = "Tabs API cannot close tabs in this context.";
        render();
        notifyFail(api, statusMessage);
        return;
      }

      busy = true;
      render();
      try {
        const rawLiveTabs = await browser.tabs.query({ currentWindow: true });
        if (disposed) return;
        const liveTabs = Array.isArray(rawLiveTabs) ? rawLiveTabs : [];
        const liveById = new Map();
        let liveActiveId = activeTabId;
        for (const t of liveTabs) {
          if (t && typeof t.id === "number") {
            liveById.set(t.id, t);
            if (t.active) liveActiveId = t.id;
          }
        }

        const verified = [];
        let skippedCount = 0;
        for (const candidate of chosen) {
          const live = liveById.get(candidate.id);
          if (!live) {
            skippedCount += 1;
            continue;
          }
          if (getProtectionReason(live, liveActiveId) !== null) {
            skippedCount += 1;
            continue;
          }
          if (canonicalizeUrl(live.url) !== candidate.canonicalUrl) {
            skippedCount += 1;
            continue;
          }
          verified.push({
            id: live.id,
            title:
              (typeof live.title === "string" && live.title.trim()) ||
              candidate.title ||
              formatHost(live.url),
            url: live.url,
            host: formatHost(live.url),
            reasons: candidate.reasons,
            lastAccessed:
              typeof live.lastAccessed === "number" ? live.lastAccessed : candidate.lastAccessed,
            cookieStoreId:
              typeof live.cookieStoreId === "string" ? live.cookieStoreId : candidate.cookieStoreId,
          });
        }

        if (verified.length === 0) {
          busy = false;
          statusMessage = "Selected tabs changed or became protected. Review the updated list.";
          await refresh(false);
          notifyFail(api, statusMessage);
          return;
        }

        const now = Date.now();
        const batch = {
          id: createBatchId(now),
          createdAt: now,
          tabs: verified.map((entry) => ({
            title: entry.title,
            url: entry.url,
            host: entry.host,
            reasons: entry.reasons,
            lastAccessed: entry.lastAccessed,
            cookieStoreId: entry.cookieStoreId,
          })),
        };

        // Persist recovery URLs before closing any tab so failure never loses tabs.
        const currentArchive = await readArchive(browser);
        await writeArchive(browser, [batch, ...currentArchive]);

        await browser.tabs.remove(verified.map((entry) => entry.id));
        if (disposed) return;

        lastBatchId = batch.id;
        busy = false;
        const countLabel = verified.length === 1 ? "1 tab" : `${verified.length} tabs`;
        statusMessage =
          skippedCount > 0
            ? `Archived and closed ${countLabel} (${skippedCount} skipped after safety check).`
            : `Archived and closed ${countLabel}.`;
        await refresh(false);
        notifyDone(api, statusMessage);
      } catch (err) {
        if (disposed) return;
        busy = false;
        statusMessage = formatError(err, "Could not archive and close tabs.");
        await refresh(true);
        notifyFail(api, statusMessage);
      }
    }

    async function restoreFromArchive(batchId, singleIndex) {
      if (busy) return;
      if (!browser || !browser.tabs || typeof browser.tabs.create !== "function") {
        statusMessage = "Tabs API cannot restore tabs in this context.";
        render();
        notifyFail(api, statusMessage);
        return;
      }

      busy = true;
      render();
      try {
        const currentArchive = await readArchive(browser);
        const batchIndex = currentArchive.findIndex((b) => b.id === batchId);
        if (batchIndex < 0) {
          busy = false;
          archiveBatches = currentArchive;
          statusMessage = "Archive entry was already restored or removed.";
          render();
          return;
        }

        const batch = currentArchive[batchIndex];
        const targetIndices =
          typeof singleIndex === "number"
            ? singleIndex >= 0 && singleIndex < batch.tabs.length
              ? [singleIndex]
              : []
            : batch.tabs.map((_, idx) => idx);

        const restoredIndices = new Set();
        let failedCount = 0;
        for (const idx of targetIndices) {
          try {
            await openRecoverableTab(browser, batch.tabs[idx], false);
            restoredIndices.add(idx);
          } catch {
            failedCount += 1;
          }
        }

        const remainingTabs = batch.tabs.filter((_, idx) => !restoredIndices.has(idx));
        const nextArchive = [];
        for (let i = 0; i < currentArchive.length; i += 1) {
          if (i !== batchIndex) {
            nextArchive.push(currentArchive[i]);
          } else if (remainingTabs.length > 0) {
            nextArchive.push({ ...batch, tabs: remainingTabs });
          }
        }

        await writeArchive(browser, nextArchive);
        if (disposed) return;

        archiveBatches = nextArchive;
        if (lastBatchId === batchId && remainingTabs.length === 0) {
          lastBatchId = null;
        }
        busy = false;

        const restoredCount = restoredIndices.size;
        if (failedCount > 0) {
          statusMessage =
            restoredCount > 0
              ? `Restored ${restoredCount} tab(s); ${failedCount} failed and stayed in archive.`
              : `Could not restore ${failedCount} tab(s); URLs remain in archive.`;
          await refresh(true);
          notifyFail(api, statusMessage);
        } else {
          const label = restoredCount === 1 ? "1 archived tab" : `${restoredCount} archived tabs`;
          statusMessage = `Restored ${label}.`;
          await refresh(true);
          notifyDone(api, statusMessage);
        }
      } catch (err) {
        if (disposed) return;
        busy = false;
        statusMessage = formatError(err, "Could not restore archived tabs.");
        render();
        notifyFail(api, statusMessage);
      }
    }

    async function removeArchiveBatch(batchId) {
      if (busy) return;
      busy = true;
      render();
      try {
        const currentArchive = await readArchive(browser);
        const nextArchive = currentArchive.filter((b) => b.id !== batchId);
        await writeArchive(browser, nextArchive);
        if (disposed) return;
        archiveBatches = nextArchive;
        if (lastBatchId === batchId) lastBatchId = null;
        busy = false;
        statusMessage = "Removed archive batch.";
        render();
        notifyDone(api, statusMessage);
      } catch (err) {
        if (disposed) return;
        busy = false;
        statusMessage = formatError(err, "Could not remove archive batch.");
        render();
        notifyFail(api, statusMessage);
      }
    }

    function render() {
      if (disposed || !root) return;
      clearNode(root);

      const now = Date.now();
      const visible = getVisibleCandidates();
      const visibleSelected = getVisibleSelected();
      const dupCount = analysis.candidates.filter((c) => c.isDuplicate).length;
      const inactiveCount = analysis.candidates.filter((c) => c.isInactive).length;
      const lastBatch = lastBatchId
        ? archiveBatches.find((b) => b.id === lastBatchId) || null
        : null;

      const container = createEl(doc, "div", {
        className: "stack",
        attrs: { "data-view": "cleanup" },
      });

      const header = createEl(
        doc,
        "div",
        {
          className: "row",
          style: SPLIT_ROW_STYLE,
        },
        [
          createEl(doc, "div", { className: "row", style: { alignItems: "center" } }, [
            createEl(doc, "button", {
              type: "button",
              text: "Back",
              attrs: { "data-action": "back" },
              on: {
                click: () => {
                  disposed = true;
                  if (api && typeof api.back === "function") api.back();
                },
              },
            }),
            createEl(doc, "strong", { text: "Tab Cleanup" }),
          ]),
          createEl(doc, "button", {
            type: "button",
            text: "Refresh",
            disabled: busy,
            attrs: { "data-action": "refresh" },
            on: {
              click: () => {
                void refresh(true);
              },
            },
          }),
        ],
      );
      container.appendChild(header);

      if (lastBatch) {
        const batchLabel =
          lastBatch.tabs.length === 1 ? "1 tab archived" : `${lastBatch.tabs.length} tabs archived`;
        container.appendChild(
          createEl(
            doc,
            "div",
            {
              className: "row",
              attrs: { "data-banner": "undo" },
              style: SPLIT_ROW_STYLE,
            },
            [
              createEl(doc, "span", { className: "muted", text: `${batchLabel} - undo available` }),
              createEl(doc, "button", {
                type: "button",
                className: "primary",
                text: "Undo",
                disabled: busy,
                attrs: { "data-action": "undo", "data-batch-id": lastBatch.id },
                on: {
                  click: () => {
                    void restoreFromArchive(lastBatch.id, null);
                  },
                },
              }),
            ],
          ),
        );
      }

      const summaryText = `${analysis.candidates.length} candidate${analysis.candidates.length === 1 ? "" : "s"} (${dupCount} duplicate, ${inactiveCount} inactive) - ${analysis.protectedTabs.length} protected`;
      container.appendChild(
        createEl(doc, "div", {
          className: "muted",
          text: summaryText,
          attrs: { "data-role": "summary" },
        }),
      );

      if (statusMessage) {
        container.appendChild(
          createEl(doc, "div", {
            className: "muted",
            text: statusMessage,
            attrs: { "data-role": "status" },
          }),
        );
      }

      const filterDefs = [
        { id: "all", label: `All (${analysis.candidates.length})` },
        { id: "duplicates", label: `Duplicates (${dupCount})` },
        { id: "inactive", label: `Inactive (${inactiveCount})` },
      ];
      container.appendChild(
        createEl(
          doc,
          "div",
          { className: "row" },
          filterDefs.map((item) =>
            createEl(doc, "button", {
              type: "button",
              className: filter === item.id ? "primary" : "",
              text: item.label,
              attrs: { "data-filter": item.id },
              on: {
                click: () => {
                  filter = item.id;
                  render();
                },
              },
            }),
          ),
        ),
      );

      container.appendChild(
        createEl(doc, "div", { className: "row", style: { alignItems: "center" } }, [
          createEl(doc, "span", { className: "muted", text: "Inactive after:" }),
          ...INACTIVE_THRESHOLDS.map((item) =>
            createEl(doc, "button", {
              type: "button",
              className: inactiveMs === item.ms ? "primary" : "",
              text: item.label,
              disabled: busy,
              attrs: { "data-threshold": item.id },
              on: {
                click: () => {
                  if (inactiveMs === item.ms) return;
                  inactiveMs = item.ms;
                  void refresh(false);
                },
              },
            }),
          ),
        ]),
      );

      container.appendChild(
        createEl(
          doc,
          "div",
          {
            className: "row",
            style: SPLIT_ROW_STYLE,
          },
          [
            createEl(doc, "div", { className: "row" }, [
              createEl(doc, "button", {
                type: "button",
                text: "Select all",
                disabled: busy || visible.length === 0,
                attrs: { "data-action": "select-all" },
                on: {
                  click: () => {
                    for (const c of visible) selectedIds.add(c.id);
                    render();
                  },
                },
              }),
              createEl(doc, "button", {
                type: "button",
                text: "Select none",
                disabled: busy || visibleSelected.length === 0,
                attrs: { "data-action": "select-none" },
                on: {
                  click: () => {
                    for (const c of visible) selectedIds.delete(c.id);
                    render();
                  },
                },
              }),
            ]),
            createEl(doc, "button", {
              type: "button",
              className: "primary",
              text: `Archive & Close (${visibleSelected.length})`,
              disabled: busy || visibleSelected.length === 0,
              attrs: { "data-action": "archive-close" },
              on: {
                click: () => {
                  void archiveAndCloseSelected();
                },
              },
            }),
          ],
        ),
      );

      const candidateList = createEl(doc, "div", {
        className: "list",
        attrs: { "data-role": "candidate-list" },
      });
      if (visible.length === 0) {
        candidateList.appendChild(
          createEl(doc, "div", {
            className: "muted",
            text: "No reviewable candidates match this view.",
          }),
        );
      } else {
        for (const candidate of visible) {
          const checked = selectedIds.has(candidate.id);
          const checkbox = createEl(doc, "input", {
            type: "checkbox",
            checked,
            disabled: busy,
            attrs: { "data-candidate-id": candidate.id },
            on: {
              change: () => {
                if (checkbox.checked) {
                  selectedIds.add(candidate.id);
                } else {
                  selectedIds.delete(candidate.id);
                }
                render();
              },
            },
          });
          const details = createEl(
            doc,
            "div",
            { className: "stack", style: { flex: "1", minWidth: "0" } },
            [
              createEl(doc, "span", {
                text: candidate.title,
                style: TRUNCATE_STYLE,
              }),
              createEl(doc, "span", {
                className: "muted",
                text: formatCandidateReasons(candidate),
                style: TRUNCATE_STYLE,
              }),
            ],
          );
          candidateList.appendChild(
            createEl(
              doc,
              "label",
              {
                className: "row",
                attrs: { "data-candidate-row": candidate.id },
                style: { alignItems: "flex-start" },
              },
              [checkbox, details],
            ),
          );
        }
      }
      container.appendChild(candidateList);

      if (analysis.protectedTabs.length > 0) {
        const protectedSection = createEl(doc, "div", { className: "stack" });
        protectedSection.appendChild(
          createEl(doc, "button", {
            type: "button",
            text: showProtected
              ? `Hide protected tabs (${analysis.protectedTabs.length})`
              : `Protected tabs (${analysis.protectedTabs.length})`,
            attrs: { "data-action": "toggle-protected" },
            on: {
              click: () => {
                showProtected = !showProtected;
                render();
              },
            },
          }),
        );
        if (showProtected) {
          const protectedList = createEl(doc, "div", {
            className: "list",
            attrs: { "data-role": "protected-list" },
          });
          for (const item of analysis.protectedTabs) {
            protectedList.appendChild(
              createEl(
                doc,
                "div",
                {
                  className: "row",
                  style: SPLIT_ROW_STYLE,
                },
                [
                  createEl(doc, "span", {
                    text: item.title,
                    style: { flex: "1", minWidth: "0", ...TRUNCATE_STYLE },
                  }),
                  createEl(doc, "span", { className: "muted", text: item.reason }),
                ],
              ),
            );
          }
          protectedSection.appendChild(protectedList);
        }
        container.appendChild(protectedSection);
      }

      if (archiveBatches.length > 0) {
        const totalArchived = archiveBatches.reduce((sum, batch) => sum + batch.tabs.length, 0);
        const archiveSection = createEl(doc, "div", {
          className: "stack",
          attrs: { "data-role": "archive-section" },
        });
        archiveSection.appendChild(
          createEl(
            doc,
            "div",
            {
              className: "row",
              style: SPLIT_ROW_STYLE,
            },
            [
              createEl(doc, "strong", { text: `Local Archive (${totalArchived})` }),
              createEl(doc, "span", { className: "muted", text: "Kept until restored or removed" }),
            ],
          ),
        );

        const archiveList = createEl(doc, "div", { className: "list" });
        for (const batch of archiveBatches) {
          const batchCard = createEl(doc, "div", {
            className: "stack",
            attrs: { "data-archive-batch": batch.id },
          });
          const batchCountText = batch.tabs.length === 1 ? "1 tab" : `${batch.tabs.length} tabs`;
          const batchWhen = formatTimestamp(batch.createdAt, now);
          batchCard.appendChild(
            createEl(
              doc,
              "div",
              {
                className: "row",
                style: SPLIT_ROW_STYLE,
              },
              [
                createEl(doc, "span", {
                  className: "muted",
                  text: batchWhen ? `${batchCountText} - ${batchWhen}` : batchCountText,
                }),
                createEl(doc, "div", { className: "row" }, [
                  createEl(doc, "button", {
                    type: "button",
                    text: "Restore all",
                    disabled: busy,
                    attrs: { "data-action": "restore-batch", "data-batch-id": batch.id },
                    on: {
                      click: () => {
                        void restoreFromArchive(batch.id, null);
                      },
                    },
                  }),
                  createEl(doc, "button", {
                    type: "button",
                    text: "Remove",
                    disabled: busy,
                    attrs: { "data-action": "remove-batch", "data-batch-id": batch.id },
                    on: {
                      click: () => {
                        void removeArchiveBatch(batch.id);
                      },
                    },
                  }),
                ]),
              ],
            ),
          );

          const tabList = createEl(doc, "div", { className: "list" });
          batch.tabs.forEach((entry, idx) => {
            tabList.appendChild(
              createEl(
                doc,
                "div",
                {
                  className: "row",
                  style: SPLIT_ROW_STYLE,
                },
                [
                  createEl(
                    doc,
                    "div",
                    { className: "stack", style: { flex: "1", minWidth: "0" } },
                    [
                      createEl(doc, "span", {
                        text: entry.title,
                        style: TRUNCATE_STYLE,
                      }),
                      createEl(doc, "span", {
                        className: "muted",
                        text: entry.host || entry.url,
                        style: TRUNCATE_STYLE,
                      }),
                    ],
                  ),
                  createEl(doc, "button", {
                    type: "button",
                    text: "Restore",
                    disabled: busy,
                    attrs: {
                      "data-action": "restore-tab",
                      "data-batch-id": batch.id,
                      "data-tab-index": idx,
                    },
                    on: {
                      click: () => {
                        void restoreFromArchive(batch.id, idx);
                      },
                    },
                  }),
                ],
              ),
            );
          });
          batchCard.appendChild(tabList);
          archiveList.appendChild(batchCard);
        }
        archiveSection.appendChild(archiveList);
        container.appendChild(archiveSection);
      }

      root.appendChild(container);
    }

    render();
    return refresh(false);
  }

  function dayBounds(dateObj, bound) {
    const year = dateObj.getFullYear();
    const month = dateObj.getMonth();
    const day = dateObj.getDate();
    return bound === "end"
      ? new Date(year, month, day, 23, 59, 59, 999).getTime()
      : new Date(year, month, day, 0, 0, 0, 0).getTime();
  }

  function parseDateValue(raw, bound, now, allowRelative) {
    if (typeof raw !== "string") return null;
    const text = raw.trim().toLowerCase();
    if (!text) return null;
    if (text === "today") {
      return dayBounds(new Date(now), bound);
    }
    if (text === "yesterday") {
      const ref = new Date(now);
      ref.setDate(ref.getDate() - 1);
      return dayBounds(ref, bound);
    }
    if (allowRelative) {
      const relMatch = /^(\d+)([hdw])$/i.exec(text);
      if (relMatch) {
        const amount = Number(relMatch[1]);
        if (!Number.isFinite(amount) || amount <= 0) return null;
        const unit = relMatch[2].toLowerCase();
        const unitMs =
          unit === "h"
            ? 60 * 60 * 1000
            : unit === "d"
              ? 24 * 60 * 60 * 1000
              : 7 * 24 * 60 * 60 * 1000;
        return Math.max(0, now - amount * unitMs);
      }
    }
    const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (!isoMatch) return null;
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    const check = new Date(year, month - 1, day, 0, 0, 0, 0);
    if (check.getFullYear() !== year || check.getMonth() !== month - 1 || check.getDate() !== day) {
      return null;
    }
    return dayBounds(check, bound);
  }

  function normalizeSiteToken(raw) {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed) return "";
    const stripped = trimmed
      .replace(/^https?:\/\//i, "")
      .replace(/\/.*$/, "")
      .replace(/:\d+$/, "");
    return stripped.replace(/^\.+|\.+$/g, "");
  }

  function tokenizeQuery(rawQuery) {
    const tokens = [];
    const text = typeof rawQuery === "string" ? rawQuery : "";
    let i = 0;
    while (i < text.length) {
      while (i < text.length && /\s/.test(text[i])) i += 1;
      if (i >= text.length) break;

      let negated = false;
      if (text[i] === "-" && i + 1 < text.length && !/\s/.test(text[i + 1])) {
        negated = true;
        i += 1;
      }

      if (text[i] === '"') {
        i += 1;
        let phrase = "";
        while (i < text.length && text[i] !== '"') {
          phrase += text[i];
          i += 1;
        }
        if (i < text.length && text[i] === '"') i += 1;
        const cleaned = phrase.trim();
        if (cleaned) {
          tokens.push({ value: cleaned, quoted: true, negated });
        }
        continue;
      }

      let word = "";
      while (i < text.length && !/\s/.test(text[i])) {
        word += text[i];
        i += 1;
      }
      if (word) {
        tokens.push({ value: word, quoted: false, negated });
      }
    }
    return tokens;
  }

  function parseHistoryQuery(rawQuery, options) {
    const now = options.now;
    const includeTerms = [];
    const excludeTerms = [];
    const sites = [];
    const excludedSites = [];
    let startTime = null;
    let endTime = null;

    if (options.preset === "today") {
      startTime = dayBounds(new Date(now), "start");
    } else if (options.preset === "7d") {
      startTime = Math.max(0, now - 7 * 24 * 60 * 60 * 1000);
    } else if (options.preset === "30d") {
      startTime = Math.max(0, now - 30 * 24 * 60 * 60 * 1000);
    }

    if (options.fromDate && options.fromDate.trim()) {
      const parsedFrom = parseDateValue(options.fromDate, "start", now, false);
      if (parsedFrom === null) {
        return { error: `Invalid start date "${options.fromDate}".` };
      }
      startTime = startTime === null ? parsedFrom : Math.max(startTime, parsedFrom);
    }

    if (options.toDate && options.toDate.trim()) {
      const parsedTo = parseDateValue(options.toDate, "end", now, false);
      if (parsedTo === null) {
        return { error: `Invalid end date "${options.toDate}".` };
      }
      endTime = endTime === null ? parsedTo : Math.min(endTime, parsedTo);
    }

    const tokens = tokenizeQuery(rawQuery);
    for (const token of tokens) {
      if (!token.quoted) {
        const colonIdx = token.value.indexOf(":");
        if (colonIdx > 0) {
          const prefix = token.value.slice(0, colonIdx).toLowerCase();
          const arg = token.value.slice(colonIdx + 1);
          if ((prefix === "site" || prefix === "host") && arg) {
            const domain = normalizeSiteToken(arg);
            if (domain) {
              if (token.negated) {
                excludedSites.push(domain);
              } else {
                sites.push(domain);
              }
              continue;
            }
          }
          if (!token.negated && (prefix === "after" || prefix === "from" || prefix === "since")) {
            const parsed = parseDateValue(arg, "start", now, true);
            if (parsed === null) {
              return { error: `Invalid date "${arg}". Use YYYY-MM-DD, today, yesterday, or 7d.` };
            }
            startTime = startTime === null ? parsed : Math.max(startTime, parsed);
            continue;
          }
          if (!token.negated && (prefix === "before" || prefix === "to" || prefix === "until")) {
            const parsed = parseDateValue(arg, "end", now, true);
            if (parsed === null) {
              return { error: `Invalid date "${arg}". Use YYYY-MM-DD, today, yesterday, or 7d.` };
            }
            endTime = endTime === null ? parsed : Math.min(endTime, parsed);
            continue;
          }
          if (!token.negated && (prefix === "date" || prefix === "on")) {
            const parsedStart = parseDateValue(arg, "start", now, false);
            const parsedEnd = parseDateValue(arg, "end", now, false);
            if (parsedStart === null || parsedEnd === null) {
              return { error: `Invalid date "${arg}". Use YYYY-MM-DD, today, or yesterday.` };
            }
            startTime = startTime === null ? parsedStart : Math.max(startTime, parsedStart);
            endTime = endTime === null ? parsedEnd : Math.min(endTime, parsedEnd);
            continue;
          }
          if (!token.negated && prefix === "last") {
            const parsed = parseDateValue(arg, "start", now, true);
            if (parsed === null) {
              return { error: `Invalid range "${arg}". Use 24h, 7d, or 2w.` };
            }
            startTime = startTime === null ? parsed : Math.max(startTime, parsed);
            continue;
          }
        }
      }

      const lower = token.value.toLowerCase();
      if (token.negated) {
        excludeTerms.push(lower);
      } else {
        includeTerms.push(lower);
      }
    }

    if (startTime !== null && endTime !== null && startTime > endTime) {
      return { error: "Start date must be on or before end date." };
    }

    let seedText = "";
    if (includeTerms.length > 0) {
      seedText = includeTerms[0];
      for (let i = 1; i < includeTerms.length; i += 1) {
        if (includeTerms[i].length > seedText.length) {
          seedText = includeTerms[i];
        }
      }
    } else if (sites.length > 0) {
      seedText = sites[0];
    }

    return {
      error: null,
      includeTerms,
      excludeTerms,
      sites,
      excludedSites,
      startTime,
      endTime,
      seedText,
    };
  }

  function hostMatches(hostname, site) {
    return hostname === site || hostname.endsWith(`.${site}`);
  }

  function filterAndRankHistory(items, parsedQuery) {
    const bestByUrl = new Map();
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const parsedUrl = parseSafeHttpUrl(item.url);
      if (!parsedUrl) continue;

      const lastVisitTime =
        typeof item.lastVisitTime === "number" && Number.isFinite(item.lastVisitTime)
          ? item.lastVisitTime
          : 0;
      if (parsedQuery.startTime !== null && lastVisitTime < parsedQuery.startTime) continue;
      if (parsedQuery.endTime !== null && lastVisitTime > parsedQuery.endTime) continue;

      const host = parsedUrl.hostname.toLowerCase();
      if (parsedQuery.sites.some((site) => !hostMatches(host, site))) continue;
      if (parsedQuery.excludedSites.some((site) => hostMatches(host, site))) continue;

      const title = (typeof item.title === "string" && item.title.trim()) || formatHost(item.url);
      const titleLower = title.toLowerCase();
      const urlLower = item.url.toLowerCase();
      const haystack = `${titleLower} ${urlLower}`;

      if (parsedQuery.includeTerms.some((term) => !haystack.includes(term))) continue;
      if (parsedQuery.excludeTerms.some((term) => haystack.includes(term))) continue;

      let score = 0;
      for (const term of parsedQuery.includeTerms) {
        if (titleLower.includes(term)) score += 6;
        if (titleLower.startsWith(term)) score += 4;
        if (host.includes(term)) score += 3;
        if (urlLower.includes(term)) score += 2;
      }
      const visitCount =
        typeof item.visitCount === "number" && Number.isFinite(item.visitCount)
          ? item.visitCount
          : 0;
      score += Math.min(5, Math.log1p(Math.max(0, visitCount)));

      const canonical = canonicalizeUrl(item.url) || item.url;
      const candidate = {
        url: item.url,
        title,
        host: formatHost(item.url),
        lastVisitTime,
        visitCount,
        score,
      };
      const existing = bestByUrl.get(canonical);
      if (
        !existing ||
        candidate.score > existing.score ||
        (candidate.score === existing.score && candidate.lastVisitTime > existing.lastVisitTime)
      ) {
        bestByUrl.set(canonical, candidate);
      }
    }

    const ranked = Array.from(bestByUrl.values());
    ranked.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.lastVisitTime - a.lastVisitTime;
    });
    return ranked;
  }

  function history(api) {
    const browser = api && api.browser;
    const root = api && api.root;
    const doc = (root && root.ownerDocument) || document;

    let disposed = false;
    let searchSeq = 0;
    let busy = false;
    let permissionChecked = false;
    let hasPermission = false;
    let queryText = "";
    let preset = "any";
    let fromDate = "";
    let toDate = "";
    let hasSearched = false;
    let results = [];
    let totalMatches = 0;
    let statusMessage = "Search runs locally on demand. Nothing is stored.";

    async function checkPermission() {
      try {
        if (browser && browser.permissions && typeof browser.permissions.contains === "function") {
          hasPermission = Boolean(await browser.permissions.contains({ permissions: ["history"] }));
        } else {
          hasPermission = Boolean(
            browser && browser.history && typeof browser.history.search === "function",
          );
        }
      } catch {
        hasPermission = false;
      }
      if (disposed) return;
      permissionChecked = true;
      render();
    }

    function requestHistoryPermissionOnClick() {
      if (busy) return;
      if (!browser || !browser.permissions || typeof browser.permissions.request !== "function") {
        statusMessage = "Optional history permission API is unavailable in this browser.";
        render();
        notifyFail(api, statusMessage);
        return;
      }
      // Firefox MV3 requires permissions.request synchronously inside a direct click gesture.
      let requestPromise;
      try {
        requestPromise = browser.permissions.request({ permissions: ["history"] });
      } catch (err) {
        statusMessage = formatError(err, "Could not request history permission.");
        render();
        notifyFail(api, statusMessage);
        return;
      }
      busy = true;
      render();
      Promise.resolve(requestPromise)
        .then((granted) => {
          if (disposed) return;
          busy = false;
          if (granted) {
            hasPermission = true;
            statusMessage = "Search runs locally on demand. Nothing is stored.";
            render();
            notifyDone(api, "History search enabled");
          } else {
            statusMessage = "History permission was declined. History was not accessed.";
            render();
            notifyFail(api, statusMessage);
          }
        })
        .catch((err) => {
          if (disposed) return;
          busy = false;
          statusMessage = formatError(err, "Could not request history permission.");
          render();
          notifyFail(api, statusMessage);
        });
    }

    async function revokeHistoryPermission() {
      if (busy) return;
      if (!browser || !browser.permissions || typeof browser.permissions.remove !== "function") {
        return;
      }
      busy = true;
      render();
      try {
        await browser.permissions.remove({ permissions: ["history"] });
        if (disposed) return;
        hasPermission = false;
        hasSearched = false;
        results = [];
        totalMatches = 0;
        queryText = "";
        preset = "any";
        fromDate = "";
        toDate = "";
        busy = false;
        statusMessage = "History access revoked.";
        render();
        notifyDone(api, statusMessage);
      } catch (err) {
        if (disposed) return;
        busy = false;
        statusMessage = formatError(err, "Could not revoke history permission.");
        render();
        notifyFail(api, statusMessage);
      }
    }

    async function runSearch() {
      if (!hasPermission) return;
      if (!browser || !browser.history || typeof browser.history.search !== "function") {
        statusMessage = "Browser history API is unavailable.";
        render();
        notifyFail(api, statusMessage);
        return;
      }

      const now = Date.now();
      const parsed = parseHistoryQuery(queryText, { now, preset, fromDate, toDate });
      if (parsed.error) {
        statusMessage = parsed.error;
        results = [];
        totalMatches = 0;
        render();
        notifyFail(api, parsed.error);
        return;
      }

      const seq = ++searchSeq;
      busy = true;
      statusMessage = "Searching history...";
      render();

      try {
        // Firefox defaults omitted startTime to 24h ago; pass 0 for unbounded searches.
        const searchParams = {
          text: parsed.seedText,
          startTime: parsed.startTime === null ? 0 : parsed.startTime,
          maxResults: MAX_HISTORY_FETCH,
        };
        if (parsed.endTime !== null) {
          searchParams.endTime = parsed.endTime;
        }
        const rawItems = await browser.history.search(searchParams);
        if (disposed || seq !== searchSeq) return;

        const ranked = filterAndRankHistory(Array.isArray(rawItems) ? rawItems : [], parsed);
        totalMatches = ranked.length;
        results = ranked.slice(0, MAX_HISTORY_RENDER);
        hasSearched = true;
        busy = false;
        if (totalMatches === 0) {
          statusMessage = "No matching history entries.";
        } else if (totalMatches > results.length) {
          statusMessage = `Showing ${results.length} of ${totalMatches} matches.`;
        } else {
          statusMessage = `${totalMatches} match${totalMatches === 1 ? "" : "es"}.`;
        }
        render();
      } catch (err) {
        if (disposed || seq !== searchSeq) return;
        busy = false;
        statusMessage = formatError(err, "Could not search browser history.");
        render();
        notifyFail(api, statusMessage);
      }
    }

    async function openHistoryItem(item) {
      if (!browser || !browser.tabs || typeof browser.tabs.create !== "function") {
        notifyFail(api, "Tabs API cannot open tabs in this context.");
        return;
      }
      if (!parseSafeHttpUrl(item.url)) {
        notifyFail(api, "Refused to open non-HTTP URL.");
        return;
      }
      try {
        await browser.tabs.create({ url: item.url });
        if (disposed) return;
        notifyDone(api, `Opened ${item.host || item.title}`);
      } catch (err) {
        if (disposed) return;
        notifyFail(api, formatError(err, "Could not open history entry."));
      }
    }

    function render() {
      if (disposed || !root) return;
      clearNode(root);

      const now = Date.now();
      const canRevoke = Boolean(
        hasPermission &&
        browser &&
        browser.permissions &&
        typeof browser.permissions.remove === "function",
      );

      const container = createEl(doc, "div", {
        className: "stack",
        attrs: { "data-view": "history" },
      });

      const headerChildren = [
        createEl(doc, "div", { className: "row", style: { alignItems: "center" } }, [
          createEl(doc, "button", {
            type: "button",
            text: "Back",
            attrs: { "data-action": "back" },
            on: {
              click: () => {
                disposed = true;
                if (api && typeof api.back === "function") api.back();
              },
            },
          }),
          createEl(doc, "strong", { text: "Smart History" }),
        ]),
      ];
      if (canRevoke) {
        headerChildren.push(
          createEl(doc, "button", {
            type: "button",
            text: "Revoke",
            disabled: busy,
            attrs: { "data-action": "revoke-history" },
            on: {
              click: () => {
                void revokeHistoryPermission();
              },
            },
          }),
        );
      }

      container.appendChild(
        createEl(
          doc,
          "div",
          {
            className: "row",
            style: SPLIT_ROW_STYLE,
          },
          headerChildren,
        ),
      );

      if (!permissionChecked) {
        container.appendChild(
          createEl(doc, "div", { className: "muted", text: "Checking history permission..." }),
        );
        root.appendChild(container);
        return;
      }

      if (!hasPermission) {
        container.appendChild(
          createEl(
            doc,
            "div",
            {
              className: "stack",
              attrs: { "data-role": "permission-gate" },
            },
            [
              createEl(doc, "div", {
                text: "Search browser history locally by keywords, domains, and dates.",
              }),
              createEl(doc, "div", {
                className: "muted",
                text: "On-demand only. Nothing is saved or sent to any provider.",
              }),
              createEl(doc, "div", { className: "row" }, [
                createEl(doc, "button", {
                  type: "button",
                  className: "primary",
                  text: "Enable History Search",
                  disabled: busy,
                  attrs: { "data-action": "enable-history" },
                  on: {
                    click: requestHistoryPermissionOnClick,
                  },
                }),
              ]),
              statusMessage
                ? createEl(doc, "div", {
                    className: "muted",
                    text: statusMessage,
                    attrs: { "data-role": "status" },
                  })
                : null,
            ],
          ),
        );
        root.appendChild(container);
        return;
      }

      const queryInput = createEl(doc, "input", {
        type: "search",
        value: queryText,
        placeholder: "Keywords, site:domain, -exclude, after:YYYY-MM-DD",
        attrs: { "data-field": "query" },
        style: { flex: "1", minWidth: "0" },
        on: {
          input: () => {
            queryText = queryInput.value;
          },
        },
      });

      const fromInput = createEl(doc, "input", {
        type: "date",
        value: fromDate,
        attrs: { "data-field": "from-date" },
        on: {
          change: () => {
            fromDate = fromInput.value;
            if (fromDate) preset = "any";
          },
        },
      });

      const toInput = createEl(doc, "input", {
        type: "date",
        value: toDate,
        attrs: { "data-field": "to-date" },
        on: {
          change: () => {
            toDate = toInput.value;
            if (toDate) preset = "any";
          },
        },
      });

      const form = createEl(
        doc,
        "form",
        {
          className: "stack",
          attrs: { "data-role": "history-form" },
          on: {
            submit: (event) => {
              if (event && typeof event.preventDefault === "function") {
                event.preventDefault();
              }
              queryText = queryInput.value;
              const nextFrom = fromInput.value;
              const nextTo = toInput.value;
              if (nextFrom !== fromDate || nextTo !== toDate) {
                fromDate = nextFrom;
                toDate = nextTo;
                if (fromDate || toDate) preset = "any";
              }
              void runSearch();
            },
          },
        },
        [
          createEl(doc, "div", { className: "row" }, [
            queryInput,
            createEl(doc, "button", {
              type: "submit",
              className: "primary",
              text: "Search",
              disabled: busy,
              attrs: { "data-action": "search-history" },
            }),
          ]),
          createEl(
            doc,
            "div",
            { className: "row" },
            HISTORY_PRESETS.map((item) =>
              createEl(doc, "button", {
                type: "button",
                className: preset === item.id ? "primary" : "",
                text: item.label,
                disabled: busy,
                attrs: { "data-preset": item.id },
                on: {
                  click: () => {
                    preset = item.id;
                    fromDate = "";
                    toDate = "";
                    queryText = queryInput.value;
                    void runSearch();
                  },
                },
              }),
            ),
          ),
          createEl(doc, "div", { className: "row", style: { alignItems: "center" } }, [
            createEl(doc, "span", { className: "muted", text: "From" }),
            fromInput,
            createEl(doc, "span", { className: "muted", text: "To" }),
            toInput,
            createEl(doc, "button", {
              type: "button",
              text: "Clear",
              disabled: busy,
              attrs: { "data-action": "clear-history" },
              on: {
                click: () => {
                  queryText = "";
                  preset = "any";
                  fromDate = "";
                  toDate = "";
                  hasSearched = false;
                  results = [];
                  totalMatches = 0;
                  statusMessage = "Search runs locally on demand. Nothing is stored.";
                  render();
                },
              },
            }),
          ]),
        ],
      );
      container.appendChild(form);

      container.appendChild(
        createEl(doc, "div", {
          className: "muted",
          text: statusMessage,
          attrs: { "data-role": "status" },
        }),
      );

      if (hasSearched) {
        const resultList = createEl(doc, "div", {
          className: "list",
          attrs: { "data-role": "history-results" },
        });
        for (const item of results) {
          const metaParts = [];
          if (item.host) metaParts.push(item.host);
          const formattedTime = formatTimestamp(item.lastVisitTime, now);
          if (formattedTime) metaParts.push(formattedTime);
          if (item.visitCount > 0) {
            metaParts.push(`${item.visitCount} visit${item.visitCount === 1 ? "" : "s"}`);
          }
          resultList.appendChild(
            createEl(
              doc,
              "div",
              {
                className: "row",
                attrs: { "data-history-url": item.url },
                style: SPLIT_ROW_STYLE,
              },
              [
                createEl(doc, "div", { className: "stack", style: { flex: "1", minWidth: "0" } }, [
                  createEl(doc, "span", {
                    text: item.title,
                    style: TRUNCATE_STYLE,
                  }),
                  createEl(doc, "span", {
                    className: "muted",
                    text: metaParts.join(" - "),
                    style: TRUNCATE_STYLE,
                  }),
                ]),
                createEl(doc, "button", {
                  type: "button",
                  text: "Open",
                  attrs: { "data-action": "open-history", "data-url": item.url },
                  on: {
                    click: () => {
                      void openHistoryItem(item);
                    },
                  },
                }),
              ],
            ),
          );
        }
        container.appendChild(resultList);
      }

      root.appendChild(container);
    }

    render();
    return checkPermission();
  }

  const registry = (globalThis.browserTools = globalThis.browserTools || {});
  registry.cleanup = cleanup;
  registry.history = history;
})();
