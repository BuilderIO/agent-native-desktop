const BROWSER_CALL_APP_BUNDLE_IDS: &[&str] = &[
    "com.google.chrome",
    "com.google.chrome.beta",
    "company.thebrowser.browser",
    "company.thebrowser.dia",
    "com.apple.safari",
    "org.mozilla.firefox",
    "com.microsoft.edgemac",
    "com.brave.browser",
    "net.imput.helium",
    "com.vivaldi.vivaldi",
    "app.zen-browser.zen",
    "com.operasoftware.opera",
    "ai.perplexity.comet",
    "com.openai.atlas",
];

#[cfg(not(feature = "tauri-host"))]
const MEET_PWA_BUNDLE_IDS: &[&str] = &[
    "com.google.chrome.app.kjgfgldnnfoeklkmfkjfagphfepbbdan",
    "com.google.chrome.beta.app.kjgfgldnnfoeklkmfkjfagphfepbbdan",
    "company.thebrowser.dia.app.kjgfgldnnfoeklkmfkjfagphfepbbdan",
];

#[cfg(any(target_os = "macos", test))]
pub(crate) fn supported_browser_bundle_id(bundle_id: &str) -> Option<&'static str> {
    BROWSER_CALL_APP_BUNDLE_IDS
        .iter()
        .copied()
        .find(|candidate| candidate.eq_ignore_ascii_case(bundle_id))
}

#[cfg(not(feature = "tauri-host"))]
fn browser_call_owner(bundle_id: &str) -> Option<&'static str> {
    supported_browser_bundle_id(bundle_id).or_else(|| {
        MEET_PWA_BUNDLE_IDS
            .iter()
            .copied()
            .find(|candidate| candidate.eq_ignore_ascii_case(bundle_id))
    })
}

#[cfg(not(feature = "tauri-host"))]
pub(crate) fn is_meet_pwa(bundle_id: &str) -> bool {
    MEET_PWA_BUNDLE_IDS
        .iter()
        .any(|candidate| candidate.eq_ignore_ascii_case(bundle_id))
}

pub(crate) fn bundle_id_matches(bundle_id: &str, candidate: &str) -> bool {
    let bundle_id = bundle_id.to_lowercase();
    let candidate = candidate.to_lowercase();
    let (bundle_id, candidate) = (bundle_id.as_str(), candidate.as_str());
    if bundle_id == candidate {
        return true;
    }
    if candidate == "us.zoom.xos" {
        return bundle_id.starts_with("us.zoom.");
    }
    !BROWSER_CALL_APP_BUNDLE_IDS.contains(&candidate)
        && bundle_id
            .strip_prefix(candidate)
            .map(|suffix| suffix.starts_with('.'))
            .unwrap_or(false)
}

fn native_call_bundle_matches(bundle: &str, owner: &str) -> bool {
    #[cfg(not(feature = "tauri-host"))]
    if owner == "us.zoom.xos" {
        return matches!(
            bundle.to_ascii_lowercase().as_str(),
            "us.zoom.xos" | "us.zoom.zoomhybridconf" | "us.zoom.zoomphone"
        );
    }
    bundle_id_matches(bundle, owner)
}

fn browser_helper_matches(bundle_id: &str, browser: &str) -> bool {
    #[cfg(not(feature = "tauri-host"))]
    if is_meet_pwa(browser) {
        return helper_bundle_matches(bundle_id, browser)
            || browser
                .split_once(".app.")
                .is_some_and(|(host, _)| browser_helper_matches(bundle_id, host));
    }
    if browser == "com.apple.safari" && bundle_id == "com.apple.webkit.gpu" {
        return true;
    }
    BROWSER_CALL_APP_BUNDLE_IDS.contains(&browser)
        && helper_bundle_matches(
            bundle_id,
            if browser == "com.openai.atlas" {
                "com.openai.atlas.web"
            } else {
                browser
            },
        )
}

fn helper_bundle_matches(bundle_id: &str, owner: &str) -> bool {
    bundle_id
        .strip_prefix(owner)
        .is_some_and(|suffix| suffix == ".helper" || suffix.starts_with(".helper."))
}

