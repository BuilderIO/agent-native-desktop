export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** One node of an agent-device `snapshot --json`, on iOS or Android. */
export interface SnapshotNode {
  readonly index: number;
  readonly parentIndex?: number;
  /** Valid for commands until the next snapshot. */
  readonly ref?: string;
  readonly kind?: string;
  readonly type?: string;
  readonly label?: string;
  readonly identifier?: string;
  readonly rect?: Rect;
  readonly hittable?: boolean;
  readonly editable?: boolean;
  readonly bundleId?: string;
  readonly systemBar?: string;
}

export interface Snapshot {
  readonly nodes: ReadonlyArray<SnapshotNode>;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly appBundleId?: string;
  readonly keyboard?: { readonly kind?: string; readonly rect?: Rect };
}

export interface Check {
  readonly name: string;
  readonly pass: boolean;
  readonly detail: string;
}

export interface HostedPageSample {
  readonly width: number;
  readonly height: number;
  readonly textLength: number;
  readonly controls: number;
  readonly loadError: boolean;
  readonly login: boolean;
  readonly overlaps: ReadonlyArray<unknown>;
  readonly inlineDocumentsWork?: boolean;
}

export function hostedWorkspaceChecks(
  snapshot: Snapshot,
  input: {
    readonly kind: "app" | "grid" | "chat" | "settings";
    readonly page?: HostedPageSample;
    readonly backgroundPagesHidden?: boolean;
    readonly appLabels?: ReadonlyArray<string>;
    /** The device's top safe-area inset; the app must start right under it. */
    readonly safeTop?: number;
  },
): Check[] {
  const topLimit = (input.safeTop ?? 56) + 4;
  const native = (node: SnapshotNode) =>
    !ancestors(node, snapshot).some((parent) => parent.type === "WebView");
  const web = snapshot.nodes.filter(
    (node) => node.type === "WebView" && node.rect && area(node.rect) > 0,
  );
  // The shell draws no header: the build's name shows only inside Settings.
  const header =
    snapshot.nodes.find((node) => node.identifier === "workspace-shell-header") ??
    (input.kind === "settings"
      ? undefined
      : snapshot.nodes.find(
          (node) => native(node) && /^Agent-Native,/.test(node.label ?? "") && node.rect,
        ));
  const composers = snapshot.nodes.filter(
    (node) => native(node) && node.label === "Ask anything" && node.rect,
  );
  const tabs = snapshot.nodes.filter(
    (node) =>
      native(node) &&
      node.type === "Button" &&
      ["Chats", "Apps", "Settings"].includes(node.label ?? "") &&
      node.rect,
  );
  const appControls = snapshot.nodes.filter(
    (node) =>
      native(node) &&
      node.type === "Button" &&
      ["Back to apps", "Reload", "Chat"].includes(node.label ?? "") &&
      node.rect,
  );
  const dockControls = snapshot.nodes.filter(
    (node) =>
      native(node) &&
      node.type === "Button" &&
      node.rect &&
      ["Show pinned apps", "Hide pinned apps", "Show all apps", "Collapse all apps"].includes(
        node.label ?? "",
      ),
  );
  const expandedPrompt = snapshot.nodes.find(
    (node) =>
      native(node) && node.type === "Button" && node.label === "Expand prompt bar" && node.rect,
  );
  const dockPicker =
    input.kind === "grid" && dockControls.some((node) => node.label === "Collapse all apps");
  const overlaps = (a: Rect, b: Rect) => intersection(a, b) > 1;
  const { height } = snapshot.viewport;
  const landscape = snapshot.viewport.width > height;
  const shownWeb = web.find((node) => node.rect!.width > 100 && node.rect!.height > 100);
  // An app beside the chat (landscape split) starts right of the chat column.
  const split =
    input.kind !== "grid" && input.kind !== "settings" && landscape && shownWeb
      ? shownWeb.rect!.x > 200
      : false;
  const bottomTabs = tabs.filter((node) => node.rect!.y + node.rect!.height / 2 > height / 2);
  const result = [
    check("no shell header", header === undefined, `header at ${describeRect(header?.rect)}`),
    check(
      "persistent shell composer",
      composers.length > 0 || Boolean(expandedPrompt),
      "no native prompt or expanded-dock restore control",
    ),
  ];
  if (dockControls.length) {
    const prompt = expandedPrompt ? [expandedPrompt] : composers;
    result.push(
      check(
        "dock navigation available",
        snapshot.nodes.some(
          (node) => native(node) && node.label === "New chat" && node.hittable !== false,
        ),
        "New chat is unavailable",
      ),
      check(
        "prompt beside app dock",
        prompt.some((composer) =>
          dockControls.every((control) => {
            const a = control.rect,
              b = composer.rect;
            return (
              a && b && Math.abs(a.y + a.height / 2 - b.y - b.height / 2) < 32 && !overlaps(a, b)
            );
          }),
        ),
        "app dock must share the prompt row without covering it",
      ),
    );
  } else if (input.kind === "app" && !split)
    result.push(
      check(
        "one compact bottom bar under the app",
        new Set(appControls.map((node) => node.label)).size === 3 && bottomTabs.length === 0,
        "expected the app's Back/Reload/Chat beside the prompt and no tab bar",
      ),
      check(
        "app controls beside prompt",
        composers.some((composer) =>
          appControls.every(
            (control) =>
              control.rect!.x + control.rect!.width <= composer.rect!.x + 1 &&
              Math.abs(
                control.rect!.y +
                  control.rect!.height / 2 -
                  composer.rect!.y -
                  composer.rect!.height / 2,
              ) < 28,
          ),
        ),
        "app controls must share the prompt's row on its left",
      ),
    );
  else
    result.push(
      check(
        "all workspace tabs available",
        new Set(tabs.map((node) => node.label)).size === 3,
        "expected Chats, Apps and Settings",
      ),
    );
  if (split)
    result.push(
      check(
        "full-height app beside chat",
        shownWeb!.rect!.y <= topLimit && shownWeb!.rect!.y + shownWeb!.rect!.height >= height - 40,
        `app at ${describeRect(shownWeb?.rect)}`,
      ),
      check(
        "chat bar only in chat column",
        composers.length > 0 &&
          composers.every(
            (composer) => composer.rect!.x + composer.rect!.width <= shownWeb!.rect!.x + 1,
          ),
        "prompt reaches under the app",
      ),
    );
  else if (input.kind !== "app" && !dockControls.length)
    result.push(
      check(
        "prompt beside tabs",
        composers.some(
          (composer) =>
            bottomTabs.length === 3 &&
            bottomTabs.every(
              (tab) =>
                tab.rect!.x + tab.rect!.width <= composer.rect!.x + 1 &&
                Math.abs(
                  tab.rect!.y + tab.rect!.height / 2 - composer.rect!.y - composer.rect!.height / 2,
                ) < 28,
            ),
        ),
        "prompt must share the tabs' row on their right",
      ),
    );
  if (input.kind === "app" && shownWeb)
    result.push(
      check(
        "app starts at the top safe area",
        shownWeb.rect!.y <= topLimit,
        `app top at ${Math.round(shownWeb.rect!.y)}, safe area ${input.safeTop ?? "unknown"}`,
      ),
    );
  result.push(
    check(
      "app clear of shell controls",
      !web.some((node) =>
        [...composers, ...tabs, ...appControls, ...dockControls].some((control) =>
          overlaps(node.rect!, control.rect!),
        ),
      ),
      "app intersects tabs, app controls or prompt",
    ),
  );
  const nativeLabels = new Set(snapshot.nodes.filter(native).map((node) => node.label));
  if (input.kind === "grid")
    result.push(
      check(
        "Apps grid opened",
        (input.appLabels ?? ["Open Mail", "Open Calendar", "Open Content"]).every((label) =>
          nativeLabels.has(label),
        ),
        "app catalog controls absent",
      ),
    );
  if (input.kind === "settings")
    result.push(
      check(
        "Settings list opened",
        nativeLabels.has("General") &&
          [...nativeLabels].some((label) => label?.includes("Environments")),
        "Settings destination absent",
      ),
    );
  if (input.kind === "chat")
    result.push(
      check(
        "Chats screen opened",
        nativeLabels.has("New chat") && nativeLabels.has("Show chats"),
        "chat destination absent",
      ),
    );
  const nativeInputs = snapshot.nodes.filter(
    (node) =>
      native(node) &&
      node.rect &&
      (node.type === "SearchField" || node.editable === true) &&
      node.label !== "Ask anything",
  );
  result.push(
    check(
      "native fields clear of shell controls",
      !nativeInputs.some((node) =>
        [...composers, ...tabs, ...appControls, ...dockControls].some((control) =>
          overlaps(node.rect!, control.rect!),
        ),
      ),
      "native search/input overlaps tabs or prompt",
    ),
  );
  if (input.kind === "grid" || input.kind === "settings")
    result.push(
      check(
        "hosted page hidden outside Chats",
        web.length === 0 || dockPicker,
        "retained page covers workspace tab",
      ),
    );
  if (input.kind === "app") {
    const page = input.page;
    result.push(
      check(
        "nonblank hosted app",
        Boolean(
          page &&
          page.width >= 200 &&
          page.height >= 150 &&
          page.textLength >= 40 &&
          page.controls >= 2 &&
          web.length,
        ),
        "app missing, unready or zero-sized",
      ),
      check(
        "no hosted app load error",
        Boolean(page && !page.loadError && !page.login),
        "load failure or sign-in screen",
      ),
      check("no app content overlap", page?.overlaps.length === 0, "app landmarks overlap"),
    );
  }
  if (input.page?.inlineDocumentsWork !== undefined)
    result.push(
      check(
        "inline message documents render",
        input.page.inlineDocumentsWork,
        "native host blocked the inline message document",
      ),
    );
  if (input.backgroundPagesHidden !== undefined)
    result.push(
      check(
        "inactive apps pause foreground reads",
        input.backgroundPagesHidden,
        "inactive page has no host-hidden signal",
      ),
    );
  return result;
}

