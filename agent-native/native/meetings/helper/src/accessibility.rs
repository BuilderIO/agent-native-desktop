//! macOS Accessibility (AX) bridge — read the focused UI element's text.
//!
//! This powers the personal-vocabulary auto-learn loop in
//! `templates/clips/desktop/src/lib/personal-vocabulary.ts`. After a
//! dictation pastes text into whatever app the user is in, the JS polls
//! `read_focused_field_text` every 200ms for ~10s. If the user edits a
//! single word ("kublectl" -> "kubectl") we record the term/replacement
//! pair as a vocabulary entry that biases future recognitions.
//!
//! ## Permission model
//!
//! macOS Accessibility cannot be granted via an entitlement — the user
//! must explicitly trust the app under
//! System Settings -> Privacy & Security -> Accessibility. We expose three
//! commands:
//!
//!   - `accessibility_check_permission()` — silent, returns whether the
//!     process is currently trusted. NEVER prompts.
//!   - `accessibility_request_permission()` — explicitly prompts the user
//!     (System Settings opens with our row highlighted). Only call this
//!     from a settings UI gesture.
//!   - `read_focused_field_text()` — returns the focused field's text, or
//!     "" if not trusted / nothing focused / unreadable. Never prompts,
//!     never panics, never blocks meaningfully (<5ms typical).
//!
//! `personal-vocabulary.ts` calls `read_focused_field_text` only — if it
//! returns "" repeatedly, the JS quietly stops polling. Auto-prompting on
//! every paste would be intrusive.
//!
//! ## API used
//!
//! From `ApplicationServices.framework`:
//!
//!   - `AXIsProcessTrustedWithOptions(options: CFDictionary?) -> bool`
//!   - `AXUIElementCreateSystemWide() -> AXUIElementRef`
//!   - `AXUIElementCopyAttributeValue(element, attr, &out) -> AXError`
//!   - kAXTrustedCheckOptionPrompt key
//!
//! Attributes:
//!
//!   - `AXFocusedUIElement` — the system-wide focused element
//!   - `AXValue` — the element's text value (for text fields, AXTextField,
//!     AXTextArea, contenteditable, etc.)
//!
//! ## Edge cases
//!
//!   - Apps that don't expose `AXFocusedUIElement` (some Electron apps
//!     with custom focus management) -> we get null and return "".
//!   - Chrome/web fields: AX values for `<input>`/`<textarea>` work fine.
//!     For `contenteditable` divs the value can sometimes come back as the
//!     full document body — `diffSingleWord` in JS filters those out.
//!   - Password fields: AX deliberately blocks reads — value comes back
//!     null/empty. We return "". (Good for privacy.)
//!   - AXValue can also be a CFNumber (sliders) or CFURL — we only return
//!     a String when it's a CFString; otherwise "".

use serde::{Deserialize, Serialize};

#[cfg(not(feature = "tauri-host"))]
#[path = "speaker_attribution.rs"]
mod speaker_attribution;
#[cfg(not(feature = "tauri-host"))]
pub(crate) use speaker_attribution::{monitor_speakers, SpeakerMonitor, SpeakerTarget};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AccessibilityFingerprint {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub document: Option<AccessibilitySemanticNode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub focused: Option<AccessibilitySemanticNode>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub visible_labels: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AccessibilitySemanticNode {
    pub role: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub document: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selected_text: Option<String>,
}

const MAX_AX_NODES: usize = 6;
const MAX_AX_DEPTH: usize = 1;
const MAX_AX_STRING_BYTES: usize = 160;
const MAX_AX_LABELS: usize = 8;
const MAX_AX_TOTAL_BYTES: usize = 1_200;

fn safe_ax_text(value: Option<String>, remaining: &mut usize) -> Option<String> {
    let value = value?;
    let value = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if value.is_empty() || looks_like_credential(&value) {
        return None;
    }
    let limit = MAX_AX_STRING_BYTES.min(*remaining);
    if limit == 0 {
        return None;
    }
    let mut end = value.len().min(limit);
    while end > 0 && !value.is_char_boundary(end) {
        end -= 1;
    }
    let value = value[..end].to_string();
    if value.is_empty() {
        return None;
    }
    *remaining = remaining.saturating_sub(value.len());
    Some(value)
}

fn looks_like_credential(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    if [
        "password",
        "passcode",
        "secret=",
        "client secret",
        "api key",
        "api_key",
        "access token",
        "auth token",
        "bearer ",
    ]
    .iter()
    .any(|marker| lower.contains(marker))
    {
        return true;
    }
    let compact = value
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect::<String>();
    let tokenish = compact.len() >= 32
        && compact
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'));
    let jwtish = compact.matches('.').count() == 2 && compact.len() >= 32;
    let private_key = value.contains("-----BEGIN") && value.contains("PRIVATE KEY-----");
    tokenish || jwtish || private_key
}

fn role_is_secure(role: &str) -> bool {
    let role = role.to_ascii_lowercase();
    role.contains("secure") || role.contains("password")
}

fn safe_ax_url(url: String, remaining: &mut usize) -> Option<String> {
    let url = url.split(['?', '#']).next()?;
    let authority = url
        .split_once("://")?
        .1
        .split('/')
        .next()
        .unwrap_or_default();
    if authority.is_empty()
        || authority.contains('@')
        || url.len() > *remaining
        || url.chars().any(|ch| ch.is_whitespace() || ch.is_control())
        || url.split('/').skip(3).any(looks_like_credential)
    {
        return None;
    }
    *remaining -= url.len();
    Some(url.to_owned())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveWindowContext {
    pub app_name: Option<String>,
    pub window_title: Option<String>,
    pub bundle_id: Option<String>,
    pub source: String,
}

#[cfg(feature = "tauri-host")]
#[tauri::command]
pub async fn active_window_context() -> Result<ActiveWindowContext, String> {
    #[cfg(target_os = "macos")]
    {
        Ok(macos::active_window_context_impl())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(ActiveWindowContext {
            app_name: None,
            window_title: None,
            bundle_id: None,
            source: "unsupported".into(),
        })
    }
}

#[cfg(feature = "tauri-host")]
#[tauri::command]
pub async fn read_focused_field_text() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        Ok(macos::read_focused_field_text_impl())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("Accessibility API not available on this OS".into())
    }
}

pub fn focused_text_field_available() -> bool {
    #[cfg(target_os = "macos")]
    {
        macos::focused_text_field_available_impl()
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

#[cfg(feature = "tauri-host")]
#[tauri::command]
pub async fn accessibility_check_permission() -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        Ok(macos::is_trusted(false))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("Accessibility API not available on this OS".into())
    }
}