#[cfg(target_os = "macos")]
fn parent_pid(pid: i32) -> Option<i32> {
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
    let read = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDTBSDINFO,
            0,
            (&mut info as *mut libc::proc_bsdinfo).cast(),
            size,
        )
    };
    (read == size).then_some(info.pbi_ppid as i32)
}

#[cfg(target_os = "macos")]
struct AudioProcess {
    #[cfg(not(feature = "tauri-host"))]
    object: objc2_core_audio::AudioObjectID,
    pid: Option<i32>,
    parent: Option<i32>,
    bundle: Option<String>,
    input: Option<bool>,
}

#[cfg(target_os = "macos")]
pub(crate) struct MicrophoneSnapshot(Option<Vec<AudioProcess>>);

#[cfg(target_os = "macos")]
impl MicrophoneSnapshot {
    pub(crate) fn read() -> Self {
        use objc2_core_audio::kAudioProcessPropertyPID;

        Self(audio_processes().map(|processes| {
            processes
                .into_iter()
                .map(|process| {
                    let pid = process_property::<i32>(process, kAudioProcessPropertyPID);
                    let bundle = process_bundle_id(process);
                    let parent = bundle
                        .as_deref()
                        .filter(|id| is_browser_helper(id))
                        .and_then(|_| pid.and_then(parent_pid));
                    AudioProcess {
                        #[cfg(not(feature = "tauri-host"))]
                        object: process,
                        pid,
                        parent,
                        bundle,
                        input: process_input(process),
                    }
                })
                .collect()
        }))
    }

    pub(crate) fn microphone_for(&self, bundle_ids: &[&str]) -> Option<bool> {
        let mut status = Some(false);
        for process in self.0.as_ref()? {
            if process.bundle.as_deref().is_some_and(|bundle| {
                bundle_ids
                    .iter()
                    .any(|id| native_call_bundle_matches(bundle, id))
            }) {
                match process.input {
                    Some(true) => return Some(true),
                    Some(false) => {}
                    None => status = None,
                }
            }
        }
        status
    }

