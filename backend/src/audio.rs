use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{Device, SampleFormat, Stream, StreamConfig};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const RING_CAPACITY: usize = 16_384;
const RING_MASK: usize = RING_CAPACITY - 1;
const SIGNAL_RMS_THRESHOLD: f32 = 0.0008;
const MONITOR_POLL_INTERVAL: Duration = Duration::from_millis(750);
const MONITOR_SLEEP_STEP: Duration = Duration::from_millis(150);
const ACTIVE_STALL_TIMEOUT_MS: u64 = 4_000;
const SILENT_REFRESH_TIMEOUT_MS: u64 = 12_000;

pub fn unix_time_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Wait-free circular stereo audio buffer (16,384 frames) written by the audio callback
/// and sampled by the DSP thread without any locks or allocations.
pub struct StereoRingBuffer {
    left: Box<[AtomicU32]>,
    right: Box<[AtomicU32]>,
    write_pos: AtomicUsize,
}

impl StereoRingBuffer {
    pub fn new() -> Self {
        let mut left = Vec::with_capacity(RING_CAPACITY);
        let mut right = Vec::with_capacity(RING_CAPACITY);
        let zero_bits = 0.0_f32.to_bits();
        for _ in 0..RING_CAPACITY {
            left.push(AtomicU32::new(zero_bits));
            right.push(AtomicU32::new(zero_bits));
        }
        Self {
            left: left.into_boxed_slice(),
            right: right.into_boxed_slice(),
            write_pos: AtomicUsize::new(0),
        }
    }

    /// Resets all ring slots to silence when switching or dropping a WASAPI endpoint.
    pub fn clear(&self) {
        let zero_bits = 0.0_f32.to_bits();
        for i in 0..RING_CAPACITY {
            self.left[i].store(zero_bits, Ordering::Relaxed);
            self.right[i].store(zero_bits, Ordering::Relaxed);
        }
        self.write_pos.store(0, Ordering::Release);
    }

    #[inline]
    fn push_frame(&self, pos: usize, l: f32, r: f32) {
        let idx = pos & RING_MASK;
        self.left[idx].store(l.to_bits(), Ordering::Relaxed);
        self.right[idx].store(r.to_bits(), Ordering::Relaxed);
    }

    #[inline]
    fn commit_write(&self, new_pos: usize) {
        self.write_pos.store(new_pos, Ordering::Release);
    }

    #[inline]
    fn current_write_pos(&self) -> usize {
        self.write_pos.load(Ordering::Relaxed)
    }

    /// Copies the latest `out_left.len()` stereo frames into the provided slices.
    pub fn read_latest(&self, out_left: &mut [f32], out_right: &mut [f32]) {
        let len = out_left.len().min(out_right.len()).min(RING_CAPACITY);
        let end = self.write_pos.load(Ordering::Acquire);
        let start = end.wrapping_sub(len);
        for i in 0..len {
            let idx = start.wrapping_add(i) & RING_MASK;
            out_left[i] = f32::from_bits(self.left[idx].load(Ordering::Relaxed));
            out_right[i] = f32::from_bits(self.right[idx].load(Ordering::Relaxed));
        }
    }
}

/// Shared state exported by the WASAPI loopback capture engine to the DSP thread.
pub struct WasapiState {
    pub ring: StereoRingBuffer,
    pub sample_rate: AtomicU32,
    pub last_signal_ms: AtomicU64,
    pub last_callback_ms: AtomicU64,
    pub stream_active: AtomicBool,
    pub needs_reconnect: AtomicBool,
    stream_generation: AtomicU64,
    device_name: RwLock<String>,
}

impl WasapiState {
    pub fn new_initial() -> Self {
        Self {
            ring: StereoRingBuffer::new(),
            sample_rate: AtomicU32::new(48_000),
            last_signal_ms: AtomicU64::new(0),
            last_callback_ms: AtomicU64::new(0),
            stream_active: AtomicBool::new(false),
            needs_reconnect: AtomicBool::new(false),
            stream_generation: AtomicU64::new(0),
            device_name: RwLock::new("Initializing WASAPI...".to_string()),
        }
    }

