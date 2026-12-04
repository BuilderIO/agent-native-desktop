use crate::call_activity::{process_property, property_ids, MicrophoneSnapshot};
use core_foundation::{
    base::TCFType,
    string::{CFString, CFStringRef},
};
use objc2_core_audio::{
    kAudioDevicePropertyDeviceUID, kAudioDevicePropertyStreams, kAudioDevicePropertyTransportType,
    kAudioDeviceTransportTypeAggregate, kAudioDeviceTransportTypeBluetooth,
    kAudioDeviceTransportTypeBluetoothLE, kAudioDeviceTransportTypeBuiltIn,
    kAudioHardwarePropertyDefaultInputDevice, kAudioHardwarePropertyDevices,
    kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyScopeInput, kAudioObjectSystemObject,
};

pub(crate) struct Target {
    bundle_id: String,
    pid: Option<i32>,
}

impl Target {
    pub(crate) fn parse(value: &serde_json::Value) -> Option<Self> {
        let bundle_id = value.get("bundleId")?.as_str()?;
        if bundle_id.is_empty() || bundle_id.len() > 255 {
            return None;
        }
        let pid = match value.get("pid") {
            None => None,
            Some(pid) => Some(i32::try_from(pid.as_u64()?).ok().filter(|pid| *pid > 0)?),
        };
        Some(Self {
            bundle_id: bundle_id.to_ascii_lowercase(),
            pid,
        })
    }
}

struct InputDevice {
    id: u32,
    uid: String,
    transport: u32,
}

impl InputDevice {
    fn read(id: u32) -> Option<Self> {
        if property_ids(
            id,
            kAudioDevicePropertyStreams,
            kAudioObjectPropertyScopeInput,
        )?
        .is_empty()
        {
            return None;
        }
        let transport = process_property(id, kAudioDevicePropertyTransportType)?;
        let uid: CFStringRef = process_property(id, kAudioDevicePropertyDeviceUID)?;
        if uid.is_null() {
            return None;
        }
        let uid = unsafe { CFString::wrap_under_create_rule(uid) }.to_string();
        (!uid.is_empty()).then_some(Self { id, uid, transport })
    }

    fn safe(&self) -> bool {
        ![
            kAudioDeviceTransportTypeBluetooth,
            kAudioDeviceTransportTypeBluetoothLE,
            kAudioDeviceTransportTypeAggregate,
            0,
        ]
        .contains(&self.transport)
    }
}

fn select<'a>(
    devices: &'a [InputDevice],
    default: Option<u32>,
    active: &[u32],
    current: Option<&str>,
) -> Option<&'a str> {
    let safe = || devices.iter().filter(|device| device.safe());
    safe()
        .find(|device| Some(device.id) == default && active.contains(&device.id))
        .or_else(|| safe().find(|device| active.contains(&device.id)))
        .or_else(|| safe().find(|device| Some(device.uid.as_str()) == current))
        .or_else(|| safe().find(|device| Some(device.id) == default))
        .or_else(|| safe().find(|device| device.transport == kAudioDeviceTransportTypeBuiltIn))
        .or_else(|| safe().next())
        .map(|device| device.uid.as_str())
}

pub(crate) fn read(target: Option<&Target>, current: Option<&str>) -> Option<String> {
    let devices = property_ids(
        kAudioObjectSystemObject as u32,
        kAudioHardwarePropertyDevices,
        kAudioObjectPropertyScopeGlobal,
    )?
    .into_iter()
    .filter_map(InputDevice::read)
    .collect::<Vec<_>>();
    let default = process_property(
        kAudioObjectSystemObject as u32,
        kAudioHardwarePropertyDefaultInputDevice,
    );
    let active = target.map_or_else(Vec::new, |target| {
        MicrophoneSnapshot::read().active_input_devices(&target.bundle_id, target.pid)
    });
    select(&devices, default, &active, current).map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2_core_audio::kAudioDeviceTransportTypeUSB;

    #[test]
    fn follows_call_device_before_default_and_pins_through_mute_and_rejoin() {
        let devices = [
            InputDevice {
                id: 1,
                uid: "built-in".into(),
                transport: kAudioDeviceTransportTypeBuiltIn,
            },
            InputDevice {
                id: 2,
                uid: "usb".into(),
                transport: kAudioDeviceTransportTypeUSB,
            },
            InputDevice {
                id: 3,
                uid: "headphones".into(),
                transport: kAudioDeviceTransportTypeBluetooth,
            },
        ];
        assert_eq!(select(&devices, Some(2), &[1], None), Some("built-in"));
        assert_eq!(
            select(&devices, Some(2), &[], Some("built-in")),
            Some("built-in")
        );
        assert_eq!(
            select(&devices, Some(3), &[2], Some("built-in")),
            Some("usb")
        );
        assert_eq!(select(&devices, Some(3), &[], Some("usb")), Some("usb"));
        assert_eq!(
            select(&devices, Some(3), &[1], Some("usb")),
            Some("built-in")
        );
        assert_eq!(select(&devices, Some(3), &[3], None), Some("built-in"));
        assert_eq!(select(&devices[2..], Some(3), &[3], None), None);
    }
}
