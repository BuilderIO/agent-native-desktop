# App row menu shows only on hover, inside the highlight

- Root cause: `AppCatalog.tsx` was not a Tailwind `@source`, so its hover/opacity classes were never generated (dots always visible), and the highlight was on the button, not the whole row.
- Fix: highlight moved to the row `<li>`; action wrapper is `opacity-0` until row hover, focus-within, or open menu. Added `@source` for AppCatalog.
- Working shelf: `sidebarWorkingShelfEnabled` defaults to false in `packages/contracts/src/settings.ts` on team-dmg (includes #514); no change needed.
- PR: https://github.com/BuilderIO/agent-native-desktop/pull/520
- Merge sha: 067c4ed69725886cfd8164fda2ac947a543a60fd
