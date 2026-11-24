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

#[cfg(any(target_os = "macos", test))]
pub(crate) fn supported_browser_bundle_id(bundle_id: &str) -> Option<&'static str> {
    BROWSER_CALL_APP_BUNDLE_IDS
        .iter()
        .copied()
        .find(|candidate| candidate.eq_ignore_ascii_case(bundle_id))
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

fn browser_helper_matches(bundle_id: &str, browser: &str) -> bool {
    if browser == "com.apple.safari" && bundle_id == "com.apple.webkit.gpu" {
        return true;
    }
    BROWSER_CALL_APP_BUNDLE_IDS.contains(&browser)
        && bundle_id
            .strip_prefix(if browser == "com.openai.atlas" {
                "com.openai.atlas.web"
            } else {
                browser
            })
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
pub(crate) struct NativeMicrophoneSnapshot(Option<Vec<(String, Option<bool>)>>);

#[cfg(target_os = "macos")]
impl NativeMicrophoneSnapshot {
    pub(crate) fn read() -> Self {
        Self(audio_processes().map(|processes| {
            processes
                .into_iter()
                .filter_map(|process| Some((process_bundle_id(process)?, process_input(process))))
                .collect()
        }))
    }

    pub(crate) fn microphone_for(&self, bundle_ids: &[&str]) -> Option<bool> {
        let mut status = Some(false);
        for (bundle, running) in self.0.as_ref()? {
            if bundle_ids.iter().any(|id| bundle_id_matches(bundle, id)) {
                match running {
                    Some(true) => return Some(true),
                    Some(false) => {}
                    None => status = None,
                }
            }
        }
        status
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn call_process_uses_microphone(pid: i32, bundle_id: &str) -> Option<bool> {
    use objc2_core_audio::kAudioProcessPropertyPID;

    let mut unreadable_pid = false;
    let mut unreadable_target_bundle = false;
    let mut unreadable_input = false;
    let mut matched_bundle = false;

    for process in audio_processes()? {
        let Some(process_pid) = process_property::<i32>(process, kAudioProcessPropertyPID) else {
            unreadable_pid = true;
            continue;
        };
        let is_child = process_pid != pid;
        // A helper can only vouch for the browser process that owns it.
        if is_child && parent_pid(process_pid) != Some(pid) {
            continue;
        }
        let Some(process_bundle) = process_bundle_id(process) else {
            if !is_child {
                unreadable_target_bundle = true;
            }
            continue;
        };
        let matches = if is_child {
            browser_helper_matches(&process_bundle, bundle_id)
        } else {
            bundle_id_matches(&process_bundle, bundle_id)
        };
        if !matches {
            continue;
        }
        matched_bundle = true;
        match process_input(process) {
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
        unsafe { CFString::wrap_under_get_rule(bundle) }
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
fn process_property<T: Default>(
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
        kAudioHardwareNoError, kAudioHardwarePropertyProcessObjectList,
        kAudioObjectPropertyElementMain, kAudioObjectPropertyScopeGlobal, kAudioObjectSystemObject,
        AudioObjectGetPropertyData, AudioObjectGetPropertyDataSize, AudioObjectID,
        AudioObjectPropertyAddress,
    };
    use std::{mem::size_of, ptr::NonNull};

    let mut address = AudioObjectPropertyAddress {
        mSelector: kAudioHardwarePropertyProcessObjectList,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain,
    };
    let mut size = 0;
    let system = kAudioObjectSystemObject as AudioObjectID;
    let status = unsafe {
        AudioObjectGetPropertyDataSize(
            system,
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
            system,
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