    pub fn device_name(&self) -> String {
        match self.device_name.read() {
            Ok(guard) => guard.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }

    pub fn set_device_name(&self, name: impl Into<String>) {
        match self.device_name.write() {
            Ok(mut guard) => *guard = name.into(),
            Err(poisoned) => *poisoned.into_inner() = name.into(),
        }
    }

    pub fn has_recent_signal(&self, now_ms: u64, timeout_ms: u64) -> bool {
        if !self.stream_active.load(Ordering::Relaxed) {
            return false;
        }
        let last = self.last_signal_ms.load(Ordering::Relaxed);
        last > 0 && now_ms.saturating_sub(last) < timeout_ms
    }

    fn next_generation(&self) -> u64 {
        self.stream_generation.fetch_add(1, Ordering::AcqRel) + 1
    }

    fn current_generation(&self) -> u64 {
        self.stream_generation.load(Ordering::Acquire)
    }
}

pub struct WasapiCapture {
    pub state: Arc<WasapiState>,
    stop: Arc<AtomicBool>,
    monitor_handle: Option<thread::JoinHandle<()>>,
}

impl WasapiCapture {
    pub fn start() -> Self {
        let state = Arc::new(WasapiState::new_initial());
        let stop = Arc::new(AtomicBool::new(false));
        let initialized = Arc::new(AtomicBool::new(false));

        let thread_state = Arc::clone(&state);
        let thread_stop = Arc::clone(&stop);
        let thread_init = Arc::clone(&initialized);

        let monitor_handle = thread::Builder::new()
            .name("resonance-wasapi".to_string())
            .spawn(move || {
                run_wasapi_supervisor(thread_state, thread_stop, thread_init);
            })
            .ok();

        if monitor_handle.is_some() {
            // Briefly wait for the initial endpoint probe so startup state is populated immediately.
            for _ in 0..25 {
                if initialized.load(Ordering::Acquire) {
                    break;
                }
                thread::sleep(Duration::from_millis(10));
            }
        } else {
            eprintln!("[audio] Failed to spawn WASAPI supervisor thread; synthetic fallback only");
            state.set_device_name("Unavailable (Synthetic Fallback)");
        }

        Self {
            state,
            stop,
            monitor_handle,
        }
    }
}

impl Drop for WasapiCapture {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(handle) = self.monitor_handle.take() {
            let _ = handle.join();
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct DeviceSnapshot {
    device_key: String,
    device_name: String,
    sample_rate: u32,
    channels: u16,
    sample_format: SampleFormat,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ActiveStreamMeta {
    device_key: String,
    device_name: String,
    sample_rate: u32,
    channels: u16,
    sample_format: SampleFormat,
    started_ms: u64,
    last_stale_restart_ms: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ReconnectReason {
    Initial,
    DeviceChanged,
    FormatChanged,
    StreamError,
    StreamStalledAfterActivity,
    StreamSilentTimeout,
}

impl ReconnectReason {
    fn label(self) -> &'static str {
        match self {
            Self::Initial => "inicio",
            Self::DeviceChanged => "cambio de dispositivo predeterminado",
            Self::FormatChanged => "cambio de formato de audio",
            Self::StreamError => "error/desconexión del flujo WASAPI",
            Self::StreamStalledAfterActivity => "flujo detenido sin recibir datos",
            Self::StreamSilentTimeout => "refresco preventivo tras silencio prolongado",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ReconnectDecision {
    Keep,
    DropMissingDevice,
    OpenOrReopen(ReconnectReason),
}

fn evaluate_reconnect(
    active: Option<&ActiveStreamMeta>,
    current: Option<&DeviceSnapshot>,
    needs_reconnect: bool,
    last_callback_ms: u64,
    now_ms: u64,
) -> ReconnectDecision {
    let Some(curr) = current else {
        return if active.is_some() {
            ReconnectDecision::DropMissingDevice
        } else {
            ReconnectDecision::Keep
        };
    };

    let Some(act) = active else {
        return ReconnectDecision::OpenOrReopen(ReconnectReason::Initial);
    };

    if curr.device_key != act.device_key {
        return ReconnectDecision::OpenOrReopen(ReconnectReason::DeviceChanged);
    }

    if curr.sample_rate != act.sample_rate
        || curr.channels != act.channels
        || curr.sample_format != act.sample_format
    {
        return ReconnectDecision::OpenOrReopen(ReconnectReason::FormatChanged);
    }

    if needs_reconnect {
        return ReconnectDecision::OpenOrReopen(ReconnectReason::StreamError);
    }

    if last_callback_ms >= act.started_ms {
        if now_ms.saturating_sub(last_callback_ms) >= ACTIVE_STALL_TIMEOUT_MS
            && now_ms.saturating_sub(act.last_stale_restart_ms) >= ACTIVE_STALL_TIMEOUT_MS
        {
            return ReconnectDecision::OpenOrReopen(ReconnectReason::StreamStalledAfterActivity);
        }
    } else if now_ms.saturating_sub(act.started_ms) >= SILENT_REFRESH_TIMEOUT_MS
        && now_ms.saturating_sub(act.last_stale_restart_ms) >= SILENT_REFRESH_TIMEOUT_MS
    {
        return ReconnectDecision::OpenOrReopen(ReconnectReason::StreamSilentTimeout);
    }

    ReconnectDecision::Keep
}

fn probe_default_output() -> Result<Option<(Device, DeviceSnapshot)>, String> {
    let host = cpal::default_host();
    let Some(device) = host.default_output_device() else {
        return Ok(None);
    };

    let device_name = device
        .description()
        .map(|d| d.name().to_string())
        .unwrap_or_else(|_| "Default Output Device".to_string());

    let device_key = device
        .id()
        .map(|id| id.to_string())
        .unwrap_or_else(|_| device_name.clone());

    let supported = device
        .default_output_config()
        .map_err(|e| format!("default_output_config failed for \"{device_name}\": {e}"))?;

    let snapshot = DeviceSnapshot {
        device_key,
        device_name,
        sample_rate: supported.sample_rate(),
        channels: supported.channels(),
        sample_format: supported.sample_format(),
    };

    Ok(Some((device, snapshot)))
}

fn run_wasapi_supervisor(
    state: Arc<WasapiState>,
    stop: Arc<AtomicBool>,
    initialized: Arc<AtomicBool>,
) {
    let mut active_stream: Option<(Stream, ActiveStreamMeta)> = None;
    let mut missing_logged = false;

    while !stop.load(Ordering::Acquire) {
        let now_ms = unix_time_ms();
        let probe = probe_default_output();

        let (probed_device, probed_snapshot) = match probe {
            Ok(Some((dev, snap))) => {
                missing_logged = false;
                (Some(dev), Some(snap))
            }
            Ok(None) => (None, None),
            Err(err) => {
                if !missing_logged {
                    eprintln!("[audio] WASAPI device probe error: {err}");
                    missing_logged = true;
                }
                (None, None)
            }
        };

        let needs_reconnect = state.needs_reconnect.swap(false, Ordering::AcqRel);
        let last_callback_ms = state.last_callback_ms.load(Ordering::Relaxed);
        let active_meta = active_stream.as_ref().map(|(_, meta)| meta);

        match evaluate_reconnect(
            active_meta,
            probed_snapshot.as_ref(),
            needs_reconnect,
            last_callback_ms,
            now_ms,
        ) {
            ReconnectDecision::Keep => {
                if active_stream.is_none() && probed_snapshot.is_none() && !missing_logged {
                    eprintln!("[audio] No default output device found; waiting in synthetic-ready mode");
                    missing_logged = true;
                    state.stream_active.store(false, Ordering::Release);
                    state.set_device_name("Sin dispositivo de salida (Modo Sintético)");
                }
            }
            ReconnectDecision::DropMissingDevice => {
                if let Some((_, prev)) = active_stream.take() {
                    eprintln!(
                        "[audio] Default output device \"{}\" removed; releasing WASAPI stream",
                        prev.device_name
                    );
                }
                state.stream_active.store(false, Ordering::Release);
                state.ring.clear();
                state.set_device_name("Sin dispositivo de salida (Modo Sintético)");
                missing_logged = true;
            }
            ReconnectDecision::OpenOrReopen(reason) => {
                let prev_name = active_stream.as_ref().map(|(_, m)| m.device_name.clone());
                // Drop the previous cpal::Stream before clearing the ring buffer and opening the next one.
                active_stream = None;
                state.stream_active.store(false, Ordering::Release);
                state.ring.clear();

                if let (Some(device), Some(snapshot)) = (probed_device, probed_snapshot) {
                    match open_loopback_stream(&device, &snapshot, &state) {
                        Ok((stream, meta)) => {
                            if reason == ReconnectReason::Initial {
                                eprintln!(
                                    "[audio] WASAPI loopback active: \"{}\" ({} Hz, {} ch, {:?})",
                                    meta.device_name,
                                    meta.sample_rate,
                                    meta.channels,
                                    meta.sample_format
                                );
                            } else {
                                eprintln!(
                                    "[audio] WASAPI stream restarted ({}): \"{}\" -> \"{}\" ({} Hz, {} ch, {:?})",
                                    reason.label(),
                                    prev_name.as_deref().unwrap_or("none"),
                                    meta.device_name,
                                    meta.sample_rate,
                                    meta.channels,
                                    meta.sample_format
                                );
                            }
                            active_stream = Some((stream, meta));
                        }
                        Err(err) => {
                            eprintln!(
                                "[audio] Failed to open WASAPI loopback on \"{}\" ({}): {err}",
                                snapshot.device_name,
                                reason.label()
                            );
                            state.set_device_name(format!(
                                "WASAPI en espera ({})",
                                snapshot.device_name
                            ));
                        }
                    }
                }
            }
        }

        initialized.store(true, Ordering::Release);

        // Sleep in short increments so Drop can join promptly.
        let mut elapsed = Duration::ZERO;
        while elapsed < MONITOR_POLL_INTERVAL && !stop.load(Ordering::Acquire) {
            let step = MONITOR_SLEEP_STEP.min(MONITOR_POLL_INTERVAL - elapsed);
            thread::sleep(step);
            elapsed += step;
        }
    }

    drop(active_stream);
    state.stream_active.store(false, Ordering::Release);
}

fn open_loopback_stream(
    device: &Device,
    snapshot: &DeviceSnapshot,
    state: &Arc<WasapiState>,
) -> Result<(Stream, ActiveStreamMeta), String> {
    let supported = device
        .default_output_config()
        .map_err(|e| format!("default_output_config failed: {e}"))?;

    let sample_format = supported.sample_format();
    let sample_rate = supported.sample_rate();
    let channels_u16 = supported.channels();
    let channels = channels_u16 as usize;
    let config: StreamConfig = supported.into();

    let gen_id = state.next_generation();
    state.needs_reconnect.store(false, Ordering::Release);

    let cb_state = Arc::clone(state);
    let err_state = Arc::clone(state);
    let err_cb = move |err: cpal::Error| {
        eprintln!("[audio] WASAPI stream error: {err}");
        if err_state.current_generation() == gen_id {
            err_state.stream_active.store(false, Ordering::Release);
            err_state.needs_reconnect.store(true, Ordering::Release);
        }
    };

    let stream = match sample_format {
        SampleFormat::F32 => device.build_input_stream(
            config,
            move |data: &[f32], _| {
                ingest_block(&cb_state, channels, data, |s| s);
            },
            err_cb,
            None,
        ),
        SampleFormat::I16 => device.build_input_stream(
            config,
            move |data: &[i16], _| {
                ingest_block(&cb_state, channels, data, |s| s as f32 / 32768.0);
            },
            err_cb,
            None,
        ),
        SampleFormat::U16 => device.build_input_stream(
            config,
            move |data: &[u16], _| {
                ingest_block(&cb_state, channels, data, |s| (s as f32 - 32768.0) / 32768.0);
            },
            err_cb,
            None,
        ),
        other => {
            return Err(format!("unsupported WASAPI sample format: {other:?}"));
        }
    }
    .map_err(|e| format!("build_input_stream failed: {e}"))?;

    stream
        .play()
        .map_err(|e| format!("stream.play() failed: {e}"))?;

    let now_ms = unix_time_ms();
    state.sample_rate.store(sample_rate, Ordering::Relaxed);
    state.set_device_name(&snapshot.device_name);
    state.stream_active.store(true, Ordering::Release);

    let meta = ActiveStreamMeta {
        device_key: snapshot.device_key.clone(),
        device_name: snapshot.device_name.clone(),
        sample_rate,
        channels: channels_u16,
        sample_format,
        started_ms: now_ms,
        last_stale_restart_ms: now_ms,
    };

    Ok((stream, meta))
}

#[inline]
fn ingest_block<T: Copy, F: Fn(T) -> f32>(
    state: &WasapiState,
    channels: usize,
    data: &[T],
    to_f32: F,
) {
    if channels == 0 || data.is_empty() {
        return;
    }

    let mut pos = state.ring.current_write_pos();
    let mut sum_sq = 0.0_f64;
    let mut frames = 0_usize;

    for frame in data.chunks_exact(channels) {
        let (l, r) = downmix_to_stereo(frame, &to_f32);
        state.ring.push_frame(pos, l, r);
        pos = pos.wrapping_add(1);
        sum_sq += (l as f64) * (l as f64) + (r as f64) * (r as f64);
        frames += 1;
    }

    state.ring.commit_write(pos);

    if frames > 0 {
        let now_ms = unix_time_ms();
        state.last_callback_ms.store(now_ms, Ordering::Relaxed);
        let rms = (sum_sq / (2.0 * frames as f64)).sqrt() as f32;
        if rms >= SIGNAL_RMS_THRESHOLD {
            state.last_signal_ms.store(now_ms, Ordering::Relaxed);
        }
    }
}

#[inline]
fn downmix_to_stereo<T: Copy, F: Fn(T) -> f32>(frame: &[T], to_f32: &F) -> (f32, f32) {
    match frame.len() {
        0 => (0.0, 0.0),
        1 => {
            let m = to_f32(frame[0]);
            (m, m)
        }
        2 => (to_f32(frame[0]), to_f32(frame[1])),
        n => {
            let fl = to_f32(frame[0]);
            let fr = to_f32(frame[1]);
            let fc = to_f32(frame[2]) * 0.7071;
            let mut l = fl + fc;
            let mut r = fr + fc;
            if n >= 4 {
                let lfe = to_f32(frame[3]) * 0.5;
                l += lfe;
                r += lfe;
            }
            for (ch_idx, &sample) in frame.iter().enumerate().skip(4) {
                let v = to_f32(sample) * 0.6;
                if ch_idx % 2 == 0 {
                    l += v;
                } else {
                    r += v;
                }
            }
            ((l * 0.68).clamp(-1.0, 1.0), (r * 0.68).clamp(-1.0, 1.0))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_snapshot(key: &str, sr: u32) -> DeviceSnapshot {
        DeviceSnapshot {
            device_key: key.to_string(),
            device_name: format!("Device {key}"),
            sample_rate: sr,
            channels: 2,
            sample_format: SampleFormat::F32,
        }
    }

    fn sample_active(key: &str, sr: u32, started_ms: u64) -> ActiveStreamMeta {
        ActiveStreamMeta {
            device_key: key.to_string(),
            device_name: format!("Device {key}"),
            sample_rate: sr,
            channels: 2,
            sample_format: SampleFormat::F32,
            started_ms,
            last_stale_restart_ms: started_ms,
        }
    }

    #[test]
    fn reconnect_decision_handles_device_format_error_and_stalls() {
        let snap_a = sample_snapshot("wasapi:speakers", 48_000);
        let snap_b = sample_snapshot("wasapi:headphones", 48_000);
        let snap_a_96k = sample_snapshot("wasapi:speakers", 96_000);

        // Initial attach
        assert_eq!(
            evaluate_reconnect(None, Some(&snap_a), false, 0, 10_000),
            ReconnectDecision::OpenOrReopen(ReconnectReason::Initial)
        );

        let active = sample_active("wasapi:speakers", 48_000, 10_000);

        // Healthy active stream stays open
        assert_eq!(
            evaluate_reconnect(Some(&active), Some(&snap_a), false, 11_500, 12_000),
            ReconnectDecision::Keep
        );

        // Device switched
        assert_eq!(
            evaluate_reconnect(Some(&active), Some(&snap_b), false, 11_500, 12_000),
            ReconnectDecision::OpenOrReopen(ReconnectReason::DeviceChanged)
        );

        // Sample rate / format changed on same device
        assert_eq!(
            evaluate_reconnect(Some(&active), Some(&snap_a_96k), false, 11_500, 12_000),
            ReconnectDecision::OpenOrReopen(ReconnectReason::FormatChanged)
        );

        // Stream error callback triggers reconnect
        assert_eq!(
            evaluate_reconnect(Some(&active), Some(&snap_a), true, 11_500, 12_000),
            ReconnectDecision::OpenOrReopen(ReconnectReason::StreamError)
        );

        // Stream previously had callbacks and then stalled >= 4000 ms
        assert_eq!(
            evaluate_reconnect(Some(&active), Some(&snap_a), false, 11_000, 15_000),
            ReconnectDecision::OpenOrReopen(ReconnectReason::StreamStalledAfterActivity)
        );

        // Silent stream does not thrash before 12000 ms, refreshes at >= 12000 ms
        assert_eq!(
            evaluate_reconnect(Some(&active), Some(&snap_a), false, 0, 18_000),
            ReconnectDecision::Keep
        );
        assert_eq!(
            evaluate_reconnect(Some(&active), Some(&snap_a), false, 0, 22_000),
            ReconnectDecision::OpenOrReopen(ReconnectReason::StreamSilentTimeout)
        );

        // Output device removed
        assert_eq!(
            evaluate_reconnect(Some(&active), None, false, 11_000, 12_000),
            ReconnectDecision::DropMissingDevice
        );
    }

    #[test]
    fn ring_buffer_clear_resets_to_silence() {
        let ring = StereoRingBuffer::new();
        ring.push_frame(0, 0.75, -0.5);
        ring.push_frame(1, -0.25, 0.9);
        ring.commit_write(2);

        ring.clear();
        let mut l = [1.0_f32; 4];
        let mut r = [1.0_f32; 4];
        ring.read_latest(&mut l, &mut r);
        assert_eq!(l, [0.0; 4]);
        assert_eq!(r, [0.0; 4]);
    }
}
