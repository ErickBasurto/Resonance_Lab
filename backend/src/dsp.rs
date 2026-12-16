use rustfft::num_complex::Complex;
use rustfft::{Fft, FftPlanner};
use std::f32::consts::TAU;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::thread;
use std::time::{Duration, Instant};
use tokio::sync::watch;

use crate::audio::{WasapiState, unix_time_ms};
use crate::synth::{SYNTH_SAMPLE_RATE, SynthGenerator};
use crate::types::{
    ActiveAudioSource, AudioFrame, AudioSourceMode, DominantPeak, SharedControl,
};

pub const FFT_SIZE: usize = 4096;
const NUM_BANDS: usize = 64;
const MIN_FREQ_HZ: f32 = 20.0;
const MAX_FREQ_HZ: f32 = 20_000.0;
const OSCILLOSCOPE_SAMPLES: usize = 256;
const OSCILLOSCOPE_STRIDE: usize = 4;
const AUTO_WASAPI_TIMEOUT_MS: u64 = 2000;
const FRAME_PERIOD: Duration = Duration::from_nanos(16_666_667);

const NOTE_NAMES: [&str; 12] = [
    "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
];

struct BandEdge {
    low_hz: f32,
    high_hz: f32,
}

pub fn spawn_dsp_loop(
    wasapi: Arc<WasapiState>,
    control: Arc<SharedControl>,
    frame_tx: watch::Sender<Arc<String>>,
) -> thread::JoinHandle<()> {
    thread::Builder::new()
        .name("resonance-dsp".to_string())
        .spawn(move || {
            let mut engine = DspEngine::new();
            let mut next_tick = Instant::now();

            loop {
                let now_ms = unix_time_ms();
                let frame = engine.process_tick(&wasapi, &control, now_ms);
                if let Ok(json) = serde_json::to_string(&frame) {
                    frame_tx.send_replace(Arc::new(json));
                }

                next_tick += FRAME_PERIOD;
                let now = Instant::now();
                if next_tick > now {
                    thread::sleep(next_tick - now);
                } else {
                    // Resync if we fell behind by more than one frame period
                    next_tick = now;
                }
            }
        })
        .expect("failed to spawn DSP thread")
}

struct DspEngine {
    fft: Arc<dyn Fft<f32>>,
    hann_window: Vec<f32>,
    band_edges: Vec<BandEdge>,
    band_freqs: Vec<f32>,
    smoothed_bands: Vec<f32>,
    chladni_modes: Vec<(u32, u32)>,
    synth: SynthGenerator,
    left_buf: Vec<f32>,
    right_buf: Vec<f32>,
    fft_buf: Vec<Complex<f32>>,
    scratch: Vec<Complex<f32>>,
    mags: Vec<f32>,
}

impl DspEngine {
    fn new() -> Self {
        let mut planner = FftPlanner::<f32>::new();
        let fft = planner.plan_fft_forward(FFT_SIZE);
        let scratch_len = fft.get_inplace_scratch_len();

        let hann_window: Vec<f32> = (0..FFT_SIZE)
            .map(|i| 0.5 * (1.0 - (TAU * i as f32 / FFT_SIZE as f32).cos()))
            .collect();

        let ratio = (MAX_FREQ_HZ / MIN_FREQ_HZ).powf(1.0 / NUM_BANDS as f32);
        let mut band_edges = Vec::with_capacity(NUM_BANDS);
        let mut band_freqs = Vec::with_capacity(NUM_BANDS);
        for i in 0..NUM_BANDS {
            let low_hz = MIN_FREQ_HZ * ratio.powi(i as i32);
            let high_hz = MIN_FREQ_HZ * ratio.powi((i + 1) as i32);
            let center_hz = (low_hz * high_hz).sqrt();
            band_edges.push(BandEdge { low_hz, high_hz });
            band_freqs.push(center_hz);
        }

        // Precompute all distinct Chladni modes (n, m) with 1 <= n < m <= 11 sorted by complexity n^2 + m^2.
        // Because n < m, modeN != modeM is guaranteed for every entry, so cos(n*pi*x)*cos(m*pi*y) - cos(m*pi*x)*cos(n*pi*y)
        // is never identically zero.
        let mut chladni_modes = Vec::with_capacity(55);
        for n in 1_u32..=11 {
            for m in (n + 1)..=11 {
                chladni_modes.push((n, m));
            }
        }
        chladni_modes.sort_by_key(|&(n, m)| (n * n + m * m, n, m));

        Self {
            fft,
            hann_window,
            band_edges,
            band_freqs,
            smoothed_bands: vec![0.0; NUM_BANDS],
            chladni_modes,
            synth: SynthGenerator::new(),
            left_buf: vec![0.0; FFT_SIZE],
            right_buf: vec![0.0; FFT_SIZE],
            fft_buf: vec![Complex::new(0.0, 0.0); FFT_SIZE],
            scratch: vec![Complex::new(0.0, 0.0); scratch_len],
            mags: vec![0.0; FFT_SIZE / 2],
        }
    }

