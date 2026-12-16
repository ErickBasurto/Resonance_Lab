use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, Stream, StreamConfig};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

pub const RING_CAPACITY: usize = 16_384;
const RING_MASK: usize = RING_CAPACITY - 1;
const SIGNAL_RMS_THRESHOLD: f32 = 0.0008;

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

    /// Pushes interleaved stereo frames from the audio callback and returns block stereo RMS.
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
    pub stream_active: AtomicBool,
    pub device_name: String,
}

impl WasapiState {
    pub fn has_recent_signal(&self, now_ms: u64, timeout_ms: u64) -> bool {
        if !self.stream_active.load(Ordering::Relaxed) {
            return false;
        }
        let last = self.last_signal_ms.load(Ordering::Relaxed);
        last > 0 && now_ms.saturating_sub(last) < timeout_ms
    }
}

pub struct WasapiCapture {
    pub state: Arc<WasapiState>,
    _stream: Option<Stream>,
}

impl WasapiCapture {
    pub fn start() -> Self {
        match try_start_loopback() {
            Ok((state, stream)) => Self {
                state,
                _stream: Some(stream),
            },
            Err(err) => {
                eprintln!("[audio] WASAPI loopback unavailable ({err}); continuing in synthetic-ready mode");
                let state = Arc::new(WasapiState {
                    ring: StereoRingBuffer::new(),
                    sample_rate: AtomicU32::new(48_000),
                    last_signal_ms: AtomicU64::new(0),
                    stream_active: AtomicBool::new(false),
                    device_name: "Unavailable (Synthetic Fallback)".to_string(),
                });
                Self {
                    state,
                    _stream: None,
                }
            }
        }
    }
}

fn try_start_loopback() -> Result<(Arc<WasapiState>, Stream), String> {
    let host = cpal::default_host();
    let device = host
        .default_output_device()
        .ok_or_else(|| "no default output device found".to_string())?;

    let device_name = device
        .description()
        .map(|d| d.name().to_string())
        .unwrap_or_else(|_| "Default Output Device".to_string());

    let supported = device
        .default_output_config()
        .map_err(|e| format!("default_output_config failed: {e}"))?;

    let sample_format = supported.sample_format();
    let sample_rate = supported.sample_rate();
    let channels = supported.channels() as usize;
    let config: StreamConfig = supported.into();

    let state = Arc::new(WasapiState {
        ring: StereoRingBuffer::new(),
        sample_rate: AtomicU32::new(sample_rate),
        last_signal_ms: AtomicU64::new(0),
        stream_active: AtomicBool::new(true),
        device_name: device_name.clone(),
    });

    let cb_state = Arc::clone(&state);
    let err_state = Arc::clone(&state);
    let err_cb = move |err: cpal::Error| {
        eprintln!("[audio] WASAPI stream error: {err}");
        if err.kind() != cpal::ErrorKind::DeviceChanged {
            err_state.stream_active.store(false, Ordering::Relaxed);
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

    eprintln!(
        "[audio] WASAPI loopback active: \"{device_name}\" ({sample_rate} Hz, {channels} ch, {sample_format:?})"
    );

    Ok((state, stream))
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
        let rms = (sum_sq / (2.0 * frames as f64)).sqrt() as f32;
        if rms >= SIGNAL_RMS_THRESHOLD {
            state
                .last_signal_ms
                .store(unix_time_ms(), Ordering::Relaxed);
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
