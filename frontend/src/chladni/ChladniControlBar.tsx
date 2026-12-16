import type { ChangeEvent } from 'react';
import type {
  CameraPreset,
  ChladniPresetId,
  ChladniSettings,
  PlateGeometry,
} from '../types/audio';
import {
  CHLADNI_PRESET_LIST,
  CHLADNI_PRESETS,
  PALETTE_OPTIONS,
} from './chladniPresets';
import './chladni.css';

interface ChladniControlBarProps {
  settings: ChladniSettings;
  onChange: (next: ChladniSettings) => void;
}

const GEOMETRY_OPTIONS: readonly { id: PlateGeometry; label: string }[] = [
  { id: 'square', label: 'Cuadrada' },
  { id: 'circular', label: 'Circular' },
];

const CAMERA_OPTIONS: readonly { id: CameraPreset; label: string }[] = [
  { id: 'orbit', label: 'Vista 3D' },
  { id: 'top', label: 'Cenital' },
];

export function ChladniControlBar({
  settings,
  onChange,
}: ChladniControlBarProps) {
  const handleGeometry = (geometry: PlateGeometry) => {
    if (geometry === settings.geometry) return;
    onChange({ ...settings, geometry });
  };

  const handlePreset = (presetId: ChladniPresetId) => {
    const presetCfg = CHLADNI_PRESETS[presetId];
    onChange({
      ...settings,
      preset: presetId,
      damping: presetCfg.defaultDamping,
      sensitivity: presetCfg.defaultSensitivity,
    });
  };

  const handleDampingChange = (event: ChangeEvent<HTMLInputElement>) => {
    onChange({ ...settings, damping: Number(event.target.value) });
  };

  const handleSensitivityChange = (event: ChangeEvent<HTMLInputElement>) => {
    onChange({ ...settings, sensitivity: Number(event.target.value) });
  };

  const handleScatter = () => {
    onChange({ ...settings, scatterNonce: settings.scatterNonce + 1 });
  };

  return (
    <div
      className="chladni-dock"
      role="toolbar"
      aria-label="Controles del simulador de Chladni"
    >
      <div className="chladni-group">
        <span className="chladni-group-label">Geometría</span>
        <div className="chladni-segmented" role="group" aria-label="Geometría">
          {GEOMETRY_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`chladni-btn${settings.geometry === opt.id ? ' is-active' : ''}`}
              aria-pressed={settings.geometry === opt.id}
              onClick={() => handleGeometry(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="chladni-group">
        <span className="chladni-group-label">Preset Físico</span>
        <div
          className="chladni-segmented"
          role="group"
          aria-label="Preset Físico"
        >
          {CHLADNI_PRESET_LIST.map((preset) => (
            <button
              key={preset.id}
              type="button"
              title={preset.description}
              className={`chladni-btn${settings.preset === preset.id ? ' is-active' : ''}`}
              aria-pressed={settings.preset === preset.id}
              onClick={() => handlePreset(preset.id)}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <div className="chladni-group">
        <span className="chladni-group-label">Paleta</span>
        <div className="chladni-segmented" role="group" aria-label="Paleta">
          {PALETTE_OPTIONS.map((palette) => (
            <button
              key={palette.id}
              type="button"
              className={`chladni-btn${settings.palette === palette.id ? ' is-active' : ''}`}
              aria-pressed={settings.palette === palette.id}
              onClick={() => onChange({ ...settings, palette: palette.id })}
            >
              <span
                className="chladni-swatch"
                style={{
                  backgroundColor: palette.accent,
                  color: palette.accent,
                }}
                aria-hidden="true"
              />
              {palette.label}
            </button>
          ))}
        </div>
      </div>

      <div className="chladni-slider-group">
        <label className="chladni-slider-item">
          <span className="chladni-slider-label">Amortiguamiento</span>
          <input
            type="range"
            className="chladni-range"
            min={0.6}
            max={0.96}
            step={0.01}
            value={settings.damping}
            onChange={handleDampingChange}
          />
          <span className="chladni-readout">{settings.damping.toFixed(2)}</span>
        </label>

        <label className="chladni-slider-item">
          <span className="chladni-slider-label">Sensibilidad Modal</span>
          <input
            type="range"
            className="chladni-range"
            min={0.3}
            max={1.8}
            step={0.05}
            value={settings.sensitivity}
            onChange={handleSensitivityChange}
          />
          <span className="chladni-readout">
            {settings.sensitivity.toFixed(2)}×
          </span>
        </label>
      </div>

      <div className="chladni-group">
        <span className="chladni-group-label">Cámara</span>
        <div className="chladni-segmented" role="group" aria-label="Cámara">
          {CAMERA_OPTIONS.map((cam) => (
            <button
              key={cam.id}
              type="button"
              className={`chladni-btn${settings.cameraPreset === cam.id ? ' is-active' : ''}`}
              aria-pressed={settings.cameraPreset === cam.id}
              onClick={() => onChange({ ...settings, cameraPreset: cam.id })}
            >
              {cam.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="chladni-action-btn"
          onClick={handleScatter}
        >
          Dispersar
        </button>
      </div>
    </div>
  );
}
