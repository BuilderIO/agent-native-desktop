"""Package the community desktop binary for an isolated macOS smoke test."""

import os
import plistlib
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

# Run at the pinned Anarlog source root. Reuse its resources, notices and packager.
root = Path.cwd()
sys.path.insert(0, str(root / "apps/desktop/packaging"))
import bundle

output = Path(sys.argv[1]).resolve()
target = "aarch64-apple-darwin"
config = bundle.load_config("stable", target)
config["identifier"] = "com.builder.agentnative.anarlog"
config["deepLink"] = {"schemes": []}
config["bundle"]["macOS"]["minimumSystemVersion"] = "26.0"
config["bundle"]["resources"].update({
    "../../../LICENSE": "Anarlog-LICENSE.txt",
    "../../../LICENSING.md": "Anarlog-LICENSING.md",
    "../../../crates/tiptap/vendor/mdast_util_to_markdown/LICENSE": "mdast-LICENSE.txt",
})
# The publisher's standalone CLI and browser host can open a personal library.
bundle.EXTERNAL_BIN["macos"] = []
args = SimpleNamespace(
    binary=root / "apps/desktop/target/release/desktop-gpui",
    version=os.environ["APP_VERSION"],
    target=target,
    meeting_helpers=None,
    no_sign=True,
)
bundle.bundle_macos(config, args, output, {"app"})
app = output / "bundle/macos/Anarlog.app"
contents = app / "Contents"
info = plistlib.loads((contents / "Info.plist").read_bytes())
if (info["CFBundleIdentifier"] != config["identifier"]
        or "CFBundleURLTypes" in info
        or set((contents / "MacOS").iterdir()) != {contents / "MacOS/anarlog"}):
    raise SystemExit("Unexpected application identity or independent entry point")
for source, name in config["bundle"]["resources"].items():
    if name.endswith((".txt", ".md")):
        original = bundle.PACKAGING / source
        if (contents / "Resources" / name).read_bytes() != original.read_bytes():
            raise SystemExit(f"Changed notice: {name}")
# QA only. The upstream release signer enables hardened runtime, which rejects
# ad hoc cloudsync.dylib at load time because neither signature has a Team ID.
for path in [*(contents / "Frameworks").rglob("*.dylib"), app]:
    subprocess.run(["codesign", "--force", "--sign", "-", path], check=True)
subprocess.run(["codesign", "--verify", "--strict", "--deep", app], check=True)
subprocess.run(["lipo", contents / "MacOS/anarlog", "-verify_arch", "arm64"], check=True)
subprocess.run(["ditto", "-c", "-k", "--keepParent", app, output / "Anarlog.zip"], check=True)
