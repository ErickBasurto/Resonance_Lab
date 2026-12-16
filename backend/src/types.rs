use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU8, Ordering};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AudioSourceMode {
    Auto,
    Wasapi,
    Synthetic,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActiveAudioSource {
    Wasapi,
    Synthetic,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SynthPreset {
    HarmonicSweep,
    Chords,
    Symphonic,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DominantPeak {
    pub freq: f32,
    pub magnitude: f32,
    pub mode_n: u32,
    pub mode_m: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioFrame {
    pub timestamp_ms: u64,
    pub sample_rate: u32,
    pub fft_size: usize,
    pub source_mode: AudioSourceMode,
    pub active_source: ActiveAudioSource,
    pub synth_preset: SynthPreset,
    pub device_name: String,
    pub bands: Vec<f32>,
    pub band_freqs: Vec<f32>,
    pub dominant_peaks: Vec<DominantPeak>,
    pub peak_freq: f32,
    pub spectral_centroid: f32,
    pub rms: f32,
    pub rms_db: f32,
    pub peak_db: f32,
    pub fundamental_freq: f32,
    pub note_name: String,
    pub note_cents: i32,
    pub bass_energy: f32,
    pub mid_energy: f32,
    pub treble_energy: f32,
    pub harmonic_density: f32,
    pub phase_correlation: f32,
    pub stereo_left: Vec<f32>,
    pub stereo_right: Vec<f32>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientCommand {
    SetSource { mode: AudioSourceMode },
    SetSynthPreset { preset: SynthPreset },
}

/// Lock-free shared runtime control state updated by WebSocket clients and read by the DSP thread.
pub struct SharedControl {
    source_mode: AtomicU8,
    synth_preset: AtomicU8,
}

impl SharedControl {
    pub fn new() -> Self {
        Self {
            source_mode: AtomicU8::new(0),
            synth_preset: AtomicU8::new(0),
        }
    }

    pub fn source_mode(&self) -> AudioSourceMode {
        match self.source_mode.load(Ordering::Relaxed) {
            1 => AudioSourceMode::Wasapi,
            2 => AudioSourceMode::Synthetic,
            _ => AudioSourceMode::Auto,
        }
    }

    pub fn set_source_mode(&self, mode: AudioSourceMode) {
        let code = match mode {
            AudioSourceMode::Auto => 0,
            AudioSourceMode::Wasapi => 1,
            AudioSourceMode::Synthetic => 2,
        };
        self.source_mode.store(code, Ordering::Relaxed);
    }

    pub fn synth_preset(&self) -> SynthPreset {
        match self.synth_preset.load(Ordering::Relaxed) {
            1 => SynthPreset::Chords,
            2 => SynthPreset::Symphonic,
            _ => SynthPreset::HarmonicSweep,
        }
    }

    pub fn set_synth_preset(&self, preset: SynthPreset) {
        let code = match preset {
            SynthPreset::HarmonicSweep => 0,
            SynthPreset::Chords => 1,
            SynthPreset::Symphonic => 2,
        };
        self.synth_preset.store(code, Ordering::Relaxed);
    }
}
