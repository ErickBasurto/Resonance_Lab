import type {
  ChladniPresetId,
  ChladniSettings,
  ColorPalette,
} from '../types/audio';

export interface ChladniPresetConfig {
  id: ChladniPresetId;
  label: string;
  description: string;
  defaultDamping: number;
  defaultSensitivity: number;
  primaryWeight: number;
  secondaryWeight: number;
  tertiaryWeight: number;
  agitationScale: number;
  gradientGain: number;
  modeSmoothRate: number;
}

export interface PaletteOption {
  id: ColorPalette;
  label: string;
  accent: string;
  shaderIndex: number;
}

export const CHLADNI_PRESETS: Record<ChladniPresetId, ChladniPresetConfig> = {
  piano_chamber: {
    id: 'piano_chamber',
    label: 'Piano / Cámara',
    description: 'Alta definición modal y líneas nodales nítidas',
    defaultDamping: 0.88,
    defaultSensitivity: 0.85,
    primaryWeight: 0.72,
    secondaryWeight: 0.2,
    tertiaryWeight: 0.08,
    agitationScale: 0.85,
    gradientGain: 1.4,
    modeSmoothRate: 5.5,
  },
  symphonic_metal: {
    id: 'symphonic_metal',
    label: 'Sinfónico / Metal',
    description: 'Alta densidad armónica y agitación multimodo energética',
    defaultDamping: 0.8,
    defaultSensitivity: 1.25,
    primaryWeight: 0.44,
    secondaryWeight: 0.34,
    tertiaryWeight: 0.22,
    agitationScale: 1.42,
    gradientGain: 1.08,
    modeSmoothRate: 8.5,
  },
};

export const CHLADNI_PRESET_LIST: readonly ChladniPresetConfig[] = [
  CHLADNI_PRESETS.piano_chamber,
  CHLADNI_PRESETS.symphonic_metal,
];

export const PALETTE_OPTIONS: readonly PaletteOption[] = [
  {
    id: 'thermal',
    label: 'Térmica',
    accent: '#f59e0b',
    shaderIndex: 0,
  },
  {
    id: 'spectral',
    label: 'Espectral',
    accent: '#22d3ee',
    shaderIndex: 1,
  },
  {
    id: 'phosphor',
    label: 'Fósforo',
    accent: '#34d399',
    shaderIndex: 2,
  },
  {
    id: 'cobalt',
    label: 'Cobalto',
    accent: '#60a5fa',
    shaderIndex: 3,
  },
];

export function getPaletteShaderIndex(palette: ColorPalette): number {
  for (let i = 0; i < PALETTE_OPTIONS.length; i++) {
    if (PALETTE_OPTIONS[i].id === palette) {
      return PALETTE_OPTIONS[i].shaderIndex;
    }
  }
  return 0;
}

export const DEFAULT_CHLADNI_SETTINGS: ChladniSettings = {
  geometry: 'square',
  damping: CHLADNI_PRESETS.piano_chamber.defaultDamping,
  sensitivity: CHLADNI_PRESETS.piano_chamber.defaultSensitivity,
  palette: 'thermal',
  preset: 'piano_chamber',
  cameraPreset: 'orbit',
  scatterNonce: 0,
};