export const check = (name: string, pass: boolean, detail: string): Check => ({
  name,
  pass,
  detail,
});

// Kinds that are never controls a person taps; iOS also marks plain text hittable.
const NOT_CONTROLS = new Set([
  "application",
  "text",
  "image",
  "scroll-area",
  "other",
  "toolbar",
  "tab-bar",
  "activity-indicator",
  "composeview",
  "keyboard",
]);

const area = (rect: Rect) => Math.max(0, rect.width) * Math.max(0, rect.height);

const intersection = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

export const describeRect = (rect: Rect | undefined) =>
  rect
    ? `${Math.round(rect.x)},${Math.round(rect.y)} ${Math.round(rect.width)}×${Math.round(rect.height)}`
    : "absent";

const name = (node: SnapshotNode) => node.label || node.identifier || node.type || "unlabelled";

const appOwned = (node: SnapshotNode, snapshot: Snapshot) =>
  !node.systemBar && (node.bundleId === undefined || node.bundleId === snapshot.appBundleId);

const isControl = (node: SnapshotNode, snapshot: Snapshot) =>
  node.hittable === true &&
  node.rect !== undefined &&
  area(node.rect) > 0 &&
  !NOT_CONTROLS.has(node.kind ?? "") &&
  appOwned(node, snapshot);

