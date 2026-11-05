use core_foundation::{base::TCFType, string::CFString};
use objc2::runtime::AnyObject;
use objc2::{class, msg_send};
use std::ffi::c_void;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};
use std::sync::Arc;
use std::time::Duration;

type Queue = *mut c_void;
#[repr(C)]
struct AudioFormat {
    sample_rate: f64,
    format_id: u32,
    format_flags: u32,
    bytes_per_packet: u32,
    frames_per_packet: u32,
    bytes_per_frame: u32,
    channels_per_frame: u32,
    bits_per_channel: u32,
    reserved: u32,
}
#[repr(C)]
struct QueueBuffer {
    capacity: u32,
    data: *mut c_void,
    size: u32,
    user_data: *mut c_void,
    packet_capacity: u32,
    packet_descriptions: *mut c_void,
    packet_count: u32,
}
type Callback =
    unsafe extern "C" fn(*mut c_void, Queue, *mut QueueBuffer, *const c_void, u32, *const c_void);
#[link(name = "AudioToolbox", kind = "framework")]
extern "C" {
    fn AudioQueueNewInput(
        format: *const AudioFormat,
        callback: Callback,
        context: *mut c_void,
        run_loop: *const c_void,
        mode: *const c_void,
        flags: u32,
        queue: *mut Queue,
    ) -> i32;
    fn AudioQueueAllocateBuffer(queue: Queue, bytes: u32, buffer: *mut *mut QueueBuffer) -> i32;
    fn AudioQueueEnqueueBuffer(
        queue: Queue,
        buffer: *mut QueueBuffer,
        packet_count: u32,
        descriptions: *const c_void,
    ) -> i32;
    fn AudioQueueStart(queue: Queue, timestamp: *const c_void) -> i32;
    fn AudioQueueSetProperty(queue: Queue, property: u32, value: *const c_void, size: u32) -> i32;
    fn AudioQueueStop(queue: Queue, immediate: u8) -> i32;
    fn AudioQueueDispose(queue: Queue, immediate: u8) -> i32;
}
#[link(name = "AVFoundation", kind = "framework")]
extern "C" {
    static AVMediaTypeAudio: *const AnyObject;
}

struct CallbackState {
    active: AtomicBool,
    error: AtomicI32,
    publish: Arc<dyn Fn(&[f32]) + Send + Sync>,
}
fn permission_allowed(status: isize) -> bool {
    status == 3
}
fn valid_buffer(size: usize, capacity: usize, address: usize) -> bool {
    size <= capacity
        && size % std::mem::size_of::<f32>() == 0
        && address != 0
        && address % std::mem::align_of::<f32>() == 0
}
unsafe extern "C" fn input_callback(
    context: *mut c_void,
    queue: Queue,
    buffer: *mut QueueBuffer,
    _: *const c_void,
    _: u32,
    _: *const c_void,
) {
    if context.is_null() || buffer.is_null() {
        return;
    }
    let state = &*(context as *const CallbackState);
    if !state.active.load(Ordering::Acquire) {
        return;
    }
    let buffer_ref = &*buffer;
    let size = buffer_ref.size as usize;
    if valid_buffer(size, buffer_ref.capacity as usize, buffer_ref.data as usize) {
        let samples = std::slice::from_raw_parts(buffer_ref.data as *const f32, size / 4);
        if catch_unwind(AssertUnwindSafe(|| (state.publish)(samples))).is_err() {
            state.error.store(-1, Ordering::Release);
            state.active.store(false, Ordering::Release);
            return;
        }
    } else {
        state.error.store(-2, Ordering::Release);
        state.active.store(false, Ordering::Release);
        return;
    }
    if state.active.load(Ordering::Acquire) {
        let status = AudioQueueEnqueueBuffer(queue, buffer, 0, ptr::null());
        if status != 0 {
            state.error.store(status, Ordering::Release);
            state.active.store(false, Ordering::Release);
        }
    }
}

