The shared engine and LeaseBoundControl now live in [Agent-Native browser control](https://github.com/BuilderIO/agent-native/tree/main/packages/browser-control-extension-core). Desktop owns the approval UI and tab grants.

# Integration review required

The guarded reviewed core is selected for integration review, not yet proven in a real extension. The host must authenticate and bind the task to an approved tab and exact origins, then use `LeaseBoundControl`; the task token is not itself a tab grant. See `../control-comparison/DECISION.md` for scope, receipts and limitations. Website-created popups are outside the controlled tab and are not automatically attached; this is not a browser-wide network sandbox.
