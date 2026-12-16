use std::f64::consts::TAU;

use crate::types::SynthPreset;

pub const SYNTH_SAMPLE_RATE: u32 = 48_000;
const ROLLING_LEN: usize = 4096;

/// Continuous-phase stereo synthetic audio generator at 48 kHz.
pub struct SynthGenerator {
    sample_index: u64,
    phase_main: f64,
    phase_voices: [f64; 6],
    phase_sub: f64,
    phase_shimmer: [f64; 3],
    ring_left: Vec<f32>,
    ring_right: Vec<f32>,
    write_cursor: usize,
}

impl SynthGenerator {
    pub fn new() -> Self {
        let mut instance = Self {
            sample_index: 0,
            phase_main: 0.0,
            phase_voices: [0.0; 6],
            phase_sub: 0.0,
            phase_shimmer: [0.0; 3],
            ring_left: vec![0.0; ROLLING_LEN],
            ring_right: vec![0.0; ROLLING_LEN],
            write_cursor: 0,
        };
        // Pre-fill rolling buffer so the initial FFT window is immediately populated.
        instance.advance_and_read(SynthPreset::HarmonicSweep, ROLLING_LEN, &mut vec![0.0; ROLLING_LEN], &mut vec![0.0; ROLLING_LEN]);
        instance
    }

    /// Advances synthesis by `hop_frames` samples and copies the latest `out_left.len()` frames.
    pub fn advance_and_read(
        &mut self,
        preset: SynthPreset,
        hop_frames: usize,
        out_left: &mut [f32],
        out_right: &mut [f32],
    ) {
        let sr = SYNTH_SAMPLE_RATE as f64;
        for _ in 0..hop_frames {
            let t = self.sample_index as f64 / sr;
            let (l, r) = match preset {
                SynthPreset::HarmonicSweep => self.sample_harmonic_sweep(t, sr),
                SynthPreset::Chords => self.sample_chords(t, sr),
                SynthPreset::Symphonic => self.sample_symphonic(t, sr),
            };
            self.ring_left[self.write_cursor] = l.clamp(-0.98, 0.98);
            self.ring_right[self.write_cursor] = r.clamp(-0.98, 0.98);
            self.write_cursor = (self.write_cursor + 1) % ROLLING_LEN;
            self.sample_index = self.sample_index.wrapping_add(1);
        }

        let len = out_left.len().min(out_right.len()).min(ROLLING_LEN);
        let start = (self.write_cursor + ROLLING_LEN - len) % ROLLING_LEN;
        for i in 0..len {
            let idx = (start + i) % ROLLING_LEN;
            out_left[i] = self.ring_left[idx];
            out_right[i] = self.ring_right[idx];
        }
    }

    fn sample_harmonic_sweep(&mut self, t: f64, sr: f64) -> (f32, f32) {
        // Musical interval steps (A2 -> E3 -> A3 -> C#4 -> E4 -> G4 -> A4 -> E3) with smooth portamento
        const INTERVALS: [f64; 8] = [110.0, 164.81, 220.0, 277.18, 329.63, 392.0, 440.0, 196.0];
        let step_dur = 2.4;
        let cycle_pos = (t / step_dur) % INTERVALS.len() as f64;
        let idx = cycle_pos.floor() as usize;
        let next_idx = (idx + 1) % INTERVALS.len();
        let frac = cycle_pos - idx as f64;
        // Smooth S-curve glide during the last 35% of each dwell
        let glide = if frac > 0.65 {
            let u = (frac - 0.65) / 0.35;
            0.5 - 0.5 * (std::f64::consts::PI * u).cos()
        } else {
            0.0
        };
        let f_base = INTERVALS[idx] * (INTERVALS[next_idx] / INTERVALS[idx]).powf(glide);
        let vibrato = 1.0 + 0.0045 * (TAU * 4.8 * t).sin();
        let freq = f_base * vibrato;

        self.phase_main = (self.phase_main + TAU * freq / sr) % TAU;
        let p = self.phase_main;

        // Stereo phase offset modulates gently for vivid Lissajous figures
        let stereo_offset = 0.55 + 0.38 * (TAU * 0.22 * t).sin();

        // Time-varying harmonic blend triggers clean Chladni nodal mode transitions
        let h2_w = 0.34 + 0.16 * (TAU * 0.31 * t).sin();
        let h3_w = 0.22 + 0.14 * (TAU * 0.19 * t + 1.1).cos();
        let h4_w = 0.13 + 0.09 * (TAU * 0.43 * t + 2.0).sin();
        let h5_w = 0.07 + 0.05 * (TAU * 0.27 * t + 0.5).cos();

        let l = 0.52 * p.sin()
            + h2_w * (2.0 * p).sin()
            + h3_w * (3.0 * p).sin()
            + h4_w * (4.0 * p).sin()
            + h5_w * (5.0 * p).sin();

        let pr = p + stereo_offset;
        let r = 0.52 * pr.sin()
            + h2_w * (2.0 * pr + 0.25).sin()
            + h3_w * (3.0 * pr - 0.2).sin()
            + h4_w * (4.0 * pr + 0.35).sin()
            + h5_w * (5.0 * pr).sin();

        (0.46 * l as f32, 0.46 * r as f32)
    }

