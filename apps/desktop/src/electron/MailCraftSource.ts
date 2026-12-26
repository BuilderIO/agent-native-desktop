// Applied only to the pinned native checkout. Keep the real home for Keychain.
// Startup from Finder uses the same edition settings and mailbox as Desktop.
// The private validation command reads a browser export without opening a window.
export const mailCraftSourcePatch = `diff --git a/apps/mailcraft/src/main.rs b/apps/mailcraft/src/main.rs
index dfbfd43..b1af60a 100644
--- a/apps/mailcraft/src/main.rs
+++ b/apps/mailcraft/src/main.rs
@@ -1868,5 +1868,18 @@ fn already_open() {
 }

+fn edition_mailbox(root: &std::path::Path) -> PathBuf {
+    let dir = root.join("mailboxes");
+    let selected = std::fs::read_to_string(dir.join("selected")).unwrap_or_default();
+    let key = selected.lines().next().filter(|s| s.len() == 36 && s.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')).unwrap_or("default");
+    dir.join(key).join("mailbox.mailcraft")
+}
+
 fn main() -> eframe::Result {
+    let root = std::path::Path::new(env!("MAILCRAFT_EDITION_ROOT"));
+    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--check-browser-mailbox")) {
+        let valid = std::env::args_os().nth(2).and_then(|path| std::fs::read(path).ok())
+            .is_some_and(|bytes| mailcraft_engine::io::read_mailbox_with_policy(&bytes, true).is_ok());
+        std::process::exit(if valid { 0 } else { 1 });
+    }
     // First, so the panic hook and every start-up warning are recorded (\`logging\`).
     let logger = logging::install();
@@ -1891,5 +1904,5 @@ fn main() -> eframe::Result {
     let mut files = Vec::new();
     let mut sample = false;
-    let mut mailbox_path: Option<PathBuf> = None;
+
     let mut after_update = false;
     let mut args = std::env::args().skip(1);
@@ -1899,5 +1912,5 @@ fn main() -> eframe::Result {
             "--control-agents-only" => control_agents_only = true,
             "--sample" => sample = true,
-            "--mailbox" => mailbox_path = args.next().map(PathBuf::from),
+            "--mailbox" => { args.next(); }
             // Started by the version this one replaced: it is let go first.
             self_update::AFTER_UPDATE => after_update = true,
@@ -1911,4 +1924,9 @@ fn main() -> eframe::Result {
     // A copy that updates itself: a new version waits for the one it replaced to have gone,
     // and finds out what came of the last update (\`self_update\`).
+    // Finder, the Dock and window restoration don't carry the launcher's arguments.
+    let mailbox_path = Some(edition_mailbox(root));
+    if let Some(parent) = mailbox_path.as_ref().and_then(|p| p.parent()) {
+        std::fs::create_dir_all(parent).expect("Cannot open the edition mailbox folder");
+    }
     let updates = HostUpdates::of_this_copy();
     let mut update_start = match &updates {
@@ -1968,4 +1986,6 @@ fn main() -> eframe::Result {
         None => Some(single_instance::none()),
     };
+    // Only the process that owns the window may update the launcher's PID.
+    let _ = std::fs::write(root.join("running"), std::process::id().to_string());
     // A start of a new version is counted, and one whose window lasts a minute worked. Only now that
     // this start makes a window of its own: one that handed its files to the window already open is
diff --git a/crates/control-key/src/lib.rs b/crates/control-key/src/lib.rs
index be2beb9..33ecead 100644
--- a/crates/control-key/src/lib.rs
+++ b/crates/control-key/src/lib.rs
@@ -18,14 +18,5 @@ mod tests;
 /// \`$XDG_CONFIG_HOME/mailcraft\` or \`~/.config/mailcraft\`.
 pub fn settings_dir() -> Option<PathBuf> {
-    if cfg!(target_os = "macos") {
-        std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support/MailCraft"))
-    } else if cfg!(windows) {
-        std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join("MailCraft"))
-    } else {
-        std::env::var_os("XDG_CONFIG_HOME")
-            .map(PathBuf::from)
-            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
-            .map(|c| c.join("mailcraft"))
-    }
+    Some(PathBuf::from(env!("MAILCRAFT_EDITION_ROOT")).join("settings"))
 }

diff --git a/crates/engine/src/io.rs b/crates/engine/src/io.rs
index 5ec658e..9ec495f 100644
--- a/crates/engine/src/io.rs
+++ b/crates/engine/src/io.rs
@@ -118,4 +118,8 @@ impl Format {
 /// ([\`open_path\`]).
 pub fn read_mailbox(bytes: &[u8]) -> Result<Mailbox, String> {
+    read_mailbox_with_policy(bytes, false)
+}
+
+pub fn read_mailbox_with_policy(bytes: &[u8], reject_repairs: bool) -> Result<Mailbox, String> {
     if bytes.starts_with(INDEX_MAGIC) {
         return Err(KEPT_BESIDE.into());
@@ -138,4 +142,7 @@ pub fn read_mailbox(bytes: &[u8]) -> Result<Mailbox, String> {
     }
     for line in mb.repair() {
+        if reject_repairs {
+            return Err(line);
+        }
         log::warn!("mailbox repaired: {line}");
     }
`;
