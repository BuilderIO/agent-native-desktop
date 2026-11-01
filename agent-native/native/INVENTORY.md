# Native source inventory

Labs commit: `c11def21ec6f59c3e5a0d5c226e428d9782f7a7e` (Git object IDs and paths in `inventory.json`). The inventory covers 115 extension files, 11 capture-helper files, the core capability list and validation schema, and the shared app config. It is a source map, not a claim that those files were moved or that helpers run in this checkout.

Canonical contracts are `packages/core/src/app-config/native-capabilities.ts`, `packages/core/src/app-config/schema.ts` and `packages/shared-app-config/index.ts`. The capability router, permission broker, native caller, capture-helper host and controllers live in `packages/desktop-app/src/main/extensions/`. The Rust helper lives in `packages/desktop-app/native/capture-helper/`. The helper README describes a private socket and a refusal to replace an existing socket. The pinned capture-helper host and helper contain no token/auth handshake; this must be implemented and reviewed before adapting them to the lifecycle interface.

No helper or extension implementation is copied here. Verify the pinned object IDs and complete source directories with `NATIVE_SOURCE_REPO=<repository> node agent-native/native/inventory-check.ts --assert`.

License notices for the original contracts are retained in `licenses/`.