#[cfg(feature = "tauri-host")]
#[tauri::command]
pub async fn accessibility_request_permission() -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        Ok(macos::is_trusted(true))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("Accessibility API not available on this OS".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(not(feature = "tauri-host"))]
    mod speakers {
        use super::super::speaker_attribution::{
            confirmed_span, observation_ranges, only_match, sample_speaker, write_observations,
            SpeakerNode, SpeakerPlatform, SpeakerTarget,
        };
        use serde_json::json;
        use std::time::{Duration, Instant};

        fn node(
            role: &str,
            classes: &[&str],
            label: Option<&str>,
            children: Vec<SpeakerNode>,
        ) -> SpeakerNode {
            SpeakerNode {
                role: role.into(),
                classes: classes.iter().map(|class| (*class).into()).collect(),
                label: label.map(str::to_owned),
                children,
            }
        }

        #[test]
        fn chrome_meet_requires_its_own_room_and_an_explicit_remote_indicator() {
            let chrome = json!({
                "platform": "meet",
                "bundleId": "com.google.Chrome",
                "pid": 123,
                "windowId": "456",
                "documentId": "654",
                "joinUrl": "https://meet.google.com/abc-defg-hij/?authuser=0"
            });
            let mut safari = chrome.clone();
            safari["bundleId"] = json!("com.apple.Safari");
            assert!(SpeakerTarget::parse(&safari).is_none());
            let mut no_document = chrome.clone();
            no_document.as_object_mut().unwrap().remove("documentId");
            assert!(SpeakerTarget::parse(&no_document).is_none());
            let target = SpeakerTarget::parse(&chrome).unwrap();
            let SpeakerPlatform::Meet {
                room: meeting,
                document: 654,
            } = &target.platform
            else {
                unreachable!()
            };
            assert_eq!(meeting.as_str(), "https://meet.google.com/abc-defg-hij");
            let tile = |classes: &[&str], label, active: bool| {
                let indicator = if active { vec!["kssMZb"] } else { Vec::new() };
                node(
                    "AXGroup",
                    classes,
                    None,
                    vec![node("AXStaticText", &indicator, Some(label), vec![])],
                )
            };
            let meeting = |tiles| node("AXWebArea", &[], None, tiles);
            assert_eq!(
                target.platform.active_speaker(&[meeting(vec![
                    tile(&["dkjMxf"], "Ari", true),
                    tile(&["aGWPv"], "Local", false),
                ])]),
                Some("Ari")
            );
            assert!(target
                .platform
                .active_speaker(&[meeting(vec![
                    tile(&["dkjMxf"], "Ari", true),
                    tile(&["aGWPv"], "Local", true),
                ])])
                .is_none());
            assert!(target
                .platform
                .active_speaker(&[meeting(vec![tile(&["dkjMxf"], "Local (You)", true),])])
                .is_none());
            assert!(target
                .platform
                .active_speaker(&[meeting(vec![]), meeting(vec![])])
                .is_none());
            let mut ambiguous = tile(&["dkjMxf"], "Ari", true);
            ambiguous
                .children
                .insert(0, node("AXStaticText", &[], Some("Presentation"), vec![]));
            assert!(target
                .platform
                .active_speaker(&[meeting(vec![ambiguous])])
                .is_none());
        }

        #[test]
        fn teams_requires_one_named_active_remote_tile() {
            let tile = |label, active| {
                node(
                    "AXMenuItem",
                    &[],
                    Some(label),
                    vec![node(
                        "AXGroup",
                        &[if active {
                            "vdi-frame-occlusion"
                        } else {
                            "vdi-occlusion"
                        }],
                        None,
                        vec![],
                    )],
                )
            };
            let meeting = |tiles| node("AXWindow", &[], None, tiles);
            let ari = "Ari, Context menu is available";
            let sam = "Sam, Context menu is available";
            let target = SpeakerPlatform::Teams;
            assert_eq!(
                target.active_speaker(&[meeting(vec![tile(ari, true), tile(sam, false)])]),
                Some("Ari")
            );
            assert!(target
                .active_speaker(&[meeting(vec![tile(ari, true), tile(sam, true)])])
                .is_none());
            assert!(target
                .active_speaker(&[meeting(vec![tile("Myself video, Has context menu", true)])])
                .is_none());
            assert!(target
                .active_speaker(&[meeting(vec![tile("Doe, Ari, Has context menu", true)])])
                .is_none());
            assert!(target
                .active_speaker(&[
                    meeting(vec![tile(ari, true)]),
                    meeting(vec![tile(sam, true)])
                ])
                .is_none());
        }

        #[test]
        fn zoom_requires_the_compact_talking_label_and_filters_self() {
            let main = || {
                node(
                    "AXWindow",
                    &[],
                    None,
                    vec![node(
                        "AXOutline",
                        &[],
                        None,
                        vec![node("AXStaticText", &[], Some("Local (me)"), vec![])],
                    )],
                )
            };
            let compact = |label| {
                node(
                    "AXWindow",
                    &[],
                    None,
                    vec![
                        node("AXButton", &[], Some("Show active speaker video"), vec![]),
                        node("AXStaticText", &[], Some(label), vec![]),
                    ],
                )
            };
            let target = SpeakerPlatform::Zoom;
            assert!(target
                .active_speaker(&[main(), compact("Talking: Ari")])
                .is_none());
            let mut meeting = compact("Talking: Ari");
            meeting.children.extend(main().children);
            assert_eq!(target.active_speaker(&[meeting]), Some("Ari"));
            assert!(target
                .active_speaker(&[main(), compact("Talking: Local")])
                .is_none());
            assert!(target.active_speaker(&[compact("Talking: Ari")]).is_none());
            assert!(target.active_speaker(&[main(), compact("Ari")]).is_none());
        }

        #[test]
        fn speaker_read_rejects_unbound_or_ambiguous_windows() {
            let native = json!({"platform": "teams"});
            assert!(SpeakerTarget::parse(&native).is_none());
            let target = SpeakerTarget::parse(&json!({
                "platform": "teams",
                "bundleId": "com.microsoft.teams2",
                "pid": 123,
                "windowId": "456",
            }))
            .unwrap();
            assert_eq!(target.pid, 123);
            assert_eq!(
                only_match([400, 456].into_iter().filter(|&id| id == target.window)),
                Some(456)
            );
            assert_eq!(
                only_match([400, 789].into_iter().filter(|&id| id == target.window)),
                None
            );
            assert_eq!(
                only_match([456, 456].into_iter().filter(|&id| id == target.window)),
                None
            );
        }

        #[test]
        fn speaker_poll_checks_permission_before_and_after_reading_and_uses_current_samples() {
            use std::cell::Cell;

            let permitted = Cell::new(false);
            let samples = Cell::new(16_000);
            let allowed = || permitted.get();
            let position = || Some(samples.get());
            let mut last_sample = 0;
            assert!(
                sample_speaker(&allowed, &position, &mut last_sample, || panic!(
                    "read without permission"
                ))
                .is_none()
            );

            permitted.set(true);
            assert!(sample_speaker(&allowed, &position, &mut last_sample, || {
                permitted.set(false);
                Some("Ari".into())
            })
            .is_none());

            permitted.set(true);
            samples.set(16_800);
            let (offset, _, name) = sample_speaker(&allowed, &position, &mut last_sample, || {
                samples.set(17_600);
                Some("Ari".into())
            })
            .unwrap();
            assert_eq!((offset, name.as_str()), (1_100, "Ari"));
            assert!(sample_speaker(&allowed, &position, &mut last_sample, || {
                panic!("read without recording progress")
            })
            .is_none());
        }

        #[test]
        fn speaker_strings_are_bounded_and_preserve_name_boundaries() {
            use super::super::macos::read_speaker_string;
            use core_foundation::string::CFString;

            assert_eq!(
                read_speaker_string(&CFString::new("𝄞 Ari")).as_deref(),
                Some("𝄞 Ari")
            );
            assert!(read_speaker_string(&CFString::new("Ari\0Sam")).is_none());
            assert!(read_speaker_string(&CFString::new(&"x".repeat(2049))).is_none());
        }

        #[test]
        fn speaker_journal_does_not_append_through_a_symbolic_link() {
            use std::fs;
            use std::os::unix::fs::symlink;

            let directory = std::env::temp_dir()
                .join(format!("meeting-speaker-journal-{}", std::process::id()));
            fs::create_dir(&directory).unwrap();
            let target = directory.join("unrelated.txt");
            fs::write(&target, b"unchanged").unwrap();
            symlink(&target, directory.join("system-0.speakers.jsonl")).unwrap();
            let result = write_observations(&directory, 0, 500, "Ari");
            let content = fs::read(&target).unwrap();
            fs::remove_dir_all(directory).unwrap();
            assert!(result.is_err());
            assert_eq!(content, b"unchanged");
        }

        #[test]
        fn speaker_spans_cross_chunk_boundaries_without_bridging_gaps() {
            let now = Instant::now();
            let reading = (10_200, now, "Ari");
            let prior = (9_750, now - Duration::from_millis(500), "Ari");
            let (start, end, _) = confirmed_span(Some(prior), reading).unwrap();
            assert_eq!(
                observation_ranges(start, end).collect::<Vec<_>>(),
                vec![(0, 9_750, 10_000), (1, 10_000, 10_200)]
            );
            assert!(confirmed_span(Some(prior), (10_200, now, "Sam")).is_none());
            assert!(
                confirmed_span(Some((9_750, now - Duration::from_secs(1), "Ari")), reading)
                    .is_none()
            );
            assert!(confirmed_span(None, reading).is_none());
        }
    }

    #[test]
    fn ax_text_is_bounded_and_budgeted() {
        let mut remaining = 12;
        let value = safe_ax_text(Some("a very long accessible title".into()), &mut remaining)
            .expect("safe title");
        assert_eq!(value.len(), 12);
        assert_eq!(remaining, 0);
        assert!(safe_ax_text(Some("another title".into()), &mut remaining).is_none());
    }

    #[test]
    fn credential_shaped_text_is_not_retained() {
        let mut remaining = MAX_AX_TOTAL_BYTES;
        assert!(safe_ax_text(Some("password: hunter2".into()), &mut remaining).is_none());
        assert!(
            safe_ax_text(Some("API key: short-but-sensitive".into()), &mut remaining).is_none()
        );
        assert!(safe_ax_text(
            Some("eyJhbGciOiJIUzI1NiJ9.abcdefghijklmnopqrstuvwxyz.0123456789abcdef".into()),
            &mut remaining
        )
        .is_none());
        assert!(role_is_secure("AXSecureTextField"));
        assert!(safe_ax_url(
            "https://alice:secret@example.test/document".into(),
            &mut remaining
        )
        .is_none());
        assert!(safe_ax_url(
            "https://example.test/session/abcdefghijklmnopqrstuvwxyz123456".into(),
            &mut remaining
        )
        .is_none());
    }

    #[test]
    fn meeting_urls_keep_the_full_identity_and_redact_query_parameters() {
        let mut remaining = MAX_AX_TOTAL_BYTES;
        let meet = "https://meet.google.com/abc-defg-hij";
        assert_eq!(
            safe_ax_url(format!("{meet}?authuser=0#section"), &mut remaining).as_deref(),
            Some(meet)
        );
        let teams_prefix = format!(
            "https://teams.microsoft.com/l/meetup-join/19%3ameeting_{}",
            "abc%2D".repeat(28)
        );
        let first = format!("{teams_prefix}first%40thread.v2/0");
        let second = format!("{teams_prefix}second%40thread.v2/0");
        for url in [first, second] {
            assert_eq!(
                safe_ax_url(url.clone(), &mut remaining).as_deref(),
                Some(url.as_str())
            );
            let mut insufficient = url.len() - 1;
            assert!(safe_ax_url(url, &mut insufficient).is_none());
        }
    }
}

