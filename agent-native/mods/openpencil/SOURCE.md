# OpenPencil source

OpenPencil in the Store is an unofficial local build of the open-source
[OpenPencil](https://github.com/open-pencil/open-pencil) vector design editor. It is not
made, endorsed, or supported by the OpenPencil maintainers. "OpenPencil" is the name of that
project and is used here only to identify the software.

OpenPencil is licensed under the MIT License (the `LICENSE` file in this folder).
The base patch and reviewed mod in this folder are licensed under the MIT License as well.

- Upstream app: https://github.com/open-pencil/open-pencil
- Pinned release: `0.19.0-beta.1` (`master`)
- Pinned revision: `c67206c77864d0c4cf45d5852e217cc20943f676`
- Base patch: `001-local.patch`
- Reviewed mods:
  - `@Claude comments` (`openpencil-comments/changes.patch`): adds available
    local Agent Native assistants (such as `@Claude`) to OpenPencil's native comment `@`
    mention picker. Nothing is sent until you explicitly post a comment or reply that names an
    available assistant, and each reply lands strictly in that exact comment thread and
    document.
  - `Compare gaps` (`openpencil-spacing-guides/changes.patch`): compare adjacent gaps in free-positioned rows and columns from View or with Alt+Shift+R.
  - `Remap fonts` (`openpencil-remap-fonts/changes.patch`): replace font families and
    individual weights on the page or selection in one undo step from the Text menu.

Agent Native does not redistribute a prebuilt OpenPencil. Get fetches the pinned upstream
revision, installs dependencies with `--ignore-scripts`, fetches the SHA-256-pinned
`@open-pencil/canvaskit` and `@open-pencil/taffy` WebAssembly modules, applies
`001-local.patch`, builds the editor locally with `VITE_OPENPENCIL_CLOUD=off`, and keeps the
editable source on disk so you can add, remove, or roll back mods without losing saved work.

OpenPencil Cloud, telemetry, and external feedback services are not included and are never
contacted.

## What `001-local.patch` changes

- Resolves workspace packages directly to their TypeScript sources for Bun's native Vite
  config loader (`vite/aliases.ts`, `vite/automation.ts`) and omits the optional static
  `html-engine.wasm` import (`packages/core/src/runtime-assets/install.ts`) so local builds
  need no Rust toolchain while keeping CanvasKit rendering, fonts, vector/text editing,
  comments, and `.fig` I/O intact.
- Disables the service worker registration (`src/app/shell/updater/web.ts`) so switching
  between stock and modded editions always loads the active build immediately without stale
  caching, and suppresses the first-run AI onboarding modal
  (`src/app/ai/models/settings/onboarding/dialog.ts`) while keeping manual Settings untouched.
- Eagerly loads any opt-in mod under `src/mods/*.ts` from `src/main.ts` before `window` load
  and exposes minimal comment hooks in `src/app/comments/mod-hooks.ts` and
  `src/app/comments/use.ts`. Without an opt-in mod installed, the editor runs stock with
  local IndexedDB recovery persistence preserved.
