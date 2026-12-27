// Applied only to the pinned native checkout. Keep the real home for Keychain.
// Keep mail under the settings root that the upstream removal command checks.
// Opened attachments and Keychain entries must not overlap the official app.
// The private validation command reads a browser export without opening a window.
export const mailCraftSourcePatch = `diff --git a/apps/mailcraft/Cargo.toml b/apps/mailcraft/Cargo.toml
index faf5560..4aad705 100644
--- a/apps/mailcraft/Cargo.toml
+++ b/apps/mailcraft/Cargo.toml
@@ -89,2 +89,3 @@ winresource = "0.1.34"
 [target.'cfg(target_os = "macos")'.dependencies]
+sha2 = { workspace = true }
 # Finder double-click, Open With, Dock drops and \`open -a MailCraft note.eml\` arrive as a
diff --git a/apps/mailcraft/src/main.rs b/apps/mailcraft/src/main.rs
index dfbfd43..1bcdc08 100644
--- a/apps/mailcraft/src/main.rs
+++ b/apps/mailcraft/src/main.rs
@@ -1868,5 +1868,52 @@ fn already_open() {
 }

+// Reopen the published copy even when macOS restores an older executable URL.
+fn published_app(dir: &std::path::Path) -> Option<PathBuf> {
+    use sha2::{Digest, Sha256};
+    let state: serde_json::Value = serde_json::from_slice(&std::fs::read(dir.join("editions.json")).ok()?).ok()?;
+    let expected = state["saved"]["mailCraftHash"].as_str()?;
+    let app = dir.join("MailCraft.app/Contents/MacOS/MailCraft").canonicalize().ok()?;
+    let hash = Sha256::digest(std::fs::read(&app).ok()?);
+    let hex: String = hash.iter().map(|b| format!("{b:02x}")).collect();
+    (hex == expected).then_some(app)
+}
+
+fn mailbox_key(key: &str) -> bool {
+    key == "default" || (key.len() == 36 && key.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'))
+}
+
+fn edition_mailbox(root: &std::path::Path, requested: Option<&str>) -> PathBuf {
+    let dir = root.join("MailCraft/mailboxes");
+    let selected = std::fs::read_to_string(dir.join("selected")).unwrap_or_default();
+    let key = requested.or_else(|| selected.lines().next()).filter(|s| mailbox_key(s)).unwrap_or("default");
+    dir.join(key).join("mailbox.mailcraft")
+}
+
+// Commit a switch only after the reader has opened that exact mailbox.
+fn remember_mailbox(root: &std::path::Path, key: &str, opened: Option<&std::path::Path>) -> std::io::Result<()> {
+    if mailbox_key(key) && opened == Some(edition_mailbox(root, Some(key)).as_path()) {
+        let dir = root.join("MailCraft/mailboxes");
+        let temp = dir.join(format!(".selected-{}", std::process::id()));
+        std::fs::write(&temp, key)?;
+        std::fs::rename(temp, dir.join("selected"))?;
+    }
+    Ok(())
+}
+
 fn main() -> eframe::Result {
+    let root = std::path::Path::new(env!("MAILCRAFT_EDITION_ROOT"));
+    let Some(app) = published_app(std::path::Path::new(env!("MAILCRAFT_APP_DIR"))) else {
+        std::process::exit(1);
+    };
+    if std::env::current_exe().ok().and_then(|p| p.canonicalize().ok()) != Some(app.clone()) {
+        use std::os::unix::process::CommandExt;
+        let _ = std::process::Command::new(app).args(std::env::args_os().skip(1)).exec();
+        std::process::exit(1);
+    }
+    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--check-browser-mailbox")) {
+        let valid = std::env::args_os().nth(2).and_then(|path| std::fs::read(path).ok())
+            .is_some_and(|bytes| mailcraft_engine::io::read_mailbox_with_policy(&bytes, true).is_ok());
+        std::process::exit(if valid { 0 } else { 1 });
+    }
     // First, so the panic hook and every start-up warning are recorded (\`logging\`).
     let logger = logging::install();
@@ -1891,5 +1938,5 @@ fn main() -> eframe::Result {
     let mut files = Vec::new();
     let mut sample = false;
-    let mut mailbox_path: Option<PathBuf> = None;
+
     let mut after_update = false;
     let mut args = std::env::args().skip(1);
@@ -1899,5 +1946,5 @@ fn main() -> eframe::Result {
             "--control-agents-only" => control_agents_only = true,
             "--sample" => sample = true,
-            "--mailbox" => mailbox_path = args.next().map(PathBuf::from),
+            "--mailbox" => { args.next(); }
             // Started by the version this one replaced: it is let go first.
             self_update::AFTER_UPDATE => after_update = true,
@@ -1911,4 +1958,10 @@ fn main() -> eframe::Result {
     // A copy that updates itself: a new version waits for the one it replaced to have gone,
     // and finds out what came of the last update (\`self_update\`).
+    // Finder, the Dock and window restoration don't carry the launcher's arguments.
+    let requested = std::env::var("MAILCRAFT_OPEN_MAILBOX").ok();
+    let mailbox_path = Some(edition_mailbox(root, requested.as_deref()));
+    if let Some(parent) = mailbox_path.as_ref().and_then(|p| p.parent()) {
+        std::fs::create_dir_all(parent).expect("Cannot open the edition mailbox folder");
+    }
     let updates = HostUpdates::of_this_copy();
     let mut update_start = match &updates {
@@ -1968,4 +2021,6 @@ fn main() -> eframe::Result {
         None => Some(single_instance::none()),
     };
+    // Only the process that owns the window may update the launcher's PID.
+    let _ = std::fs::write(root.join("running"), std::process::id().to_string());
     // A start of a new version is counted, and one whose window lasts a minute worked. Only now that
     // this start makes a window of its own: one that handed its files to the window already open is
@@ -2111,4 +2166,9 @@ fn main() -> eframe::Result {
                 let (mailbox, path, unavailable, again, unchecked, damaged) =
                     (arrival.mailbox, arrival.path, arrival.unavailable, arrival.again, arrival.unchecked, arrival.damaged);
+                if let Some(key) = requested.as_deref().filter(|_| !damaged && matches!(arrival.trouble, None | Some(mailcraft_ui_egui::opening::Trouble::Repaired(_)))) {
+                    if let Err(e) = remember_mailbox(root, key, path.as_deref()) {
+                        log::warn!("Could not remember mailbox: {e}");
+                    }
+                }
                 let mut session = Session::new(mailbox);
                 session.zimbra = zimbra_switch();
diff --git a/apps/mailcraft/src/opened_files.rs b/apps/mailcraft/src/opened_files.rs
index a23347a..2dc124c 100644
--- a/apps/mailcraft/src/opened_files.rs
+++ b/apps/mailcraft/src/opened_files.rs
@@ -47,14 +47,5 @@ const DEPTH: usize = 3;
 /// The folder for all runs: in this user's cache folder.
 pub fn base() -> Option<PathBuf> {
-    let cache = if cfg!(windows) {
-        std::env::var_os("LOCALAPPDATA").map(PathBuf::from)
-    } else if cfg!(target_os = "macos") {
-        std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Caches"))
-    } else {
-        std::env::var_os("XDG_CACHE_HOME")
-            .map(PathBuf::from)
-            .filter(|p| p.is_absolute())
-            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".cache")))
-    }?;
+    let cache = PathBuf::from(env!("MAILCRAFT_EDITION_ROOT")).join("cache");
     cache.is_absolute().then(|| cache.join("MailCraft").join("Attachments"))
 }
diff --git a/apps/mailcraft/src/secrets.rs b/apps/mailcraft/src/secrets.rs
index 5fc6276..c63fbad 100644
--- a/apps/mailcraft/src/secrets.rs
+++ b/apps/mailcraft/src/secrets.rs
@@ -56,5 +56,5 @@ mod os {
     /// \`service\` and \`username\` attributes are the two. (keyring 3, which 0.4 used, filed them
     /// alike; the attributes it added in the Secret Service are not searched on.)
-    pub(super) const SERVICE: &str = "MailCraft";
+    pub(super) const SERVICE: &str = env!("MAILCRAFT_KEYCHAIN_SERVICE");

     /// Opens the system's store.
@@ -482,6 +482,6 @@ mod tests {
             os::OsStore::with(Box::new(move || Ok(mock.clone())))
         };
-        let entry = |user: &str| mock.build("MailCraft", user, None).unwrap();
-        assert_eq!(os::SERVICE, "MailCraft");
+        let entry = |user: &str| mock.build(os::SERVICE, user, None).unwrap();
+        assert_ne!(os::SERVICE, "MailCraft");

         // Kept by an earlier version, in two pieces: found and put back together.
diff --git a/crates/control-key/src/lib.rs b/crates/control-key/src/lib.rs
index be2beb9..9975be3 100644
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
+    Some(PathBuf::from(env!("MAILCRAFT_EDITION_ROOT")).join("MailCraft"))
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
diff --git a/crates/ui-egui/src/data_removal.rs b/crates/ui-egui/src/data_removal.rs
index bdd844e..fc1ddae 100644
--- a/crates/ui-egui/src/data_removal.rs
+++ b/crates/ui-egui/src/data_removal.rs
@@ -590,6 +590,5 @@ impl MailApp {
                 tl!("The system's credential store").to_string(),
                 Why::Io(
-                    tl!("the names of some sign-ins and private keys kept there couldn't be read, so they may still be there: look for entries named MailCraft, but keep those with “mailbox-key” in the name, unless this list says that they could not be removed: a mailbox may still need them")
-                        .to_string(),
+                    crate::i18n::fmt(tl!("the names of some sign-ins and private keys kept there couldn't be read, so they may still be there: look for entries named {service}. Leave the official MailCraft entries alone. For this edition only, delete them, but keep those with “mailbox-key” in the name unless this list says they could not be removed: a mailbox may still need them."), &[("service", env!("MAILCRAFT_KEYCHAIN_SERVICE"))]),
                 ),
             ));
@@ -604,6 +603,5 @@ impl MailApp {
                 tl!("The system's credential store").to_string(),
                 Why::Io(
-                    tl!("something MailCraft kept there may still be there: unlock it if it is locked, look for entries named MailCraft and delete them, but keep those with “mailbox-key” in the name, unless this list says that they could not be removed: a mailbox may still need them")
-                        .to_string(),
+                    crate::i18n::fmt(tl!("something MailCraft kept there may still be there: unlock it if it is locked, look for entries named {service}. Leave the official MailCraft entries alone. For this edition only, delete them, but keep those with “mailbox-key” in the name unless this list says they could not be removed: a mailbox may still need them."), &[("service", env!("MAILCRAFT_KEYCHAIN_SERVICE"))]),
                 ),
             ));
diff --git a/crates/ui-egui/src/data_removal_tests.rs b/crates/ui-egui/src/data_removal_tests.rs
index b15eb65..d60aa60 100644
--- a/crates/ui-egui/src/data_removal_tests.rs
+++ b/crates/ui-egui/src/data_removal_tests.rs
@@ -721,5 +721,5 @@ fn entries_only_sealed_settings_name_go_too_or_the_owner_is_told() {
         }
         let left = store.0.lock().unwrap().len();
-        let told = matches!(&a.dialog, Some(Dialog::Report { lines, .. }) if lines.iter().any(|l| l.contains("look for entries named MailCraft")));
+        let told = matches!(&a.dialog, Some(Dialog::Report { lines, .. }) if lines.iter().any(|l| l.contains(concat!("look for entries named ", env!("MAILCRAFT_KEYCHAIN_SERVICE"), ". Leave the official MailCraft entries alone."))));
         assert_eq!((left, told), if key_there { (0, false) } else { (2, true) }, "{by_hand} {key_there}");
     }
diff --git a/crates/ui-egui/src/lib.rs b/crates/ui-egui/src/lib.rs
index f7168fb..9f48ffd 100644
--- a/crates/ui-egui/src/lib.rs
+++ b/crates/ui-egui/src/lib.rs
@@ -1183,6 +1183,6 @@ pub fn store_trouble_notice(trouble: StoreTrouble) -> String {

 /// What giving up the names of entries that stayed means: on its button, and once it is done.
-pub(crate) fn names_forgotten() -> &'static str {
-    tl!("MailCraft no longer keeps track of these sign-ins. They may still be in the system's credential store, in entries named MailCraft.")
+pub(crate) fn names_forgotten() -> String {
+    crate::i18n::fmt(tl!("MailCraft no longer keeps track of these sign-ins. They may still be in the system's credential store, in entries named {service}. Leave the official MailCraft entries alone."), &[("service", env!("MAILCRAFT_KEYCHAIN_SERVICE"))])
 }

@@ -4988,5 +4988,5 @@ impl MailApp {
         }
         if left.iter().any(|key| self.ui.remembered_keys.contains(key)) {
-            self.status(tl!("What was remembered may still be in the system's credential store, in entries named MailCraft."));
+            self.status(crate::i18n::fmt(tl!("What was remembered may still be in the system's credential store, in entries named {service}. Leave the official MailCraft entries alone."), &[("service", env!("MAILCRAFT_KEYCHAIN_SERVICE"))]));
         }
     }
diff --git a/crates/ui-egui/src/secret_locked_tests.rs b/crates/ui-egui/src/secret_locked_tests.rs
index 2f2d01e..3090744 100644
--- a/crates/ui-egui/src/secret_locked_tests.rs
+++ b/crates/ui-egui/src/secret_locked_tests.rs
@@ -554,5 +554,5 @@ fn removing_all_data_deletes_what_was_kept_and_lists_what_a_locked_store_holds()
         assert!(NOTED.iter().all(|k| lines.contains(k)), "{lines}");
         assert_eq!(lines.matches("credential store: ").count(), NOTED.len() + 2, "{lines}");
-        assert!(lines.contains("look for entries named MailCraft"), "{lines}");
+        assert!(lines.contains(concat!("look for entries named ", env!("MAILCRAFT_KEYCHAIN_SERVICE"), ". Leave the official MailCraft entries alone.")), "{lines}");
         assert_eq!(store.prompted(), 1, "one prompt for the private key and the sign-ins together");
     }
`;