#[cfg(target_os = "macos")]
pub(crate) mod macos {
    use super::{
        role_is_secure, safe_ax_text, safe_ax_url, AccessibilityFingerprint,
        AccessibilitySemanticNode, ActiveWindowContext, MAX_AX_DEPTH, MAX_AX_LABELS, MAX_AX_NODES,
        MAX_AX_TOTAL_BYTES,
    };
    use core_foundation::array::CFArray;
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::dictionary::CFDictionary;
    use core_foundation::number::CFNumber;
    use core_foundation::string::CFString;
    use core_graphics::window::{
        kCGNullWindowID, kCGWindowListExcludeDesktopElements, kCGWindowListOptionOnScreenOnly,
        CGWindowListCopyWindowInfo,
    };
    use std::ffi::c_void;
    use std::ptr;
    #[cfg(not(feature = "tauri-host"))]
    use std::time::{Duration, Instant};

    type CFTypeRef = *const c_void;
    type CFStringRef = *const c_void;
    type CFDictionaryRef = *const c_void;
    type CFArrayRef = *const c_void;
    type CFBooleanRef = *const c_void;
    type CFAllocatorRef = *const c_void;
    type CFIndex = isize;
    type CFTypeID = usize;
    type Boolean = u8;
    type AXUIElementRef = *const c_void;
    type AXError = i32;

    const AX_ERROR_SUCCESS: AXError = 0;