    #[cfg(not(feature = "tauri-host"))]
    pub(crate) fn browser_mic_owners(
        &self,
        bundle_for_pid: fn(i32) -> Option<String>,
    ) -> impl Iterator<Item = (i32, &'static str)> + '_ {
        self.0.iter().flatten().filter_map(move |process| {
            if process.input != Some(true) {
                return None;
            }
            let bundle = process.bundle.as_deref()?;
            if let Some(browser) = browser_call_owner(bundle) {
                return Some((process.pid?, browser));
            }
            let parent = process.parent?;
            let browser = browser_call_owner(&bundle_for_pid(parent)?)?;
            browser_helper_matches(bundle, browser).then_some((parent, browser))
        })
    }

    #[cfg(not(feature = "tauri-host"))]
    pub(crate) fn active_input_devices(&self, bundle: &str, pid: Option<i32>) -> Vec<u32> {
        use objc2_core_audio::{kAudioObjectPropertyScopeInput, kAudioProcessPropertyDevices};

        self.0
            .iter()
            .flatten()
            .filter(|process| {
                process.input == Some(true)
                    && process.bundle.as_deref().is_some_and(|id| match pid {
                        Some(pid) if process.pid == Some(pid) => bundle_id_matches(id, bundle),
                        Some(pid) => {
                            process.parent == Some(pid) && browser_helper_matches(id, bundle)
                        }
                        None => native_call_bundle_matches(id, bundle),
                    })
            })
            .filter_map(|process| {
                property_ids(
                    process.object,
                    kAudioProcessPropertyDevices,
                    kAudioObjectPropertyScopeInput,
                )
            })
            .flatten()
            .collect()
    }

    pub(crate) fn microphone_for_process(&self, pid: i32, bundle_id: &str) -> Option<bool> {
        let mut unreadable_pid = false;
        let mut unreadable_target_bundle = false;
        let mut unreadable_input = false;
        let mut matched_bundle = false;

        for process in self.0.as_ref()? {
            let Some(process_pid) = process.pid else {
                unreadable_pid = true;
                continue;
            };
            let is_child = process_pid != pid;
            if is_child && process.parent != Some(pid) {
                continue;
            }
            let Some(bundle) = process.bundle.as_deref() else {
                if !is_child {
                    unreadable_target_bundle = true;
                }
                continue;
            };
            let matches = if is_child {
                browser_helper_matches(bundle, bundle_id)
            } else {
                bundle_id_matches(bundle, bundle_id)
            };
            if !matches {
                continue;
            }
            matched_bundle = true;
            match process.input {
                Some(true) => return Some(true),
                Some(false) => {}
                None => unreadable_input = true,
            }
        }

        if unreadable_target_bundle || (unreadable_pid && !matched_bundle) || unreadable_input {
            return None;
        }
        Some(false)
    }
}

#[cfg(target_os = "macos")]
fn is_browser_helper(bundle_id: &str) -> bool {
    #[cfg(not(feature = "tauri-host"))]
    if MEET_PWA_BUNDLE_IDS
        .iter()
        .any(|pwa| helper_bundle_matches(bundle_id, pwa))
    {
        return true;
    }
    BROWSER_CALL_APP_BUNDLE_IDS
        .iter()
        .any(|browser| browser_helper_matches(bundle_id, browser))
}

#[cfg(target_os = "macos")]
fn process_bundle_id(process: objc2_core_audio::AudioObjectID) -> Option<String> {
    use core_foundation::base::TCFType;
    use core_foundation::string::{CFString, CFStringRef};
    use objc2_core_audio::kAudioProcessPropertyBundleID;

    let bundle = process_property::<CFStringRef>(process, kAudioProcessPropertyBundleID)?;
    if bundle.is_null() {
        return None;
    }
    Some(
        unsafe { CFString::wrap_under_create_rule(bundle) }
            .to_string()
            .to_ascii_lowercase(),
    )
}

#[cfg(target_os = "macos")]
fn process_input(process: objc2_core_audio::AudioObjectID) -> Option<bool> {
    use objc2_core_audio::kAudioProcessPropertyIsRunningInput;

    process_property::<u32>(process, kAudioProcessPropertyIsRunningInput)
        .map(|running| running != 0)
}

#[cfg(target_os = "macos")]
pub(crate) fn process_property<T: Default>(
    process: objc2_core_audio::AudioObjectID,
    selector: objc2_core_audio::AudioObjectPropertySelector,
) -> Option<T> {
    use objc2_core_audio::{
        kAudioHardwareNoError, kAudioObjectPropertyElementMain, kAudioObjectPropertyScopeGlobal,
        AudioObjectGetPropertyData, AudioObjectPropertyAddress,
    };
    use std::{mem::size_of, ptr::NonNull};

    let mut address = AudioObjectPropertyAddress {
        mSelector: selector,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain,
    };
    let mut value = T::default();
    let mut size = size_of::<T>() as u32;
    let status = unsafe {
        AudioObjectGetPropertyData(
            process,
            NonNull::from(&mut address),
            0,
            std::ptr::null(),
            NonNull::from(&mut size),
            NonNull::from(&mut value).cast(),
        )
    };
    (status == kAudioHardwareNoError && size as usize == size_of::<T>()).then_some(value)
}

#[cfg(target_os = "macos")]
fn audio_processes() -> Option<Vec<objc2_core_audio::AudioObjectID>> {
    use objc2_core_audio::{
        kAudioHardwarePropertyProcessObjectList, kAudioObjectPropertyScopeGlobal,
        kAudioObjectSystemObject,
    };
    property_ids(
        kAudioObjectSystemObject as u32,
        kAudioHardwarePropertyProcessObjectList,
        kAudioObjectPropertyScopeGlobal,
    )
}

#[cfg(target_os = "macos")]
pub(crate) fn property_ids(
    object: objc2_core_audio::AudioObjectID,
    selector: objc2_core_audio::AudioObjectPropertySelector,
    scope: objc2_core_audio::AudioObjectPropertyScope,
) -> Option<Vec<objc2_core_audio::AudioObjectID>> {
    use objc2_core_audio::{
        kAudioHardwareNoError, kAudioObjectPropertyElementMain, AudioObjectGetPropertyData,
        AudioObjectGetPropertyDataSize, AudioObjectID, AudioObjectPropertyAddress,
    };
    use std::{mem::size_of, ptr::NonNull};

    let mut address = AudioObjectPropertyAddress {
        mSelector: selector,
        mScope: scope,
        mElement: kAudioObjectPropertyElementMain,
    };
    let mut size = 0;
    let status = unsafe {
        AudioObjectGetPropertyDataSize(
            object,
            NonNull::from(&mut address),
            0,
            std::ptr::null(),
            NonNull::from(&mut size),
        )
    };
    let id_size = size_of::<AudioObjectID>();
    if status != kAudioHardwareNoError || size as usize % id_size != 0 {
        return None;
    }
    if size == 0 {
        return Some(Vec::new());
    }

    let mut processes = vec![0 as AudioObjectID; size as usize / id_size];
    let status = unsafe {
        AudioObjectGetPropertyData(
            object,
            NonNull::from(&mut address),
            0,
            std::ptr::null(),
            NonNull::from(&mut size),
            NonNull::new(processes.as_mut_ptr())?.cast(),
        )
    };
    if status != kAudioHardwareNoError || size as usize % id_size != 0 {
        return None;
    }
    processes.truncate(size as usize / id_size);
    Some(processes)
}

#[cfg(test)]
mod tests {
    use super::{
        browser_helper_matches, bundle_id_matches, supported_browser_bundle_id,
        BROWSER_CALL_APP_BUNDLE_IDS,
    };