    fn process_tick(
        &mut self,
        wasapi: &WasapiState,
        control: &SharedControl,
        now_ms: u64,
    ) -> AudioFrame {
        let source_mode = control.source_mode();
        let synth_preset = control.synth_preset();

        let use_wasapi = match source_mode {
            AudioSourceMode::Wasapi => true,
            AudioSourceMode::Synthetic => false,
            AudioSourceMode::Auto => wasapi.has_recent_signal(now_ms, AUTO_WASAPI_TIMEOUT_MS),
        };

        let (active_source, sample_rate, device_name) = if use_wasapi {
            wasapi.ring.read_latest(&mut self.left_buf, &mut self.right_buf);
            let sr = wasapi.sample_rate.load(Ordering::Relaxed).max(8000);
            (
                ActiveAudioSource::Wasapi,
                sr,
                wasapi.device_name.clone(),
            )
        } else {
            let hop = (SYNTH_SAMPLE_RATE as usize) / 60;
            self.synth.advance_and_read(
                synth_preset,
                hop,
                &mut self.left_buf,
                &mut self.right_buf,
            );
            let dev_label = if source_mode == AudioSourceMode::Auto
                && wasapi.stream_active.load(Ordering::Relaxed)
            {
                format!("Synthetic Auto ({})", wasapi.device_name)
            } else {
                "Synthetic DSP (48 kHz)".to_string()
            };
            (ActiveAudioSource::Synthetic, SYNTH_SAMPLE_RATE, dev_label)
        };

        // Time-domain metrics: stereo RMS, peak dBFS, phase correlation, and windowed FFT input
        let mut sum_l2 = 0.0_f64;
        let mut sum_r2 = 0.0_f64;
        let mut sum_lr = 0.0_f64;
        let mut peak_abs = 0.0_f32;

        for i in 0..FFT_SIZE {
            let l = self.left_buf[i];
            let r = self.right_buf[i];
            sum_l2 += (l as f64) * (l as f64);
            sum_r2 += (r as f64) * (r as f64);
            sum_lr += (l as f64) * (r as f64);
            let abs_max = l.abs().max(r.abs());
            if abs_max > peak_abs {
                peak_abs = abs_max;
            }
            let mono = 0.5 * (l + r);
            self.fft_buf[i] = Complex::new(mono * self.hann_window[i], 0.0);
        }

        let rms = ((sum_l2 + sum_r2) / (2.0 * FFT_SIZE as f64)).sqrt() as f32;
        let rms_db = if rms > 1e-6 {
            (20.0 * rms.log10()).clamp(-120.0, 0.0)
        } else {
            -120.0
        };
        let peak_db = if peak_abs > 1e-6 {
            (20.0 * peak_abs.log10()).clamp(-120.0, 0.0)
        } else {
            -120.0
        };

        let corr_denom = (sum_l2 * sum_r2).sqrt();
        let phase_correlation = if corr_denom > 1e-9 {
            ((sum_lr / corr_denom) as f32).clamp(-1.0, 1.0)
        } else {
            0.0
        };

        // Downsampled 256 stereo oscilloscope frames from the latest 1024 samples
        let mut stereo_left = Vec::with_capacity(OSCILLOSCOPE_SAMPLES);
        let mut stereo_right = Vec::with_capacity(OSCILLOSCOPE_SAMPLES);
        let scope_start = FFT_SIZE - OSCILLOSCOPE_SAMPLES * OSCILLOSCOPE_STRIDE;
        for i in 0..OSCILLOSCOPE_SAMPLES {
            let idx = scope_start + i * OSCILLOSCOPE_STRIDE;
            stereo_left.push(self.left_buf[idx].clamp(-1.0, 1.0));
            stereo_right.push(self.right_buf[idx].clamp(-1.0, 1.0));
        }

        // Forward FFT & normalized linear magnitudes (4 / N for Hann coherent gain = 0.5)
        self.fft
            .process_with_scratch(&mut self.fft_buf, &mut self.scratch);
        let norm_scale = 4.0 / FFT_SIZE as f32;
        let nyquist_bins = FFT_SIZE / 2;
        for k in 0..nyquist_bins {
            self.mags[k] = self.fft_buf[k].norm() * norm_scale;
        }

        let bin_hz = sample_rate as f32 / FFT_SIZE as f32;

        // 64 logarithmic frequency bands (20 Hz .. 20 kHz), dB-mapped (-80..0 dBFS -> 0..1)
        for (b_idx, edge) in self.band_edges.iter().enumerate() {
            let raw_low = edge.low_hz / bin_hz;
            let raw_high = edge.high_hz / bin_hz;
            let k_low = (raw_low.floor() as usize).clamp(1, nyquist_bins - 1);
            let k_high = (raw_high.ceil() as usize).clamp(k_low, nyquist_bins - 1);

            let mut max_mag = 0.0_f32;
            for k in k_low..=k_high {
                if self.mags[k] > max_mag {
                    max_mag = self.mags[k];
                }
            }
            let db = if max_mag > 1e-6 {
                20.0 * max_mag.log10()
            } else {
                -120.0
            };
            let target = ((db + 80.0) / 80.0).clamp(0.0, 1.0);
            let alpha = if target > self.smoothed_bands[b_idx] {
                0.65
            } else {
                0.35
            };
            self.smoothed_bands[b_idx] += alpha * (target - self.smoothed_bands[b_idx]);
        }

        // Spectral centroid & dominant peaks
        let mut weighted_freq_sum = 0.0_f64;
        let mut mag_sum = 0.0_f64;
        for k in 1..nyquist_bins {
            let m = self.mags[k] as f64;
            weighted_freq_sum += (k as f64 * bin_hz as f64) * m;
            mag_sum += m;
        }
        let spectral_centroid = if mag_sum > 1e-7 {
            (weighted_freq_sum / mag_sum) as f32
        } else {
            0.0
        };

        let dominant_peaks = self.extract_dominant_peaks(bin_hz, nyquist_bins);
        let peak_freq = dominant_peaks.first().map(|p| p.freq).unwrap_or(0.0);

        // Fundamental pitch & musical note detection
        let (fundamental_freq, note_name, note_cents) =
            self.detect_fundamental_note(rms, bin_hz, nyquist_bins);

        // Band energy summary (bass: 20-250 Hz, mid: 250-4000 Hz, treble: 4000-20000 Hz)
        let (bass_energy, mid_energy, treble_energy) = self.compute_band_group_energies();

        // Harmonic density (0..1)
        let harmonic_density = self.compute_harmonic_density(rms, nyquist_bins);

        AudioFrame {
            timestamp_ms: now_ms,
            sample_rate,
            fft_size: FFT_SIZE,
            source_mode,
            active_source,
            synth_preset,
            device_name,
            bands: self.smoothed_bands.clone(),
            band_freqs: self.band_freqs.clone(),
            dominant_peaks,
            peak_freq,
            spectral_centroid,
            rms,
            rms_db,
            peak_db,
            fundamental_freq,
            note_name,
            note_cents,
            bass_energy,
            mid_energy,
            treble_energy,
            harmonic_density,
            phase_correlation,
            stereo_left,
            stereo_right,
        }
    }