    fn sample_chords(&mut self, t: f64, sr: f64) -> (f32, f32) {
        // Rich progression: Cmaj7 -> Fsus4 -> Am9 -> G5/sus4
        const CHORDS: [[f64; 5]; 4] = [
            [130.81, 196.00, 246.94, 261.63, 329.63], // Cmaj7 (C3, G3, B3, C4, E4)
            [174.61, 233.08, 261.63, 349.23, 523.25], // Fsus4 (F3, Bb3, C4, F4, C5)
            [110.00, 164.81, 220.00, 246.94, 329.63], // Am9   (A2, E3, A3, B3, E4)
            [98.00, 146.83, 196.00, 261.63, 392.00],  // Gsus4 (G2, D3, G3, C4, G4)
        ];
        let bar_dur = 3.6;
        let bar_pos = (t / bar_dur) % CHORDS.len() as f64;
        let idx = bar_pos.floor() as usize;
        let frac = bar_pos - idx as f64;

        // Soft swell envelope per bar (never completely silent at transitions)
        let swell = 0.62 + 0.38 * (std::f64::consts::PI * frac).sin();
        let overtone_mod = 0.20 + 0.16 * (TAU * 0.28 * t).sin();

        let mut l = 0.0_f64;
        let mut r = 0.0_f64;
        for (v, &freq) in CHORDS[idx].iter().enumerate() {
            let detune = 1.0 + 0.0012 * ((v as f64 - 2.0) * 0.7) * (TAU * 0.35 * t).sin();
            self.phase_voices[v] = (self.phase_voices[v] + TAU * freq * detune / sr) % TAU;
            let p = self.phase_voices[v];
            let voice_sig = 0.68 * p.sin()
                + overtone_mod * (2.0 * p).sin()
                + 0.11 * (3.0 * p).sin();
            let pan = 0.25 + 0.50 * (v as f64 / 4.0);
            let pan_l = (1.0 - pan * 0.65).sqrt();
            let pan_r = (0.35 + pan * 0.65).sqrt();
            let phase_shift = (v as f64 - 2.0) * 0.22;
            l += voice_sig * pan_l;
            r += (0.68 * (p + phase_shift).sin()
                + overtone_mod * (2.0 * (p + phase_shift)).sin()
                + 0.11 * (3.0 * (p + phase_shift)).sin())
                * pan_r;
        }

        let gain = 0.19 * swell;
        ((gain * l) as f32, (gain * r) as f32)
    }

    fn sample_symphonic(&mut self, t: f64, sr: f64) -> (f32, f32) {
        // Dense multi-band orchestral spectrum: sub-bass + brass/strings mids + high shimmer
        let bass_freqs = [55.0, 82.41, 65.41, 73.42];
        let bar = ((t / 4.0) as usize) % bass_freqs.len();
        let f_sub = bass_freqs[bar];
        self.phase_sub = (self.phase_sub + TAU * f_sub / sr) % TAU;
        let sub_l = 0.55 * self.phase_sub.sin() + 0.28 * (2.0 * self.phase_sub).sin();
        let sub_r = 0.55 * (self.phase_sub + 0.15).sin() + 0.28 * (2.0 * self.phase_sub + 0.25).sin();

        // Midrange brass / string ensemble stack
        let mid_ratios = [2.0, 3.0, 4.0, 5.0, 6.0, 8.0];
        let mut mid_l = 0.0_f64;
        let mut mid_r = 0.0_f64;
        for (i, &ratio) in mid_ratios.iter().enumerate() {
            let chorus = 1.0 + 0.0025 * ((i as f64 - 2.5) * 0.5 + (TAU * (0.4 + 0.11 * i as f64) * t).sin());
            let f_mid = f_sub * 2.0 * ratio * chorus;
            self.phase_voices[i] = (self.phase_voices[i] + TAU * f_mid / sr) % TAU;
            let p = self.phase_voices[i];
            let weight = 1.0 / (1.0 + 0.45 * i as f64);
            let brass_env = 0.65 + 0.35 * (TAU * 0.18 * t + i as f64 * 0.8).sin();
            mid_l += weight * brass_env * (p.sin() + 0.35 * (2.0 * p).sin() + 0.16 * (3.0 * p).sin());
            mid_r += weight * brass_env * ((p + 0.55).sin() + 0.35 * (2.0 * p + 0.9).sin() + 0.16 * (3.0 * p + 1.2).sin());
        }

        // High shimmer partials (2.2 kHz - 6.8 kHz) with wide stereo spread
        let shimmer_freqs = [2349.32, 3520.00, 5274.04];
        let mut high_l = 0.0_f64;
        let mut high_r = 0.0_f64;
        for (i, &sf) in shimmer_freqs.iter().enumerate() {
            let drift = 1.0 + 0.006 * (TAU * (0.31 + 0.17 * i as f64) * t).sin();
            self.phase_shimmer[i] = (self.phase_shimmer[i] + TAU * sf * drift / sr) % TAU;
            let sp = self.phase_shimmer[i];
            let amp = 0.09 + 0.06 * (TAU * (0.5 + 0.2 * i as f64) * t).cos();
            high_l += amp * sp.sin();
            high_r += amp * (sp + 1.15 + 0.4 * i as f64).sin();
        }

        let l = 0.34 * sub_l + 0.16 * mid_l + high_l;
        let r = 0.34 * sub_r + 0.16 * mid_r + high_r;
        (l as f32, r as f32)
    }
}