    const K_CF_STRING_ENCODING_UTF8: u32 = 0x08000100;
    const IGNORED_WINDOW_OWNERS: &[&str] = &[
        "Clips",
        "Clips Dev",
        "Control Center",
        "Dock",
        "Notification Center",
        "SystemUIServer",
        "Window Server",
    ];

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> Boolean;
        fn AXUIElementCreateSystemWide() -> AXUIElementRef;
        fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
        fn AXUIElementCopyAttributeValue(
            element: AXUIElementRef,
            attribute: CFStringRef,
            value: *mut CFTypeRef,
        ) -> AXError;
        #[cfg(not(feature = "tauri-host"))]
        fn AXUIElementGetTypeID() -> CFTypeID;
        #[cfg(not(feature = "tauri-host"))]
        fn AXUIElementSetMessagingTimeout(element: AXUIElementRef, timeout: f32) -> AXError;
        #[cfg(not(feature = "tauri-host"))]
        fn AXUIElementSetAttributeValue(
            element: AXUIElementRef,
            attribute: CFStringRef,
            value: CFTypeRef,
        ) -> AXError;
        static kAXTrustedCheckOptionPrompt: CFStringRef;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringCreateWithCString(
            allocator: CFAllocatorRef,
            c_str: *const i8,
            encoding: u32,
        ) -> CFStringRef;
        fn CFStringGetCStringPtr(string: CFStringRef, encoding: u32) -> *const i8;
        fn CFStringGetLength(string: CFStringRef) -> CFIndex;
        fn CFStringGetMaximumSizeForEncoding(length: CFIndex, encoding: u32) -> CFIndex;
        fn CFStringGetCString(
            string: CFStringRef,
            buffer: *mut i8,
            buffer_size: CFIndex,
            encoding: u32,
        ) -> Boolean;
        fn CFRelease(cf: CFTypeRef);
        fn CFGetTypeID(cf: CFTypeRef) -> CFTypeID;
        #[cfg(not(feature = "tauri-host"))]
        fn CFHash(cf: CFTypeRef) -> usize;
        fn CFStringGetTypeID() -> CFTypeID;
        fn CFBooleanGetTypeID() -> CFTypeID;
        fn CFURLGetTypeID() -> CFTypeID;
        fn CFArrayGetCount(array: CFArrayRef) -> CFIndex;
        fn CFArrayGetValueAtIndex(array: CFArrayRef, index: CFIndex) -> *const c_void;
        fn CFURLGetString(url: CFTypeRef) -> CFStringRef;
        fn CFDictionaryCreate(
            allocator: CFAllocatorRef,
            keys: *const *const c_void,
            values: *const *const c_void,
            num_values: CFIndex,
            key_callbacks: *const c_void,
            value_callbacks: *const c_void,
        ) -> CFDictionaryRef;
        static kCFTypeDictionaryKeyCallBacks: c_void;
        static kCFTypeDictionaryValueCallBacks: c_void;
        static kCFBooleanTrue: CFBooleanRef;
    }

    unsafe fn cfstr(s: &str) -> CFStringRef {
        let c = std::ffi::CString::new(s).unwrap();
        CFStringCreateWithCString(ptr::null(), c.as_ptr(), K_CF_STRING_ENCODING_UTF8)
    }

    unsafe fn cfstring_to_string(cfstr: CFStringRef) -> Option<String> {
        if cfstr.is_null() {
            return None;
        }
        let direct = CFStringGetCStringPtr(cfstr, K_CF_STRING_ENCODING_UTF8);
        if !direct.is_null() {
            let cstr = std::ffi::CStr::from_ptr(direct);
            return Some(cstr.to_string_lossy().into_owned());
        }
        let len = CFStringGetLength(cfstr);
        if len == 0 {
            return Some(String::new());
        }
        let max = CFStringGetMaximumSizeForEncoding(len, K_CF_STRING_ENCODING_UTF8);
        if max <= 0 {
            return None;
        }
        let mut buf = vec![0i8; (max as usize) + 1];
        let ok = CFStringGetCString(
            cfstr,
            buf.as_mut_ptr(),
            buf.len() as CFIndex,
            K_CF_STRING_ENCODING_UTF8,
        );
        if ok == 0 {
            return None;
        }
        let cstr = std::ffi::CStr::from_ptr(buf.as_ptr());
        Some(cstr.to_string_lossy().into_owned())
    }

    pub fn is_trusted(prompt: bool) -> bool {
        unsafe {
            if !prompt {
                return AXIsProcessTrustedWithOptions(ptr::null()) != 0;
            }
            let key: CFStringRef = kAXTrustedCheckOptionPrompt;
            let value: CFBooleanRef = kCFBooleanTrue;
            let keys: [*const c_void; 1] = [key];
            let vals: [*const c_void; 1] = [value];
            let dict = CFDictionaryCreate(
                ptr::null(),
                keys.as_ptr(),
                vals.as_ptr(),
                1,
                &kCFTypeDictionaryKeyCallBacks as *const _,
                &kCFTypeDictionaryValueCallBacks as *const _,
            );
            if dict.is_null() {
                return AXIsProcessTrustedWithOptions(ptr::null()) != 0;
            }
            let trusted = AXIsProcessTrustedWithOptions(dict) != 0;
            CFRelease(dict as CFTypeRef);
            trusted
        }
    }

    pub fn read_focused_field_text_impl() -> String {
        unsafe {
            if !is_trusted(false) {
                return String::new();
            }

            let system = AXUIElementCreateSystemWide();
            if system.is_null() {
                return String::new();
            }

            let focused_attr = cfstr("AXFocusedUIElement");
            if focused_attr.is_null() {
                CFRelease(system as CFTypeRef);
                return String::new();
            }

            let mut focused: CFTypeRef = ptr::null();
            let err = AXUIElementCopyAttributeValue(system, focused_attr, &mut focused);
            CFRelease(focused_attr as CFTypeRef);
            CFRelease(system as CFTypeRef);

            if err != AX_ERROR_SUCCESS || focused.is_null() {
                return String::new();
            }

            let value_attr = cfstr("AXValue");
            if value_attr.is_null() {
                CFRelease(focused);
                return String::new();
            }

            let mut value: CFTypeRef = ptr::null();
            let err =
                AXUIElementCopyAttributeValue(focused as AXUIElementRef, value_attr, &mut value);
            CFRelease(value_attr as CFTypeRef);
            CFRelease(focused);

            if err != AX_ERROR_SUCCESS || value.is_null() {
                return String::new();
            }

            let is_string = CFGetTypeID(value) == CFStringGetTypeID();
            let result = if is_string {
                cfstring_to_string(value as CFStringRef).unwrap_or_default()
            } else {
                String::new()
            };
            CFRelease(value);
            result
        }
    }

    pub fn focused_text_field_available_impl() -> bool {
        unsafe {
            if !is_trusted(false) {
                return false;
            }

            let system = AXUIElementCreateSystemWide();
            if system.is_null() {
                return false;
            }
            let focused = copy_ax_element_attribute(system, "AXFocusedUIElement");
            CFRelease(system as CFTypeRef);
            let Some(focused) = focused else {
                return false;
            };

            let role = ax_string_attribute(focused, "AXRole");
            let has_text_role = matches!(
                role.as_deref(),
                Some("AXTextField")
                    | Some("AXTextArea")
                    | Some("AXSearchField")
                    | Some("AXComboBox")
            );
            let is_web_area = role.as_deref() == Some("AXWebArea");
            let is_editable = ax_bool_attribute(focused, "AXEditable").unwrap_or(false);
            let has_selected_range = copy_ax_element_attribute(focused, "AXSelectedTextRange")
                .map(|value| {
                    CFRelease(value as CFTypeRef);
                    true
                })
                .unwrap_or(false);
            let has_value = ax_string_attribute(focused, "AXValue").is_some();
            CFRelease(focused as CFTypeRef);

            has_text_role || (is_web_area && is_editable && (has_selected_range || has_value))
        }
    }

    #[cfg(not(feature = "tauri-host"))]
    fn ax_application(pid: i32) -> Option<CFType> {
        unsafe {
            let raw = AXUIElementCreateApplication(pid);
            if raw.is_null() {
                return None;
            }
            let app = CFType::wrap_under_create_rule(raw);
            AXUIElementSetMessagingTimeout(app.as_CFTypeRef(), 0.075);
            Some(app)
        }
    }

    #[cfg(not(feature = "tauri-host"))]
    unsafe fn ax_element(element: AXUIElementRef, name: &str) -> Option<CFType> {
        let value = CFType::wrap_under_create_rule(copy_ax_element_attribute(element, name)?);
        (value.type_of() == AXUIElementGetTypeID()).then_some(value)
    }

    #[cfg(not(feature = "tauri-host"))]
    pub(crate) fn zoom_in_meeting(pid: i32) -> Option<bool> {
        if !is_trusted(false) {
            return None;
        }
        let deadline = Instant::now() + Duration::from_millis(120);
        let ready = || Instant::now() < deadline;
        let app = ax_application(pid)?;
        unsafe {
            let windows = ax_array(app.as_CFTypeRef(), "AXWindows")?;
            let mut unknown = false;
            for window in windows.iter().take(8) {
                let window = *window as AXUIElementRef;
                if speaker_text(window, "AXIdentifier", &ready).as_deref()
                    != Some("zm.meeting.window.main")
                {
                    continue;
                }
                let children = ax_array(window, "AXChildren")?;
                if children.iter().take(64).any(|element| {
                    speaker_text(*element as AXUIElementRef, "AXIdentifier", &ready).as_deref()
                        == Some("leave")
                }) {
                    return Some(true);
                }
                let is_preview = children.iter().take(16).any(|element| {
                    ready() && ax_array(*element as AXUIElementRef, "AXChildren").is_some_and(|controls| {
                        controls.iter().take(16).any(|control| {
                            speaker_text(*control as AXUIElementRef, "AXIdentifier", &ready).as_deref()
                                == Some("Video")
                        })
                    })
                });
                unknown |= !is_preview;
            }
            (!unknown && windows.len() <= 8 && ready()).then_some(false)
        }
    }

    #[cfg(not(feature = "tauri-host"))]
    pub(crate) fn focused_speaker_window(pid: i32) -> Option<usize> {
        if !is_trusted(false) {
            return None;
        }
        let app = ax_application(pid)?;
        let window = unsafe { ax_element(app.as_CFTypeRef(), "AXFocusedWindow")? };
        Some(unsafe { CFHash(window.as_CFTypeRef()) })
    }

    #[cfg(not(feature = "tauri-host"))]
    pub(crate) fn focused_document_for_pid(
        pid: i32,
        bundle: &str,
    ) -> Option<(String, Option<(usize, usize)>)> {
        if !is_trusted(false) {
            return None;
        }
        let app = ax_application(pid)?;
        unsafe {
            let window = ax_element(app.as_CFTypeRef(), "AXFocusedWindow");
            let document = window
                .clone()
                .or_else(|| ax_element(app.as_CFTypeRef(), "AXFocusedUIElement"))?;
            let url = ax_url_attribute(document.as_CFTypeRef(), "AXURL")
                .or_else(|| ax_url_attribute(document.as_CFTypeRef(), "AXDocument"))?;
            let mut remaining = MAX_AX_TOTAL_BYTES;
            let url = safe_ax_url(url, &mut remaining)?;
            let binding = window.and_then(|window| {
                let room = super::speaker_attribution::meet_room(bundle, &url)?;
                let deadline = Instant::now() + Duration::from_millis(200);
                let ready = || Instant::now() < deadline && is_trusted(false);
                let raw = window.as_CFTypeRef();
                let area = meeting_area(raw, &room, &ready, &mut 1_500)?;
                ready().then(|| (CFHash(raw), CFHash(area.as_CFTypeRef())))
            });
            Some((url, binding))
        }
    }

    #[cfg(not(feature = "tauri-host"))]
    pub(super) fn speaker_window(
        target: &super::speaker_attribution::SpeakerTarget,
        deadline: Instant,
        allowed: &impl Fn() -> bool,
    ) -> Option<super::speaker_attribution::SpeakerNode> {
        use super::speaker_attribution::{only_match, SpeakerPlatform};

        let ready = || Instant::now() < deadline && allowed();
        if !ready() || !bundle_id_for_pid(target.pid)?.eq_ignore_ascii_case(&target.bundle) {
            return None;
        }
        let app = ax_application(target.pid)?;
        let raw = app.as_CFTypeRef();
        unsafe {
            if !ready() {
                return None;
            }
            let windows = ax_array(raw, "AXWindows")?;
            if windows.len() > 128 {
                return None;
            }
            let window = only_match((0..windows.len()).filter_map(|index| {
                let window = *windows.get(index)?;
                (!window.is_null()
                    && CFGetTypeID(window) == AXUIElementGetTypeID()
                    && CFHash(window) == target.window)
                    .then_some(window)
            }))?;
            if !ready() || ax_bool_attribute(window, "AXMinimized") == Some(true) {
                return None;
            }
            if matches!(
                target.platform,
                SpeakerPlatform::Meet { .. } | SpeakerPlatform::Teams
            ) && ready()
                && ax_bool_attribute(raw, "AXEnhancedUserInterface") != Some(true)
                && ready()
            {
                let attribute = CFString::from_static_string("AXEnhancedUserInterface");
                AXUIElementSetAttributeValue(
                    raw,
                    attribute.as_concrete_TypeRef().cast(),
                    kCFBooleanTrue,
                );
            }
            let mut budget = 1_500;
            if let SpeakerPlatform::Meet { room, document } = &target.platform {
                let area = meeting_area(window, room, &ready, &mut budget)?;
                let raw = area.as_CFTypeRef();
                if CFHash(raw) != *document {
                    return None;
                }
                let tree = speaker_tree(raw, true, &ready, 0, &mut budget)?;
                return (meeting_url_matches(raw, room, &ready) && ready()).then_some(tree);
            }
            let tree = speaker_tree(window, false, &ready, 0, &mut budget)?;
            ready().then_some(tree)
        }
    }

    #[cfg(not(feature = "tauri-host"))]
    unsafe fn ax_array(element: AXUIElementRef, name: &str) -> Option<CFArray> {
        let value = CFType::wrap_under_create_rule(copy_ax_element_attribute(element, name)?);
        value.downcast::<CFArray>()
    }

    #[cfg(not(feature = "tauri-host"))]
    unsafe fn speaker_string(raw: CFTypeRef) -> Option<String> {
        use core_foundation::base::CFRange;
        use core_foundation::string::CFStringGetBytes;

        if raw.is_null() || CFGetTypeID(raw) != CFStringGetTypeID() {
            return None;
        }
        let length = CFStringGetLength(raw);
        let mut bytes = [0; 2048];
        let mut used = 0;
        let converted = CFStringGetBytes(
            raw.cast(),
            CFRange {
                location: 0,
                length,
            },
            K_CF_STRING_ENCODING_UTF8,
            0,
            0,
            bytes.as_mut_ptr(),
            bytes.len() as CFIndex,
            &mut used,
        );
        if converted != length {
            return None;
        }
        let text = std::str::from_utf8(bytes.get(..usize::try_from(used).ok()?)?).ok()?;
        (!text.chars().any(char::is_control)).then(|| text.to_owned())
    }

    #[cfg(all(test, not(feature = "tauri-host")))]
    pub(super) fn read_speaker_string(value: &CFString) -> Option<String> {
        unsafe { speaker_string(value.as_CFTypeRef()) }
    }

    #[cfg(not(feature = "tauri-host"))]
    unsafe fn speaker_attribute(
        element: AXUIElementRef,
        name: &str,
        ready: &impl Fn() -> bool,
    ) -> Option<CFType> {
        if !ready() {
            return None;
        }
        Some(CFType::wrap_under_create_rule(copy_ax_element_attribute(
            element, name,
        )?))
    }

    #[cfg(not(feature = "tauri-host"))]
    unsafe fn speaker_text(
        element: AXUIElementRef,
        name: &str,
        ready: &impl Fn() -> bool,
    ) -> Option<String> {
        let value = speaker_attribute(element, name, ready)?;
        speaker_string(value.as_CFTypeRef())
    }

    #[cfg(not(feature = "tauri-host"))]
    unsafe fn speaker_url(
        element: AXUIElementRef,
        name: &str,
        ready: &impl Fn() -> bool,
    ) -> Option<url::Url> {
        let value = speaker_attribute(element, name, ready)?;
        let raw = value.as_CFTypeRef();
        let text = if value.type_of() == CFURLGetTypeID() {
            CFURLGetString(raw)
        } else {
            raw
        };
        url::Url::parse(&speaker_string(text)?).ok()
    }

    #[cfg(not(feature = "tauri-host"))]
    unsafe fn for_speaker_children(
        element: AXUIElementRef,
        ready: &impl Fn() -> bool,
        mut visit: impl FnMut(AXUIElementRef) -> Option<()>,
    ) -> Option<()> {
        if let Some(items) = speaker_attribute(element, "AXChildren", ready)
            .and_then(|value| value.downcast::<CFArray>())
        {
            for index in 0..items.len() {
                let child = *items.get(index)?;
                if child.is_null() || CFGetTypeID(child) != AXUIElementGetTypeID() {
                    return None;
                }
                visit(child)?;
            }
        }
        ready().then_some(())
    }

    #[cfg(not(feature = "tauri-host"))]
    fn visit_speaker_node(depth: usize, budget: &mut usize) -> Option<()> {
        if *budget == 0 || depth > 35 {
            return None;
        }
        *budget -= 1;
        Some(())
    }

    #[cfg(not(feature = "tauri-host"))]
    unsafe fn meeting_url_matches(
        element: AXUIElementRef,
        room: &url::Url,
        ready: &impl Fn() -> bool,
    ) -> bool {
        speaker_url(element, "AXURL", ready)
            .or_else(|| speaker_url(element, "AXDocument", ready))
            .is_some_and(|url| {
                url.origin() == room.origin()
                    && url.path().trim_end_matches('/') == room.path().trim_end_matches('/')
            })
    }

    #[cfg(not(feature = "tauri-host"))]
    unsafe fn meeting_area(
        window: AXUIElementRef,
        room: &url::Url,
        ready: &impl Fn() -> bool,
        budget: &mut usize,
    ) -> Option<CFType> {
        let mut area = None;
        locate_meeting_area(window, room, ready, 0, budget, &mut area)?;
        area
    }

    #[cfg(not(feature = "tauri-host"))]
    unsafe fn locate_meeting_area(
        element: AXUIElementRef,
        meeting: &url::Url,
        ready: &impl Fn() -> bool,
        depth: usize,
        budget: &mut usize,
        area: &mut Option<CFType>,
    ) -> Option<()> {
        visit_speaker_node(depth, budget)?;
        let role = speaker_text(element, "AXRole", ready)?;
        if role == "AXWebArea" {
            if meeting_url_matches(element, meeting, ready) {
                if area.is_some() {
                    return None;
                }
                *area = Some(CFType::wrap_under_get_rule(element));
            }
            return ready().then_some(());
        }
        if role_is_secure(&role) {
            return Some(());
        }
        for_speaker_children(element, ready, |child| {
            locate_meeting_area(child, meeting, ready, depth + 1, budget, area)
        })
    }

    #[cfg(not(feature = "tauri-host"))]
    unsafe fn speaker_tree(
        element: AXUIElementRef,
        browser: bool,
        ready: &impl Fn() -> bool,
        depth: usize,
        budget: &mut usize,
    ) -> Option<super::speaker_attribution::SpeakerNode> {
        use super::speaker_attribution::SpeakerNode;

        visit_speaker_node(depth, budget)?;
        let role = speaker_text(element, "AXRole", ready)?;
        if role_is_secure(&role) || (browser && depth > 0 && role == "AXWebArea") {
            return Some(SpeakerNode::default());
        }
        let classes = speaker_attribute(element, "AXDOMClassList", ready)
            .and_then(|value| value.downcast::<CFArray>())
            .map(|list| {
                (0..list.len().min(64))
                    .filter_map(|index| speaker_string(*list.get(index)?))
                    .collect()
            })
            .unwrap_or_default();
        let label = match role.as_str() {
            "AXStaticText" => speaker_text(element, "AXValue", ready),
            "AXMenuItem" | "AXImage" => speaker_text(element, "AXDescription", ready),
            "AXButton" => speaker_text(element, "AXTitle", ready)
                .or_else(|| speaker_text(element, "AXDescription", ready)),
            _ => None,
        };
        let mut children = Vec::new();
        for_speaker_children(element, ready, |child| {
            children.push(speaker_tree(child, browser, ready, depth + 1, budget)?);
            Some(())
        })?;
        Some(SpeakerNode {
            role,
            classes,
            label,
            children,
        })
    }

    pub fn semantic_fingerprint_for_pid_impl(pid: i32) -> Option<AccessibilityFingerprint> {
        unsafe {
            if !is_trusted(false) {
                return None;
            }
            let application = AXUIElementCreateApplication(pid);
            if application.is_null() {
                return None;
            }
            let window = copy_ax_element_attribute(application, "AXFocusedWindow");
            let focused = copy_ax_element_attribute(application, "AXFocusedUIElement");
            CFRelease(application as CFTypeRef);

            let document_element = window.or(focused)?;
            let mut remaining = MAX_AX_TOTAL_BYTES;
            let document = semantic_node(document_element, false, &mut remaining);
            let focused_node =
                focused.and_then(|element| semantic_node(element, true, &mut remaining));
            let mut labels = Vec::new();
            collect_visible_labels(document_element, 0, &mut labels, &mut remaining);

            if let Some(window) = window {
                CFRelease(window);
            }
            if let Some(focused) = focused {
                CFRelease(focused);
            }

            if document.is_none() && focused_node.is_none() && labels.is_empty() {
                None
            } else {
                Some(AccessibilityFingerprint {
                    document,
                    focused: focused_node,
                    visible_labels: labels,
                })
            }
        }
    }

    unsafe fn copy_ax_element_attribute(
        element: AXUIElementRef,
        attribute: &str,
    ) -> Option<AXUIElementRef> {
        let attribute = cfstr(attribute);
        if attribute.is_null() {
            return None;
        }
        let mut value = ptr::null();
        let error = AXUIElementCopyAttributeValue(element, attribute, &mut value);
        CFRelease(attribute as CFTypeRef);
        (error == AX_ERROR_SUCCESS && !value.is_null()).then_some(value as AXUIElementRef)
    }

    unsafe fn ax_string_attribute(element: AXUIElementRef, attribute: &str) -> Option<String> {
        let attribute = cfstr(attribute);
        if attribute.is_null() {
            return None;
        }
        let mut raw_value = ptr::null();
        let error = AXUIElementCopyAttributeValue(element, attribute, &mut raw_value);
        CFRelease(attribute as CFTypeRef);
        if error != AX_ERROR_SUCCESS || raw_value.is_null() {
            return None;
        }
        let value = if CFGetTypeID(raw_value) == CFStringGetTypeID() {
            cfstring_to_string(raw_value as CFStringRef)
        } else {
            None
        };
        CFRelease(raw_value);
        value
    }

    unsafe fn ax_bool_attribute(element: AXUIElementRef, attribute: &str) -> Option<bool> {
        let attribute = cfstr(attribute);
        if attribute.is_null() {
            return None;
        }
        let mut raw_value = ptr::null();
        let error = AXUIElementCopyAttributeValue(element, attribute, &mut raw_value);
        CFRelease(attribute as CFTypeRef);
        if error != AX_ERROR_SUCCESS || raw_value.is_null() {
            return None;
        }
        let value =
            (CFGetTypeID(raw_value) == CFBooleanGetTypeID()).then_some(raw_value == kCFBooleanTrue);
        CFRelease(raw_value);
        value
    }

    unsafe fn ax_url_attribute(element: AXUIElementRef, attribute: &str) -> Option<String> {
        let attribute = cfstr(attribute);
        if attribute.is_null() {
            return None;
        }
        let mut value = ptr::null();
        let error = AXUIElementCopyAttributeValue(element, attribute, &mut value);
        CFRelease(attribute as CFTypeRef);
        if error != AX_ERROR_SUCCESS || value.is_null() {
            return None;
        }
        let string = if CFGetTypeID(value) == CFStringGetTypeID() {
            value as CFStringRef
        } else if CFGetTypeID(value) == CFURLGetTypeID() {
            CFURLGetString(value)
        } else {
            ptr::null()
        };
        let result = cfstring_to_string(string)
            .and_then(|url| url.split(['?', '#']).next().map(str::to_string));
        CFRelease(value);
        result
    }

    unsafe fn semantic_node(
        element: AXUIElementRef,
        focused: bool,
        remaining: &mut usize,
    ) -> Option<AccessibilitySemanticNode> {
        let role = ax_string_attribute(element, "AXRole")?;
        if role_is_secure(&role) {
            return None;
        }
        let role = safe_ax_text(Some(role), remaining)?;
        let title = safe_ax_text(ax_string_attribute(element, "AXTitle"), remaining);
        let description = safe_ax_text(ax_string_attribute(element, "AXDescription"), remaining);
        let document = safe_ax_text(ax_string_attribute(element, "AXDocument"), remaining);
        // Chrome reports a window's page address only as AXDocument.
        let url = ax_url_attribute(element, "AXURL")
            .or_else(|| ax_url_attribute(element, "AXDocument"))
            .and_then(|url| safe_ax_url(url, remaining));
        let selected_text = focused
            .then(|| ax_string_attribute(element, "AXSelectedText"))
            .flatten()
            .and_then(|text| safe_ax_text(Some(text), remaining));
        Some(AccessibilitySemanticNode {
            role,
            title,
            description,
            document,
            url,
            selected_text,
        })
    }

    unsafe fn collect_visible_labels(
        element: AXUIElementRef,
        depth: usize,
        labels: &mut Vec<String>,
        remaining: &mut usize,
    ) {
        if depth >= MAX_AX_DEPTH || labels.len() >= MAX_AX_LABELS || *remaining == 0 {
            return;
        }
        let attribute = cfstr("AXChildren");
        if attribute.is_null() {
            return;
        }
        let mut children = ptr::null();
        let error = AXUIElementCopyAttributeValue(element, attribute, &mut children);
        CFRelease(attribute as CFTypeRef);
        if error != AX_ERROR_SUCCESS || children.is_null() {
            return;
        }
        let count = (CFArrayGetCount(children) as usize).min(MAX_AX_NODES);
        for index in 0..count {
            if labels.len() >= MAX_AX_LABELS || *remaining == 0 {
                break;
            }
            let child = CFArrayGetValueAtIndex(children, index as CFIndex) as AXUIElementRef;
            if child.is_null() {
                continue;
            }
            let role = ax_string_attribute(child, "AXRole");
            if role.as_deref().is_some_and(role_is_secure) {
                continue;
            }
            let label = ax_string_attribute(child, "AXTitle")
                .or_else(|| ax_string_attribute(child, "AXDescription"))
                .and_then(|text| safe_ax_text(Some(text), remaining));
            if let Some(label) = label {
                labels.push(label);
            }
        }
        CFRelease(children);
    }

    pub fn active_window_context_impl() -> ActiveWindowContext {
        active_window_context_with_pid_impl().0
    }

    pub(crate) fn active_window_context_with_pid_impl() -> (ActiveWindowContext, Option<i32>) {
        let window = active_window_from_core_graphics();
        let frontmost = frontmost_application();
        let owner = window
            .as_ref()
            .and_then(|window| window.owner_pid)
            .and_then(application_for_pid);
        let owner_pid = window.as_ref().and_then(|window| window.owner_pid);

        (
            ActiveWindowContext {
                app_name: window
                    .as_ref()
                    .and_then(|w| w.app_name.clone())
                    .or_else(|| owner.as_ref().and_then(|app| app.app_name.clone()))
                    .or_else(|| frontmost.as_ref().and_then(|app| app.app_name.clone())),
                window_title: window.and_then(|w| w.window_title),
                bundle_id: owner
                    .and_then(|app| app.bundle_id)
                    .or_else(|| frontmost.and_then(|app| app.bundle_id)),
                source: "core-graphics".to_string(),
            },
            owner_pid,
        )
    }

    #[derive(Debug, Clone)]
    struct WindowInfo {
        app_name: Option<String>,
        window_title: Option<String>,
        owner_pid: Option<i32>,
    }

    #[derive(Debug, Clone)]
    struct AppInfo {
        app_name: Option<String>,
        bundle_id: Option<String>,
    }

    fn active_window_from_core_graphics() -> Option<WindowInfo> {
        unsafe {
            let raw = CGWindowListCopyWindowInfo(
                kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
                kCGNullWindowID,
            );
            if raw.is_null() {
                return None;
            }

            let windows: CFArray<CFDictionary<CFString, CFType>> =
                TCFType::wrap_under_create_rule(raw);
            for index in 0..windows.len() {
                let Some(window) = windows.get(index) else {
                    continue;
                };
                let layer = dict_number_i64(&window, "kCGWindowLayer").unwrap_or(0);
                if layer != 0 {
                    continue;
                }
                let owner = dict_string(&window, "kCGWindowOwnerName");
                if owner
                    .as_deref()
                    .map(is_ignored_window_owner)
                    .unwrap_or(true)
                {
                    continue;
                }
                let title = dict_string(&window, "kCGWindowName");
                return Some(WindowInfo {
                    app_name: owner,
                    window_title: title,
                    owner_pid: dict_number_i64(&window, "kCGWindowOwnerPID")
                        .and_then(|pid| i32::try_from(pid).ok()),
                });
            }
        }
        None
    }

    fn frontmost_application() -> Option<AppInfo> {
        use objc2::msg_send;
        use objc2::rc::autoreleasepool;
        use objc2::runtime::{AnyClass, AnyObject};

        autoreleasepool(|_| unsafe {
            let class_name = std::ffi::CString::new("NSWorkspace").ok()?;
            let cls: &AnyClass = AnyClass::get(&class_name)?;
            let workspace: *mut AnyObject = msg_send![cls, sharedWorkspace];
            if workspace.is_null() {
                return None;
            }
            let app: *mut AnyObject = msg_send![workspace, frontmostApplication];
            if app.is_null() {
                return None;
            }
            let app_name: *mut AnyObject = msg_send![app, localizedName];
            let bundle_id: *mut AnyObject = msg_send![app, bundleIdentifier];
            Some(AppInfo {
                app_name: ns_string_to_owned(app_name),
                bundle_id: ns_string_to_owned(bundle_id),
            })
        })
    }

    #[cfg(not(feature = "tauri-host"))]
    pub(crate) fn bundle_id_for_pid(pid: i32) -> Option<String> {
        application_for_pid(pid)?.bundle_id
    }

    fn application_for_pid(pid: i32) -> Option<AppInfo> {
        use objc2::msg_send;
        use objc2::rc::autoreleasepool;
        use objc2::runtime::{AnyClass, AnyObject};

        autoreleasepool(|_| unsafe {
            let class_name = std::ffi::CString::new("NSRunningApplication").ok()?;
            let cls: &AnyClass = AnyClass::get(&class_name)?;
            let app: *mut AnyObject = msg_send![cls, runningApplicationWithProcessIdentifier: pid];
            if app.is_null() {
                return None;
            }
            let app_name: *mut AnyObject = msg_send![app, localizedName];
            let bundle_id: *mut AnyObject = msg_send![app, bundleIdentifier];
            Some(AppInfo {
                app_name: ns_string_to_owned(app_name),
                bundle_id: ns_string_to_owned(bundle_id),
            })
        })
    }

    fn dict_string(dict: &CFDictionary<CFString, CFType>, key: &'static str) -> Option<String> {
        let key = CFString::from_static_string(key);
        let value = dict.find(&key)?;
        let string = value.downcast::<CFString>()?.to_string();
        let trimmed = string.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    }

    fn dict_number_i64(dict: &CFDictionary<CFString, CFType>, key: &'static str) -> Option<i64> {
        let key = CFString::from_static_string(key);
        dict.find(&key)?.downcast::<CFNumber>()?.to_i64()
    }

    fn is_ignored_window_owner(owner: &str) -> bool {
        IGNORED_WINDOW_OWNERS
            .iter()
            .any(|ignored| owner.eq_ignore_ascii_case(ignored))
    }

    unsafe fn ns_string_to_owned(ptr: *mut objc2::runtime::AnyObject) -> Option<String> {
        if ptr.is_null() {
            return None;
        }
        let utf8_ptr: *const i8 = objc2::msg_send![ptr, UTF8String];
        if utf8_ptr.is_null() {
            return None;
        }
        let cstr = std::ffi::CStr::from_ptr(utf8_ptr);
        let value = cstr.to_string_lossy().trim().to_string();
        if value.is_empty() {
            None
        } else {
            Some(value)
        }
    }
}