    fn extract_dominant_peaks(&self, bin_hz: f32, nyquist_bins: usize) -> Vec<DominantPeak> {
        let mut candidates: Vec<(usize, f32)> = Vec::new();
        let min_mag = 0.001_f32;
        let min_bin = (20.0 / bin_hz).floor().max(1.0) as usize;
        let max_bin = ((18_000.0 / bin_hz).ceil() as usize).min(nyquist_bins.saturating_sub(2));

        for k in min_bin..=max_bin {
            let m = self.mags[k];
            if m > min_mag && m >= self.mags[k - 1] && m > self.mags[k + 1] {
                candidates.push((k, m));
            }
        }

        candidates.sort_by(|a, b| b.1.total_cmp(&a.1));

        let mut selected: Vec<DominantPeak> = Vec::with_capacity(5);
        for (k, mag) in candidates {
            if selected.len() >= 5 {
                break;
            }
            // Non-maximum suppression within ±3 bins of already selected peaks
            let too_close = selected.iter().any(|p| {
                let p_bin = p.freq / bin_hz;
                (p_bin - k as f32).abs() < 3.5
            });
            if too_close {
                continue;
            }

            let m_prev = self.mags[k - 1];
            let m_curr = mag;
            let m_next = self.mags[k + 1];
            let denom = m_prev - 2.0 * m_curr + m_next;
            let delta = if denom.abs() > 1e-9 {
                (0.5 * (m_prev - m_next) / denom).clamp(-0.5, 0.5)
            } else {
                0.0
            };
            let freq = (k as f32 + delta) * bin_hz;
            let (mode_n, mode_m) = self.freq_to_chladni_modes(freq);

            selected.push(DominantPeak {
                freq,
                magnitude: mag.clamp(0.0, 1.0),
                mode_n,
                mode_m,
            });
        }

        selected
    }