    #[cfg(not(feature = "tauri-host"))]
    #[test]
    fn zoom_call_matching_excludes_other_audio_clients() {
        use super::native_call_bundle_matches;
        assert!(native_call_bundle_matches("us.zoom.xos", "us.zoom.xos"));
        assert!(native_call_bundle_matches(
            "us.zoom.ZoomHybridConf",
            "us.zoom.xos"
        ));
        assert!(!native_call_bundle_matches(
            "us.zoom.ZoomClips",
            "us.zoom.xos"
        ));
        assert!(!native_call_bundle_matches(
            "com.apple.CoreSpeech",
            "us.zoom.xos"
        ));
    }

    #[test]
    fn matches_native_helpers_but_only_exact_browser_processes() {
        assert!(bundle_id_matches("us.zoom.xos.helper.audio", "us.zoom.xos"));
        assert!(bundle_id_matches("us.zoom.xos", "us.zoom.xos"));
        assert!(bundle_id_matches("com.google.chrome", "com.google.chrome"));
        assert!(bundle_id_matches("com.google.chrome", "com.google.Chrome"));
        assert!(bundle_id_matches("us.zoom.cpthost", "us.zoom.XOS"));
        assert!(!bundle_id_matches(
            "com.google.chrome.helper.renderer",
            "com.google.chrome"
        ));
        assert!(!bundle_id_matches(
            "com.google.chromium",
            "com.google.chrome"
        ));
        assert!(!bundle_id_matches(
            "com.microsoft.teams2",
            "com.microsoft.teams"
        ));
    }

    #[test]
    fn zoom_in_call_helpers_match_by_bundle_prefix() {
        assert!(bundle_id_matches("us.zoom.cpthost", "us.zoom.xos"));
        assert!(bundle_id_matches("us.zoom.caphost", "us.zoom.xos"));
        assert!(bundle_id_matches("us.zoom.aomhost", "us.zoom.xos"));
        assert!(bundle_id_matches("us.zoom.airhost", "us.zoom.xos"));
        assert!(bundle_id_matches("us.zoom.zccimeetinghost", "us.zoom.xos"));
        assert!(bundle_id_matches("us.zoom.zoomclips", "us.zoom.xos"));
        assert!(!bundle_id_matches(
            "com.microsoft.teams2",
            "com.microsoft.teams"
        ));
    }

    #[test]
    fn supported_browser_bundle_ids_are_exact_and_case_insensitive() {
        for bundle_id in BROWSER_CALL_APP_BUNDLE_IDS {
            assert_eq!(
                supported_browser_bundle_id(bundle_id),
                Some(*bundle_id),
                "{bundle_id} is a supported browser"
            );
            assert!(bundle_id_matches(bundle_id, bundle_id));
            assert!(!bundle_id_matches(
                &format!("{bundle_id}.helper"),
                bundle_id
            ));
        }
        assert_eq!(
            supported_browser_bundle_id("COM.GOOGLE.CHROME"),
            Some("com.google.chrome")
        );
        assert_eq!(supported_browser_bundle_id("com.google.chromium"), None);
    }

