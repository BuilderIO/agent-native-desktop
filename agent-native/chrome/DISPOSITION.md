# Existing Chrome extensions

Inventory from the labs checkout. IDs without a manifest key are assigned by the
Chrome Web Store or by the local installation and cannot be derived from the
source alone. No listing has been changed.

| Manifest path                                                                       | Extension ID                       | Disposition                                                                                               |
| ----------------------------------------------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `packages/agent-browser-extension/public/manifest.json`                             | `unverified`                       | Keep shipping; seed pairing and relay after review. Unlisting requires a separate decision.               |
| `packages/agent-chrome-extension/public/manifest.json`                              | `oflpdgfpegnhakjociddiffecjnbnnad` | Keep for the old desktop. Compare its shared control core before selecting one control layer.             |
| `packages/core-corpus/corpus/templates/clips/chrome-extension/public/manifest.json` | `unverified`                       | Corpus copy of the Clips manifest; retain as corpus data, with no independent store identity established. |
| `templates/clips/chrome-extension/public/manifest.json`                             | `baoipacpchggcdigagnajakiidcgcffn` | Keep shipping; port the recorder and its tests after permission and navigation behavior are proven.       |

`packages/browser-control-extension-core` is a library rather than an extension;
it must be compared and its provenance retained if code is ported.