    fn freq_to_chladni_modes(&self, freq_hz: f32) -> (u32, u32) {
        let min_log = 40.0_f32.ln();
        let max_log = 12_000.0_f32.ln();
        let norm = ((freq_hz.clamp(40.0, 12_000.0).ln() - min_log) / (max_log - min_log))
            .clamp(0.0, 1.0);
        let idx = ((norm * (self.chladni_modes.len() - 1) as f32).round() as usize)
            .min(self.chladni_modes.len() - 1);
        self.chladni_modes[idx]
    }

    fn detect_fundamental_note(
        &self,
        rms: f32,
        bin_hz: f32,
        nyquist_bins: usize,
    ) -> (f32, String, i32) {
        if rms < 0.0005 {
            return (0.0, "--".to_string(), 0);
        }

        let min_k = (40.0 / bin_hz).ceil().max(2.0) as usize;
        let max_k = ((2_500.0 / bin_hz).floor() as usize).min(nyquist_bins / 4);

        let mut best_k = 0_usize;
        let mut best_score = 0.0_f32;

        for k in min_k..=max_k {
            let m1 = self.mags[k];
            if m1 < 0.002 {
                continue;
            }
            let m2 = self.mags[k * 2];
            let m3 = self.mags[k * 3];
            let m4 = self.mags[k * 4];
            let sub_penalty = if self.mags[k / 2] > 0.45 * m1 { 0.55 } else { 1.0 };
            let score = (m1 + 0.50 * m2 + 0.33 * m3 + 0.25 * m4) * sub_penalty;
            if score > best_score {
                best_score = score;
                best_k = k;
            }
        }

        if best_k == 0 {
            return (0.0, "--".to_string(), 0);
        }

        let m_prev = self.mags[best_k - 1];
        let m_curr = self.mags[best_k];
        let m_next = self.mags[best_k + 1];
        let denom = m_prev - 2.0 * m_curr + m_next;
        let delta = if denom.abs() > 1e-9 {
            (0.5 * (m_prev - m_next) / denom).clamp(-0.5, 0.5)
        } else {
            0.0
        };

        let freq = (best_k as f32 + delta) * bin_hz;
        if freq < 20.0 {
            return (0.0, "--".to_string(), 0);
        }

        let midi_float = 69.0 + 12.0 * (freq / 440.0).log2();
        let midi_round = midi_float.round() as i32;
        let cents = ((midi_float - midi_round as f32) * 100.0)
            .round()
            .clamp(-50.0, 50.0) as i32;
        let note_idx = midi_round.rem_euclid(12) as usize;
        let octave = midi_round.div_euclid(12) - 1;
        let note_name = format!("{}{}", NOTE_NAMES[note_idx], octave);

        (freq, note_name, cents)
    }

    fn compute_band_group_energies(&self) -> (f32, f32, f32) {
        let mut bass_sum = 0.0_f32;
        let mut bass_cnt = 0_u32;
        let mut mid_sum = 0.0_f32;
        let mut mid_cnt = 0_u32;
        let mut treble_sum = 0.0_f32;
        let mut treble_cnt = 0_u32;

        for (i, &freq) in self.band_freqs.iter().enumerate() {
            let val = self.smoothed_bands[i];
            if freq < 250.0 {
                bass_sum += val;
                bass_cnt += 1;
            } else if freq < 4000.0 {
                mid_sum += val;
                mid_cnt += 1;
            } else {
                treble_sum += val;
                treble_cnt += 1;
            }
        }

        let bass = if bass_cnt > 0 { (bass_sum / bass_cnt as f32).clamp(0.0, 1.0) } else { 0.0 };
        let mid = if mid_cnt > 0 { (mid_sum / mid_cnt as f32).clamp(0.0, 1.0) } else { 0.0 };
        let treble = if treble_cnt > 0 { (treble_sum / treble_cnt as f32).clamp(0.0, 1.0) } else { 0.0 };
        (bass, mid, treble)
    }

