import type { LocalWebMod } from "../LocalWebManifest.ts";

const CODE_SERVER_MODERN_MOD_ID = "modern-workbench";

const modernWorkbenchStyle = `
.monaco-workbench {
  --an-radius-xs: 4px;
  --an-radius-sm: 6px;
  --an-radius-md: 8px;
  --an-radius-lg: 12px;
  --an-transition-fast: 110ms ease;
  --an-accent: var(--vscode-focusBorder, var(--vscode-textLink-foreground, #3b82f6));
  --an-hairline: color-mix(in srgb, var(--vscode-foreground, currentColor) 9%, transparent);
  --an-hairline-strong: color-mix(in srgb, var(--vscode-foreground, currentColor) 16%, transparent);
  --an-surface-pill: color-mix(in srgb, var(--vscode-foreground, currentColor) 6%, transparent);
  --an-surface-pill-hover: color-mix(in srgb, var(--vscode-foreground, currentColor) 11%, transparent);
  --an-surface-active-soft: color-mix(in srgb, var(--vscode-foreground, currentColor) 10%, transparent);
  --an-shadow-menu: 0 10px 28px rgba(0, 0, 0, 0.28), 0 2px 6px rgba(0, 0, 0, 0.16);
  --an-shadow-palette: 0 20px 52px rgba(0, 0, 0, 0.42), 0 4px 12px rgba(0, 0, 0, 0.22);
}

.monaco-workbench.vs {
  --an-hairline: color-mix(in srgb, var(--vscode-foreground, currentColor) 10%, transparent);
  --an-hairline-strong: color-mix(in srgb, var(--vscode-foreground, currentColor) 18%, transparent);
  --an-surface-pill: color-mix(in srgb, var(--vscode-foreground, currentColor) 5%, transparent);
  --an-surface-pill-hover: color-mix(in srgb, var(--vscode-foreground, currentColor) 9%, transparent);
  --an-surface-active-soft: color-mix(in srgb, var(--vscode-foreground, currentColor) 8%, transparent);
  --an-shadow-menu: 0 10px 26px rgba(0, 0, 0, 0.12), 0 2px 6px rgba(0, 0, 0, 0.06);
  --an-shadow-palette: 0 20px 46px rgba(0, 0, 0, 0.16), 0 4px 12px rgba(0, 0, 0, 0.08);
}

.monaco-workbench.hc-black,
.monaco-workbench.hc-light {
  --an-hairline: var(--vscode-contrastBorder, currentColor);
  --an-hairline-strong: var(--vscode-contrastBorder, currentColor);
  --an-shadow-menu: none;
  --an-shadow-palette: none;
}

.monaco-workbench .part.titlebar,
.monaco-workbench .part.activitybar,
.monaco-workbench .part.sidebar,
.monaco-workbench .part.auxiliarybar,
.monaco-workbench .part.panel > .composite.title,
.monaco-workbench .part.statusbar,
.monaco-workbench .part.editor .editor-group-container > .title,
.monaco-workbench .quick-input-widget,
.monaco-workbench .notifications-toasts,
.monaco-workbench .notifications-center,
.monaco-menu-container {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.titlebar {
  box-shadow: inset 0 -1px 0 var(--an-hairline);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.titlebar .command-center .action-item.command-center-center .action-label {
  border-radius: var(--an-radius-md);
  border: 1px solid var(--an-hairline);
  background: var(--an-surface-pill);
  padding: 0 10px;
  transition: background-color var(--an-transition-fast), border-color var(--an-transition-fast);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.titlebar .command-center .action-item.command-center-center .action-label:hover {
  background: var(--an-surface-pill-hover);
  border-color: var(--an-hairline-strong);
}

.monaco-workbench .part.titlebar .menubar-menu-button,
.monaco-workbench .part.titlebar .window-controls-container .window-icon,
.monaco-workbench .part.titlebar .layout-controls-container .action-label {
  border-radius: var(--an-radius-sm);
  transition: background-color var(--an-transition-fast);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.activitybar.left {
  box-shadow: inset -1px 0 0 var(--an-hairline);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.activitybar.right {
  box-shadow: inset 1px 0 0 var(--an-hairline);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.activitybar.top {
  box-shadow: inset 0 -1px 0 var(--an-hairline);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.activitybar.bottom {
  box-shadow: inset 0 1px 0 var(--an-hairline);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.activitybar .action-item {
  border-radius: var(--an-radius-md);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.activitybar .action-item > .action-label {
  border-radius: var(--an-radius-md);
  background-clip: padding-box;
  transition: background-color var(--an-transition-fast), color var(--an-transition-fast);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.activitybar.top .action-item > .action-label,
.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.activitybar.bottom .action-item > .action-label {
  margin: 2px 3px;
  width: auto;
  height: 28px;
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.activitybar .action-item:hover > .action-label {
  background: var(--an-surface-pill);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.activitybar .action-item.checked > .action-label {
  background: var(--an-selected);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.activitybar.left .action-item.checked .active-item-indicator::before,
.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.activitybar.right .action-item.checked .active-item-indicator::before {
  border-left-width: 2px;
  border-right-width: 2px;
  top: 9px;
  height: calc(100% - 18px);
  border-radius: 999px;
}

.monaco-workbench .part.activitybar .badge .badge-content {
  border-radius: 999px;
  font-weight: 600;
  padding: 0 5px;
  min-width: 16px;
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.sidebar.left,
.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.auxiliarybar.left {
  box-shadow: inset -1px 0 0 var(--an-hairline);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.sidebar.right,
.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.auxiliarybar.right {
  box-shadow: inset 1px 0 0 var(--an-hairline);
}

.monaco-workbench .part.sidebar > .composite.title,
.monaco-workbench .part.auxiliarybar > .composite.title {
  padding-inline: 12px 8px;
}

.monaco-workbench .part.sidebar > .composite.title .title-label h2,
.monaco-workbench .part.auxiliarybar > .composite.title .title-label h2 {
  font-size: 12px;
  font-weight: 600;
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.sidebar .pane > .pane-header,
.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.auxiliarybar .pane > .pane-header {
  border-top: 1px solid var(--an-hairline);
  transition: background-color var(--an-transition-fast);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.sidebar .pane > .pane-header h3.title,
.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.auxiliarybar .pane > .pane-header h3.title {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.03em;
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.sidebar .pane-body .monaco-list-row,
.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.auxiliarybar .pane-body .monaco-list-row {
  left: 6px;
  width: calc(100% - 12px);
  border-radius: var(--an-radius-sm);
  transition: background-color var(--an-transition-fast);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.sidebar .title-actions .action-label,
.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.auxiliarybar .title-actions .action-label,
.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.editor .editor-actions .action-label,
.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.panel .title-actions .action-label {
  border-radius: var(--an-radius-sm);
  transition: background-color var(--an-transition-fast);
}


.monaco-workbench:not(:is(.hc-black, .hc-light)) {
  --an-selected: color-mix(in srgb, var(--an-accent) 15%, var(--vscode-editor-background));
  --an-chrome: var(--vscode-sideBar-background);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.editor .title.tabs .tabs-and-actions-container {
  background-color: var(--an-chrome) !important;
  &::after {
    content: "" !important;
    display: block !important;
    position: absolute;
    inset: auto 0 0 !important;
    width: 100%;
    height: 1px;
    z-index: 12 !important;
    pointer-events: none;
    background: var(--vscode-editorGroup-border, var(--an-hairline)) !important;
  }
}

/* Connected tabs draw their edge and background on a separate fill in the pinned workbench. */
.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.editor .title.tabs .tabs-container > .tab {
  & > .tab-fill {
    inset: 4px 2px !important;
    border: none !important;
    border-radius: var(--an-radius-sm) !important;
  }

  & > .tab-connected-edge,
  & > .tab-fill::before,
  & > .tab-fill::after {
    display: none !important;
  }

  &:not(.active, .selected, :hover) > .tab-fill {
    background-color: transparent !important;
  }

  &.active > .tab-fill {
    background: var(--an-surface-active-soft) !important;
  }

  &:not(.active):hover > .tab-fill {
    background: var(--an-surface-pill) !important;
  }

  &.active .label-name {
    font-weight: 550;
  }
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.editor .editor-group-container.active .title.tabs .tabs-container > .tab.active > .tab-fill {
  background: var(--an-selected) !important;
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.sidebar .monaco-list-row.selected {
  box-shadow: inset 2px 0 var(--an-accent);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.titlebar .command-center .command-center-center {
  border-radius: var(--an-radius-lg) !important;
  background-color: var(--an-surface-pill) !important;
  border-color: var(--an-hairline) !important;
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.editor .tabs-breadcrumbs {
  box-shadow: inset 0 -1px 0 var(--an-hairline);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.editor .monaco-breadcrumb-item {
  border-radius: var(--an-radius-xs);
  padding-inline: 4px;
  transition: background-color var(--an-transition-fast), color var(--an-transition-fast);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.editor .monaco-breadcrumb-item:hover {
  background: var(--an-surface-pill);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.editor .editor-group-watermark .monaco-keybinding-key {
  border-radius: 5px;
  border: 1px solid var(--an-hairline-strong);
  box-shadow: 0 1px 0 var(--an-hairline);
  padding: 2px 6px;
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.panel {
  box-shadow: inset 0 1px 0 var(--an-hairline);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.panel > .composite.title .composite-bar .action-item .action-label {
  border-radius: var(--an-radius-sm);
  padding-inline: 8px;
  transition: background-color var(--an-transition-fast), color var(--an-transition-fast);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.panel > .composite.title .composite-bar .action-item:hover .action-label {
  background: var(--an-surface-pill);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.statusbar {
  box-shadow: inset 0 1px 0 var(--an-hairline);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.statusbar .statusbar-item > a.statusbar-item-label {
  border-radius: var(--an-radius-xs);
  transition: background-color var(--an-transition-fast);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .quick-input-widget {
  border-radius: var(--an-radius-lg);
  border: 1px solid var(--an-hairline-strong);
  box-shadow: var(--an-shadow-palette);
  overflow: hidden;
  padding-bottom: 6px;
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .quick-input-widget .quick-input-header {
  padding: 8px 8px 6px;
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .quick-input-widget .monaco-inputbox {
  border-radius: var(--an-radius-md);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .quick-input-list .monaco-list-row {
  left: 6px;
  width: calc(100% - 12px);
  border-radius: var(--an-radius-sm);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .context-view .monaco-menu-container,
.monaco-workbench:not(:is(.hc-black, .hc-light)) .workbench-hover,
.monaco-workbench:not(:is(.hc-black, .hc-light)) .monaco-editor .monaco-hover,
.monaco-workbench:not(:is(.hc-black, .hc-light)) .monaco-editor .suggest-widget,
.monaco-workbench:not(:is(.hc-black, .hc-light)) .monaco-editor .parameter-hints-widget,
.monaco-workbench:not(:is(.hc-black, .hc-light)) .monaco-editor .find-widget,
.monaco-workbench:not(:is(.hc-black, .hc-light)) .notifications-toasts .notification-toast,
.monaco-workbench:not(:is(.hc-black, .hc-light)) .monaco-dialog-box {
  border-radius: var(--an-radius-md);
  border: 1px solid var(--an-hairline-strong);
  box-shadow: var(--an-shadow-menu);
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .context-view .monaco-menu .action-menu-item {
  border-radius: var(--an-radius-xs);
  margin-inline: 4px;
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .monaco-inputbox,
.monaco-workbench:not(:is(.hc-black, .hc-light)) .monaco-button,
.monaco-workbench:not(:is(.hc-black, .hc-light)) .monaco-text-button {
  border-radius: var(--an-radius-sm);
}

.monaco-workbench .monaco-scrollable-element > .scrollbar > .slider {
  border-radius: 999px;
}

.monaco-workbench .part.activitybar .action-label:focus-visible,
.monaco-workbench .part.titlebar .action-label:focus-visible,
.monaco-workbench .part.editor .tab:focus-visible,
.monaco-workbench .part.statusbar .statusbar-item > a:focus-visible,
.monaco-workbench .monaco-button:focus-visible,
.monaco-workbench .monaco-text-button:focus-visible {
  outline: 1.5px solid var(--an-accent);
  outline-offset: -1.5px;
}

.monaco-workbench:not(:is(.hc-black, .hc-light)) .part.sidebar > .has-composite-bar.header-or-footer {
  background: var(--an-chrome) !important;
  box-shadow: inset 0 -1px var(--an-hairline);

  & .action-item.checked > .action-label {
    color: var(--vscode-foreground) !important;
    background-color: var(--an-surface-active-soft) !important;
    border-radius: 6px;
  }

  & .active-item-indicator {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .monaco-workbench *,
  .monaco-workbench *::before,
  .monaco-workbench *::after {
    transition-duration: 0.001ms !important;
  }
}
`;