function ancestors(node: SnapshotNode, snapshot: Snapshot): SnapshotNode[] {
  const byIndex = new Map(snapshot.nodes.map((candidate) => [candidate.index, candidate]));
  const chain: SnapshotNode[] = [];
  for (let parent = node.parentIndex; parent !== undefined;) {
    const next = byIndex.get(parent);
    if (!next || chain.includes(next)) break;
    chain.push(next);
    parent = next.parentIndex;
  }
  return chain;
}

const viewportRect = (snapshot: Snapshot): Rect => ({ x: 0, y: 0, ...snapshot.viewport });

export function keyboardRect(snapshot: Snapshot): Rect | undefined {
  if (snapshot.keyboard?.rect) return snapshot.keyboard.rect;
  return snapshot.nodes.find((node) => node.type === "Keyboard" || node.kind === "keyboard")?.rect;
}

const TAB_LABELS = new Set(["Chats", "Pulls", "Usage", "Settings"]);

/** The bottom tab bar, as a native tab bar node or the union of its tab buttons. */
export function tabBarRect(snapshot: Snapshot): Rect | undefined {
  const native = snapshot.nodes.find((node) => node.kind === "tab-bar" && node.rect)?.rect;
  if (native) return native;
  const tabs = snapshot.nodes.filter(
    (node) =>
      node.rect &&
      TAB_LABELS.has(node.label ?? "") &&
      node.rect.y > snapshot.viewport.height * 0.7 &&
      appOwned(node, snapshot),
  );
  if (tabs.length < 2) return undefined;
  const left = Math.min(...tabs.map((tab) => tab.rect!.x));
  const top = Math.min(...tabs.map((tab) => tab.rect!.y));
  const right = Math.max(...tabs.map((tab) => tab.rect!.x + tab.rect!.width));
  const bottom = Math.max(...tabs.map((tab) => tab.rect!.y + tab.rect!.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

const ERROR_TEXT =
  /\b(Render Error|Uncaught Error|Unhandled JS Exception|Syntax Error|keeps stopping|isn't responding)\b/i;

/**
 * Checks every screen should pass, whatever it shows: the app is in front without an error
 * screen, and no control is clipped by the screen edge, stacked on another control, under a
 * system bar, or an input under the keyboard.
 */
export function layoutChecks(snapshot: Snapshot, bundleId: string): Check[] {
  const viewport = viewportRect(snapshot);
  const controls = snapshot.nodes.filter((node) => isControl(node, snapshot));
  const errors = snapshot.nodes.filter((node) => ERROR_TEXT.test(node.label ?? ""));

  const clipped = controls.filter((node) => {
    const visible = intersection(node.rect!, viewport);
    if (visible === 0 || visible >= area(node.rect!) * 0.98) return false;
    // Content scrolled past the edge is expected; fixed chrome cut off by it is not.
    return !ancestors(node, snapshot).some((parent) => parent.kind === "scroll-area");
  });

  // Only siblings: a screen covered by another stays in the tree, so cousins overlap
  // legitimately. Native tab items report overlapping frames.
  const siblings = controls.filter(
    (node) => !ancestors(node, snapshot).some((parent) => parent.kind === "tab-bar"),
  );
  const stacked: string[] = [];
  for (const [index, a] of siblings.entries()) {
    for (const b of siblings.slice(index + 1)) {
      if (a.parentIndex !== b.parentIndex) continue;
      const shared = intersection(a.rect!, b.rect!);
      if (shared < Math.min(area(a.rect!), area(b.rect!)) * 0.25) continue;
      // iOS exposes some elements twice, at the same frame.
      const same =
        describeRect(a.rect) === describeRect(b.rect) &&
        (!a.label || !b.label || a.label === b.label);
      if (!same) stacked.push(`"${name(a)}" and "${name(b)}"`);
    }
  }

  const bars = snapshot.nodes.filter((node) => node.systemBar && node.rect);
  const underBars = controls.filter((node) =>
    bars.some((bar) => intersection(node.rect!, bar.rect!) > area(node.rect!) * 0.3),
  );

  const keyboard = keyboardRect(snapshot);
  const coveredInputs = keyboard
    ? snapshot.nodes.filter(
        (node) =>
          (node.kind === "text-field" || node.editable === true) &&
          node.rect &&
          appOwned(node, snapshot) &&
          intersection(node.rect, keyboard) > area(node.rect) * 0.3,
      )
    : [];

  const list = (nodes: ReadonlyArray<SnapshotNode>) =>
    nodes.map((node) => `"${name(node)}" at ${describeRect(node.rect)}`).join(", ");
  return [
    check(
      "app in front",
      snapshot.appBundleId === undefined || snapshot.appBundleId === bundleId,
      snapshot.appBundleId ?? "unknown",
    ),
    check("no error screen", errors.length === 0, errors.map(name).join(", ") || "none"),
    check("no control cut off by the screen edge", clipped.length === 0, list(clipped) || "none"),
    check("no controls stacked on each other", stacked.length === 0, stacked.join("; ") || "none"),
    check("no control under a system bar", underBars.length === 0, list(underBars) || "none"),
    check(
      "no input under the keyboard",
      coveredInputs.length === 0,
      keyboard ? list(coveredInputs) || "none" : "no keyboard",
    ),
  ];
}

export const findLabel = (snapshot: Snapshot, pattern: RegExp) =>
  snapshot.nodes.find(
    (node) =>
      node.rect &&
      pattern.test(node.label ?? "") &&
      intersection(node.rect, viewportRect(snapshot)) > 0 &&
      appOwned(node, snapshot),
  );
