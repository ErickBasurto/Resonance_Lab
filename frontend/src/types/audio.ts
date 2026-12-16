export type AudioSourceMode = 'auto' | 'wasapi' | 'synthetic';

export type ActiveAudioSource = 'wasapi' | 'synthetic';

export type SynthPreset = 'harmonic_sweep' | 'chords' | 'symphonic';

export type PlateGeometry = 'square' | 'circular';

export type ColorPalette = 'thermal' | 'spectral' | 'phosphor' | 'cobalt';

export type ChladniPresetId = 'piano_chamber' | 'symphonic_metal';

export type CameraPreset = 'orbit' | 'top';

export interface DominantPeak {
  freq: number;
  magnitude: number;
  modeN: number;
  modeM: number;
}

export interface AudioFrame {
  timestampMs: number;
  sampleRate: number;
  fftSize: number;
  sourceMode: AudioSourceMode;
  activeSource: ActiveAudioSource;
  synthPreset: SynthPreset;
  deviceName: string;
  bands: number[];
  bandFreqs: number[];
  dominantPeaks: DominantPeak[];
  peakFreq: number;
  spectralCentroid: number;
  rms: number;
  rmsDb: number;
  peakDb: number;
  fundamentalFreq: number;
  noteName: string;
  noteCents: number;
  bassEnergy: number;
  midEnergy: number;
  trebleEnergy: number;
  harmonicDensity: number;
  phaseCorrelation: number;
  stereoLeft: number[];
  stereoRight: number[];
}

export type ClientCommand =
  | { type: 'set_source'; mode: AudioSourceMode }
  | { type: 'set_synth_preset'; preset: SynthPreset };

export interface ChladniSettings {
  geometry: PlateGeometry;
  damping: number;
  sensitivity: number;
  palette: ColorPalette;
  preset: ChladniPresetId;
  cameraPreset: CameraPreset;
  scatterNonce: number;
}

export interface TrackRecordingSummary {
  label: string;
  durationSec: number;
  recordedAtIso: string;
  sampleCount: number;
  bassPct: number;
  midPct: number;
  treblePct: number;
  avgRmsDb: number;
  peakDb: number;
  dynamicRangeDb: number;
  harmonicDensityPct: number;
  avgCentroidHz: number;
  dominantFreqHz: number;
  dominantNote: string;
  avgPhaseCorrelation: number;
  topPeaks: DominantPeak[];
}