// The gateway defers this before the workbench module. Per-page defaults leave profile and
// workspace settings authoritative and disappear on the first launch without the mod.
const modernWorkbenchScript = `(() => {
  const meta = document.getElementById("vscode-workbench-web-configuration");
  const settings = meta?.getAttribute("data-settings");
  if (!settings) return;
  const options = JSON.parse(settings);
  const defaults = options.configurationDefaults ?? {};
  const surfaces = (frame, sidebar, editor, line, muted, selection) => ({
    "titleBar.activeBackground": frame,
    "titleBar.inactiveBackground": frame,
    "titleBar.border": line,
    "sideBar.background": sidebar,
    "sideBar.border": line,
    "sideBarSectionHeader.background": sidebar,
    "activityBarTop.background": sidebar,
    "activityBarTop.activeBorder": muted,
    "activityBarTop.inactiveForeground": muted,
    "editor.background": editor,
    "editorGutter.background": editor,
    "editorGroupHeader.tabsBackground": sidebar,
    "editorGroup.border": line,
    "tab.inactiveBackground": sidebar,
    "tab.activeBackground": editor,
    "tab.border": line,
    "breadcrumb.background": editor,
    "panel.background": editor,
    "panel.border": line,
    "statusBar.background": frame,
    "statusBar.noFolderBackground": frame,
    "statusBar.foreground": muted,
    "statusBar.border": line,
    "commandCenter.background": sidebar,
    "commandCenter.border": line,
    "quickInput.background": editor,
    "list.inactiveSelectionBackground": selection,
    "list.hoverBackground": selection + "88",
  });
  options.configurationDefaults = {
    ...defaults,
    "workbench.activityBar.location": "top",
    "workbench.colorCustomizations": {
      "[Dark Modern]": surfaces("#111113", "#141416", "#18181b", "#2a2a2f", "#a1a1aa", "#2c2d34"),
      "[Light Modern]": surfaces("#f4f5f7", "#f8f9fb", "#ffffff", "#e0e2e7", "#565d69", "#e1e7f1"),
      ...defaults["workbench.colorCustomizations"],
    },
  };
  meta.setAttribute("data-settings", JSON.stringify(options));
})();`;

export const modernWorkbenchMod: LocalWebMod = {
  id: CODE_SERVER_MODERN_MOD_ID,
  name: "Modern Workbench",
  description: "Give code more room with a compact toolbar above the sidebar and softer tabs.",
  style: modernWorkbenchStyle,
  script: modernWorkbenchScript,
};