    fn compute_harmonic_density(&self, rms: f32, nyquist_bins: usize) -> f32 {
        if rms < 0.0005 {
            return 0.0;
        }
        let max_mag = self.mags[1..nyquist_bins]
            .iter()
            .copied()
            .fold(0.0_f32, f32::max);
        if max_mag < 1e-5 {
            return 0.0;
        }

        let threshold = max_mag * 0.08;
        let mut tonal_peaks = 0_usize;
        for k in 2..(nyquist_bins - 1) {
            let m = self.mags[k];
            if m > threshold && m >= self.mags[k - 1] && m > self.mags[k + 1] {
                tonal_peaks += 1;
            }
        }

        // Combine tonal peak richness with active band spread
        let active_bands = self
            .smoothed_bands
            .iter()
            .filter(|&&b| b > 0.15)
            .count();
        let peak_factor = (tonal_peaks as f32 / 14.0).clamp(0.0, 1.0);
        let spread_factor = (active_bands as f32 / 40.0).clamp(0.0, 1.0);
        (0.65 * peak_factor + 0.35 * spread_factor).clamp(0.0, 1.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::StereoRingBuffer;
    use crate::types::{ClientCommand, SynthPreset};
    use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64};

    fn make_test_wasapi() -> WasapiState {
        WasapiState {
            ring: StereoRingBuffer::new(),
            sample_rate: AtomicU32::new(48_000),
            last_signal_ms: AtomicU64::new(0),
            stream_active: AtomicBool::new(false),
            device_name: "Test Device".to_string(),
        }
    }

    #[test]
    fn dsp_frame_contract_and_chladni_invariants() {
        let mut engine = DspEngine::new();
        let wasapi = make_test_wasapi();
        let control = SharedControl::new();

        for preset in [
            SynthPreset::HarmonicSweep,
            SynthPreset::Chords,
            SynthPreset::Symphonic,
        ] {
            control.set_source_mode(AudioSourceMode::Synthetic);
            control.set_synth_preset(preset);

            let frame = engine.process_tick(&wasapi, &control, 1_700_000_000_000);
            assert_eq!(frame.fft_size, 4096);
            assert_eq!(frame.sample_rate, 48_000);
            assert_eq!(frame.bands.len(), 64);
            assert_eq!(frame.band_freqs.len(), 64);
            assert_eq!(frame.stereo_left.len(), 256);
            assert_eq!(frame.stereo_right.len(), 256);
            assert!(!frame.dominant_peaks.is_empty());
            assert!(frame.dominant_peaks.len() <= 5);
            assert!(frame.rms > 0.01);
            assert_ne!(frame.note_name, "--");
            assert!((-50..=50).contains(&frame.note_cents));

            for peak in &frame.dominant_peaks {
                assert_ne!(peak.mode_n, peak.mode_m, "Chladni modes must never be equal");
                assert!((1..=11).contains(&peak.mode_n));
                assert!((1..=11).contains(&peak.mode_m));
            }

            let json = serde_json::to_value(&frame).expect("AudioFrame serializes");
            for key in [
                "timestampMs",
                "sampleRate",
                "fftSize",
                "sourceMode",
                "activeSource",
                "synthPreset",
                "deviceName",
                "bands",
                "bandFreqs",
                "dominantPeaks",
                "peakFreq",
                "spectralCentroid",
                "rms",
                "rmsDb",
                "peakDb",
                "fundamentalFreq",
                "noteName",
                "noteCents",
                "bassEnergy",
                "midEnergy",
                "trebleEnergy",
                "harmonicDensity",
                "phaseCorrelation",
                "stereoLeft",
                "stereoRight",
            ] {
                assert!(json.get(key).is_some(), "missing JSON key: {key}");
            }
        }
    }

    #[test]
    fn client_command_deserialization() {
        let cmd1: ClientCommand =
            serde_json::from_str(r#"{"type":"set_source","mode":"wasapi"}"#).unwrap();
        assert!(matches!(
            cmd1,
            ClientCommand::SetSource {
                mode: AudioSourceMode::Wasapi
            }
        ));

        let cmd2: ClientCommand =
            serde_json::from_str(r#"{"type":"set_synth_preset","preset":"symphonic"}"#).unwrap();
        assert!(matches!(
            cmd2,
            ClientCommand::SetSynthPreset {
                preset: SynthPreset::Symphonic
            }
        ));
    }
}