struct QueueResource {
    queue: Queue,
    context: *const CallbackState,
}
// Ownership transfers to the worker; disposal synchronously ends callbacks.
unsafe impl Send for QueueResource {}
pub(crate) struct Microphone {
    resource: Option<QueueResource>,
}
fn take_resource<T>(resource: &mut Option<T>) -> Option<T> {
    resource.take()
}
fn dispose_resource(resource: QueueResource) -> Result<(), String> {
    let stop = unsafe { AudioQueueStop(resource.queue, 1) };
    let dispose = unsafe { AudioQueueDispose(resource.queue, 1) };
    if dispose == 0 {
        unsafe {
            drop(Arc::from_raw(resource.context));
        }
    }
    if stop != 0 || dispose != 0 {
        return Err(format!("queue stop {stop}, dispose {dispose}"));
    }
    Ok(())
}
fn shutdown(resource: QueueResource) -> Result<(), String> {
    unsafe { &*resource.context }
        .active
        .store(false, Ordering::Release);
    crate::capture_stop::run_bounded_capture_stop(
        move || dispose_resource(resource),
        Duration::from_secs(3),
    )
    .map_err(|error| format!("microphone stop failed: {error}"))
}
impl Drop for Microphone {
    fn drop(&mut self) {
        if let Some(resource) = take_resource(&mut self.resource) {
            if let Err(error) = shutdown(resource) {
                eprintln!("microphone cleanup failed: {error}");
            }
        }
    }
}
impl Microphone {
    pub(crate) fn start(
        publish: Arc<dyn Fn(&[f32]) + Send + Sync>,
        microphone_id: Option<&str>,
    ) -> Result<Self, String> {
        let status: isize = unsafe {
            msg_send![class!(AVCaptureDevice), authorizationStatusForMediaType: AVMediaTypeAudio]
        };
        if !permission_allowed(status) {
            return Err("microphone-permission-denied".into());
        }
        let format = AudioFormat {
            sample_rate: 48_000.0,
            format_id: u32::from_be_bytes(*b"lpcm"),
            format_flags: 1 | 8,
            bytes_per_packet: 4,
            frames_per_packet: 1,
            bytes_per_frame: 4,
            channels_per_frame: 1,
            bits_per_channel: 32,
            reserved: 0,
        };
        let context = Arc::into_raw(Arc::new(CallbackState {
            active: AtomicBool::new(true),
            error: AtomicI32::new(0),
            publish,
        }));
        let mut queue = ptr::null_mut();
        let status = unsafe {
            AudioQueueNewInput(
                &format,
                input_callback,
                context as *mut c_void,
                ptr::null(),
                ptr::null(),
                0,
                &mut queue,
            )
        };
        if status != 0 || queue.is_null() {
            let disposed = queue.is_null() || unsafe { AudioQueueDispose(queue, 1) == 0 };
            if disposed {
                unsafe {
                    drop(Arc::from_raw(context));
                }
            }
            return Err(format!("microphone queue creation failed ({status})"));
        }
        let microphone = Self {
            resource: Some(QueueResource { queue, context }),
        };
        if let Some(device) = microphone_id {
            let uid = CFString::new(device);
            let reference = uid.as_concrete_TypeRef();
            let status = unsafe {
                AudioQueueSetProperty(
                    queue,
                    u32::from_be_bytes(*b"aqcd"),
                    &reference as *const _ as *const c_void,
                    std::mem::size_of_val(&reference) as u32,
                )
            };
            if status != 0 {
                let _ = microphone.stop_checked();
                return Err(format!("selected microphone is unavailable ({status})"));
            }
        }
        for _ in 0..3 {
            let mut buffer = ptr::null_mut();
            let status = unsafe { AudioQueueAllocateBuffer(queue, 4_800, &mut buffer) };
            if status != 0 || buffer.is_null() {
                let _ = microphone.stop_checked();
                return Err(format!("microphone buffer allocation failed ({status})"));
            }
            let status = unsafe { AudioQueueEnqueueBuffer(queue, buffer, 0, ptr::null()) };
            if status != 0 {
                let _ = microphone.stop_checked();
                return Err(format!("microphone buffer enqueue failed ({status})"));
            }
        }
        let status = unsafe { AudioQueueStart(queue, ptr::null()) };
        if status != 0 {
            let _ = microphone.stop_checked();
            return Err(format!("microphone start failed ({status})"));
        }
        Ok(microphone)
    }
    pub(crate) fn health(&self) -> Result<(), String> {
        let resource = self.resource.as_ref().ok_or("microphone unavailable")?;
        let error = unsafe { &*resource.context }.error.load(Ordering::Acquire);
        if error != 0 {
            Err(format!("microphone callback failed ({error})"))
        } else {
            Ok(())
        }
    }
    pub(crate) fn stop_checked(mut self) -> Result<(), String> {
        let resource = take_resource(&mut self.resource).ok_or("microphone already stopped")?;
        shutdown(resource)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[cfg(target_pointer_width = "64")]
    fn sdk_layout_matches_audio_queue_abi() {
        assert_eq!(std::mem::size_of::<AudioFormat>(), 40);
        assert_eq!(std::mem::size_of::<QueueBuffer>(), 56);
        assert_eq!(std::mem::offset_of!(QueueBuffer, data), 8);
        assert_eq!(std::mem::offset_of!(QueueBuffer, size), 16);
        assert_eq!(std::mem::offset_of!(QueueBuffer, packet_descriptions), 40);
    }
    #[test]
    fn ownership_can_only_be_taken_once() {
        let mut resource = Some(42);
        assert_eq!(take_resource(&mut resource), Some(42));
        assert_eq!(take_resource(&mut resource), None);
    }
    #[test]
    fn permission_preflight_is_fail_closed() {
        for status in [0, 1, 2, 4, -1] {
            assert!(!permission_allowed(status));
        }
        assert!(permission_allowed(3));
    }
    #[test]
    fn stopped_callback_does_not_publish_or_touch_queue() {
        use std::sync::atomic::AtomicUsize;
        let calls = Arc::new(AtomicUsize::new(0));
        let copy = calls.clone();
        let state = CallbackState {
            active: AtomicBool::new(false),
            error: AtomicI32::new(0),
            publish: Arc::new(move |_| {
                copy.fetch_add(1, Ordering::SeqCst);
            }),
        };
        let mut data = [0.0f32; 2];
        let mut buffer = QueueBuffer {
            capacity: 8,
            data: data.as_mut_ptr().cast(),
            size: 8,
            user_data: ptr::null_mut(),
            packet_capacity: 0,
            packet_descriptions: ptr::null_mut(),
            packet_count: 0,
        };
        unsafe {
            input_callback(
                (&state as *const CallbackState).cast_mut().cast(),
                ptr::null_mut(),
                &mut buffer,
                ptr::null(),
                0,
                ptr::null(),
            );
        }
        assert_eq!(calls.load(Ordering::SeqCst), 0);
    }
    #[test]
    fn callback_panics_are_contained_and_fail_closed() {
        let state = CallbackState {
            active: AtomicBool::new(true),
            error: AtomicI32::new(0),
            publish: Arc::new(|_| panic!("synthetic callback failure")),
        };
        let mut data = [0.0f32; 2];
        let mut buffer = QueueBuffer {
            capacity: 8,
            data: data.as_mut_ptr().cast(),
            size: 8,
            user_data: ptr::null_mut(),
            packet_capacity: 0,
            packet_descriptions: ptr::null_mut(),
            packet_count: 0,
        };
        unsafe {
            input_callback(
                (&state as *const CallbackState).cast_mut().cast(),
                ptr::null_mut(),
                &mut buffer,
                ptr::null(),
                0,
                ptr::null(),
            );
        }
        assert!(!state.active.load(Ordering::SeqCst));
        assert_eq!(state.error.load(Ordering::SeqCst), -1);
    }
    #[test]
    fn null_and_unaligned_buffers_stop_without_publishing() {
        use std::sync::atomic::AtomicUsize;
        let calls = Arc::new(AtomicUsize::new(0));
        for address in [0usize, 3] {
            let copy = calls.clone();
            let state = CallbackState {
                active: AtomicBool::new(true),
                error: AtomicI32::new(0),
                publish: Arc::new(move |_| {
                    copy.fetch_add(1, Ordering::SeqCst);
                }),
            };
            let mut buffer = QueueBuffer {
                capacity: 4,
                data: address as *mut c_void,
                size: 4,
                user_data: ptr::null_mut(),
                packet_capacity: 0,
                packet_descriptions: ptr::null_mut(),
                packet_count: 0,
            };
            unsafe {
                input_callback(
                    (&state as *const CallbackState).cast_mut().cast(),
                    ptr::null_mut(),
                    &mut buffer,
                    ptr::null(),
                    0,
                    ptr::null(),
                );
            }
            assert!(!state.active.load(Ordering::SeqCst));
            assert_eq!(state.error.load(Ordering::SeqCst), -2);
        }
        assert_eq!(calls.load(Ordering::SeqCst), 0);
    }
    #[test]
    fn malformed_buffers_are_rejected() {
        assert!(valid_buffer(16, 16, 4));
        assert!(!valid_buffer(20, 16, 4));
        assert!(!valid_buffer(3, 16, 4));
        assert!(!valid_buffer(4, 16, 0));
        assert!(!valid_buffer(4, 16, 3));
    }
}