    #[cfg(all(target_os = "macos", not(feature = "tauri-host")))]
    #[test]
    fn browser_mic_owners_include_meet_apps_and_verify_helper_parents() {
        use super::{AudioProcess, MicrophoneSnapshot, MEET_PWA_BUNDLE_IDS};

        let process = |pid, parent, bundle: &str, input| AudioProcess {
            object: 0,
            pid: Some(pid),
            parent,
            bundle: Some(bundle.to_owned()),
            input,
        };
        let mut processes = vec![
            process(1, None, "com.google.chrome", Some(true)),
            process(2, Some(3), "com.brave.browser.helper", Some(true)),
            process(4, Some(5), "com.apple.webkit.gpu", Some(true)),
            process(6, None, "org.mozilla.firefox", None),
        ];
        let expected = MEET_PWA_BUNDLE_IDS
            .iter()
            .enumerate()
            .map(|(index, &bundle)| {
                let pid = 7 + index as i32;
                processes.push(process(pid, None, bundle, Some(true)));
                (pid, bundle)
            })
            .collect::<Vec<_>>();
        let snapshot = MicrophoneSnapshot(Some(processes));
        let owners = snapshot
            .browser_mic_owners(|pid| match pid {
                3 => Some("com.google.Chrome".to_owned()),
                5 => Some("com.apple.Safari".to_owned()),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(
            owners,
            [(1, "com.google.chrome"), (5, "com.apple.safari")]
                .into_iter()
                .chain(expected)
                .collect::<Vec<_>>()
        );
    }

    #[cfg(all(target_os = "macos", not(feature = "tauri-host")))]
    #[test]
    fn a_meet_pwa_helpers_mic_is_attributed_to_the_pwa_process() {
        use super::{AudioProcess, MicrophoneSnapshot, MEET_PWA_BUNDLE_IDS};

        let pwa = MEET_PWA_BUNDLE_IDS[0];
        let snapshot = MicrophoneSnapshot(Some(vec![AudioProcess {
            object: 0,
            pid: Some(12),
            parent: Some(10),
            bundle: Some("com.google.chrome.helper".to_owned()),
            input: Some(true),
        }]));
        let owners = snapshot
            .browser_mic_owners(|pid| (pid == 10).then(|| MEET_PWA_BUNDLE_IDS[0].to_owned()))
            .collect::<Vec<_>>();
        assert_eq!(owners, vec![(10, pwa)]);
        assert_eq!(snapshot.microphone_for_process(10, pwa), Some(true));
        assert_eq!(
            snapshot.microphone_for_process(11, "com.google.chrome"),
            Some(false)
        );
    }

    #[test]
    fn a_browser_helper_speaks_only_for_its_own_browser() {
        for (helper, browser) in [
            ("com.google.chrome.helper", "com.google.chrome"),
            ("com.google.chrome.beta.helper", "com.google.chrome.beta"),
            (
                "company.thebrowser.browser.helper",
                "company.thebrowser.browser",
            ),
            ("company.thebrowser.dia.helper", "company.thebrowser.dia"),
            (
                "com.microsoft.edgemac.helper.renderer",
                "com.microsoft.edgemac",
            ),
            ("com.brave.browser.helper", "com.brave.browser"),
            ("net.imput.helium.helper", "net.imput.helium"),
            ("com.vivaldi.vivaldi.helper", "com.vivaldi.vivaldi"),
            ("com.operasoftware.opera.helper", "com.operasoftware.opera"),
            ("ai.perplexity.comet.helper", "ai.perplexity.comet"),
            ("com.openai.atlas.web.helper", "com.openai.atlas"),
            ("com.apple.webkit.gpu", "com.apple.safari"),
        ] {
            assert!(browser_helper_matches(helper, browser), "{helper}");
            assert!(
                !bundle_id_matches(helper, browser),
                "{helper} requires PID ownership"
            );
        }
        assert!(!browser_helper_matches(
            "com.google.chrome",
            "com.google.chrome"
        ));
        assert!(!browser_helper_matches(
            "com.google.chrome.beta.helper",
            "com.google.chrome"
        ));
        assert!(!browser_helper_matches("us.zoom.xos.helper", "us.zoom.xos"));
        assert!(!browser_helper_matches(
            "com.apple.webkit.gpu",
            "com.microsoft.edgemac"
        ));
    }
}
