import { useEffect, useRef, useState } from 'react';
import { ChladniScene } from './chladni/ChladniScene';
import { ChladniControlBar } from './chladni/ChladniControlBar';
import { DEFAULT_CHLADNI_SETTINGS } from './chladni/chladniPresets';
import { useAudioStream } from './hooks/useAudioStream';
import { PhaseOscilloscope } from './components/PhaseOscilloscope';
import { SpectrumWaterfall } from './components/SpectrumWaterfall';
import { AcousticComparator } from './components/AcousticComparator';
import type { AudioSourceMode, ChladniSettings, SynthPreset } from './types/audio';
import './App.css';

const SOURCE_OPTIONS: ReadonlyArray<{ id: AudioSourceMode; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'wasapi', label: 'WASAPI' },
  { id: 'synthetic', label: 'Sintético' },
];

const SYNTH_PRESET_OPTIONS: ReadonlyArray<{ id: SynthPreset; label: string }> = [
  { id: 'harmonic_sweep', label: 'Barrido Armónico' },
  { id: 'chords', label: 'Acordes' },
  { id: 'symphonic', label: 'Sinfónico' },
];

const CONNECTION_LABELS = {
  connected: 'CONECTADO',
  connecting: 'CONECTANDO',
  disconnected: 'DESCONECTADO',
} as const;

export function App() {
  const { frameRef, uiFrame, connectionState, fps, sendCommand } = useAudioStream();

  const [chladniSettings, setChladniSettings] = useState<ChladniSettings>(DEFAULT_CHLADNI_SETTINGS);
  const [leftPanelOpen, setLeftPanelOpen] = useState<boolean>(true);
  const [rightPanelOpen, setRightPanelOpen] = useState<boolean>(true);

  const [selectedSource, setSelectedSource] = useState<AudioSourceMode>('auto');
  const [selectedPreset, setSelectedPreset] = useState<SynthPreset>('harmonic_sweep');
  const [optimisticSource, setOptimisticSource] = useState<AudioSourceMode | null>(null);
  const [optimisticPreset, setOptimisticPreset] = useState<SynthPreset | null>(null);

  const sourceTimerRef = useRef<number | null>(null);
  const presetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (sourceTimerRef.current !== null) window.clearTimeout(sourceTimerRef.current);
      if (presetTimerRef.current !== null) window.clearTimeout(presetTimerRef.current);
    };
  }, []);

  const activeSourceMode: AudioSourceMode =
    optimisticSource ?? uiFrame?.sourceMode ?? selectedSource;
  const activeSynthPreset: SynthPreset =
    optimisticPreset ?? uiFrame?.synthPreset ?? selectedPreset;

  const isWasapiActive = uiFrame?.activeSource === 'wasapi';
  const activeSourceLabel = uiFrame
    ? isWasapiActive
      ? 'WASAPI Loopback'
      : 'Generador Sintético'
    : 'Sin Señal';

  const handleSelectSource = (mode: AudioSourceMode) => {
    setSelectedSource(mode);
    setOptimisticSource(mode);
    if (sourceTimerRef.current !== null) window.clearTimeout(sourceTimerRef.current);
    sourceTimerRef.current = window.setTimeout(() => setOptimisticSource(null), 350);
    sendCommand({ type: 'set_source', mode });
  };

  const handleSelectPreset = (preset: SynthPreset) => {
    setSelectedPreset(preset);
    setOptimisticPreset(preset);
    if (presetTimerRef.current !== null) window.clearTimeout(presetTimerRef.current);
    presetTimerRef.current = window.setTimeout(() => setOptimisticPreset(null), 350);
    sendCommand({ type: 'set_synth_preset', preset });
  };

  const peaks = uiFrame?.dominantPeaks ?? [];
  const topPeak = peaks[0] ?? null;
  const maxPeakMag = peaks.reduce((acc, p) => (p.magnitude > acc ? p.magnitude : acc), 0.001);

  return (
    <div className="lab-shell">
      {/* Top Instrumentation Header Bar */}
      <header className="lab-header">
        <div className="header-brand">
          <div className="brand-mark" aria-hidden="true">RL</div>
          <div className="brand-text">
            <h1 className="brand-title">RESONANCE LAB</h1>
            <span className="brand-subtitle">Instrumentación Acústica y Modal</span>
          </div>
        </div>

        <div className="header-telemetry">
          <div className={`status-pill status-${connectionState}`}>
            <span className="status-dot" aria-hidden="true" />
            <span className="tabular">{CONNECTION_LABELS[connectionState]}</span>
          </div>

          <div className="fps-badge tabular" title="Frecuencia de actualización recibida">
            {fps > 0 ? `${fps} FPS` : '-- FPS'}
          </div>

          <div
            className={`source-badge ${uiFrame ? (isWasapiActive ? 'is-wasapi' : 'is-synth') : ''}`}
            title={uiFrame?.deviceName || activeSourceLabel}
          >
            <span>{activeSourceLabel}</span>
          </div>
        </div>

        <div className="header-controls">
          <div className="seg-group" role="group" aria-label="Modo de fuente de audio">
            <span className="seg-label">Fuente</span>
            {SOURCE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`seg-btn ${activeSourceMode === opt.id ? 'is-active' : ''}`}
                onClick={() => handleSelectSource(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="seg-group" role="group" aria-label="Preset del generador sintético">
            <span className="seg-label">Sintético</span>
            {SYNTH_PRESET_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`seg-btn ${activeSynthPreset === opt.id ? 'is-active-amber' : ''}`}
                onClick={() => handleSelectPreset(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="panel-toggles">
            <button
              type="button"
              className={`toggle-btn ${leftPanelOpen ? 'is-open' : ''}`}
              onClick={() => setLeftPanelOpen((prev) => !prev)}
            >
              Panel Izquierdo
            </button>
            <button
              type="button"
              className={`toggle-btn ${rightPanelOpen ? 'is-open' : ''}`}
              onClick={() => setRightPanelOpen((prev) => !prev)}
            >
              Panel Derecho
            </button>
          </div>
        </div>
      </header>

      {/* Main 3-Column Laboratory Workspace */}
      <main className="lab-workspace">
        {leftPanelOpen && (
          <aside className="side-panel side-panel-left panel-scroll" aria-label="Panel de Osciloscopio y Espectro">
            <PhaseOscilloscope frameRef={frameRef} uiFrame={uiFrame} />
            <SpectrumWaterfall frameRef={frameRef} uiFrame={uiFrame} />
          </aside>
        )}

        {/* Center 3D Chladni Plate Viewport */}
        <section className="center-stage" aria-label="Simulación Modal Chladni 3D">
          <div className="stage-viewport">
            <ChladniScene frameRef={frameRef} settings={chladniSettings} />

            {/* Live Dominant Modal Peaks Pill Overlay */}
            <div className="stage-top-overlay">
              <div className="modal-pill">
                <span className="modal-pill-label">PICOS MODALES</span>
                <span className="modal-pill-sep">|</span>
                {topPeak ? (
                  <>
                    <span className="tabular text-cyan">
                      {topPeak.freq.toFixed(1)} Hz
                    </span>
                    {uiFrame?.noteName && uiFrame.noteName !== '--' && (
                      <span className="tabular text-amber">
                        {uiFrame.noteName} {uiFrame.noteCents >= 0 ? '+' : ''}
                        {Math.round(uiFrame.noteCents)}c
                      </span>
                    )}
                    {peaks.slice(0, 3).map((p, idx) => (
                      <span key={`${p.modeN}-${p.modeM}-${idx}`} className="modal-chip tabular">
                        ({p.modeN},{p.modeM}) {Math.round(p.freq)} Hz
                      </span>
                    ))}
                  </>
                ) : (
                  <span className="tabular" style={{ color: 'var(--text-muted)' }}>
                    Esperando excitación modal...
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="stage-control-dock">
            <ChladniControlBar settings={chladniSettings} onChange={setChladniSettings} />
          </div>
        </section>

        {rightPanelOpen && (
          <aside className="side-panel side-panel-right panel-scroll" aria-label="Comparador Acústico y Picos Modales">
            <AcousticComparator frameRef={frameRef} />

            {/* Live Modal Peaks Table */}
            <section className="inst-card">
              <header className="inst-card-header">
                <div className="inst-card-title-group">
                  <span className="inst-dot inst-dot-amber" aria-hidden="true" />
                  <h2 className="inst-card-title">PICOS MODALES EN VIVO</h2>
                </div>
                <span className="inst-tag inst-tag-cyan tabular">{peaks.length} MODOS</span>
              </header>

              {peaks.length > 0 ? (
                <div className="peaks-table-wrap">
                  <table className="peaks-table tabular">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>f (Hz)</th>
                        <th>Modo (n, m)</th>
                        <th className="num">Magnitud</th>
                      </tr>
                    </thead>
                    <tbody>
                      {peaks.slice(0, 8).map((peak, index) => {
                        const pct = Math.max(0, Math.min(100, (peak.magnitude / maxPeakMag) * 100));
                        return (
                          <tr key={`${peak.modeN}-${peak.modeM}-${index}`}>
                            <td style={{ color: 'var(--text-muted)' }}>{index + 1}</td>
                            <td className={index === 0 ? 'text-cyan' : ''}>{peak.freq.toFixed(1)}</td>
                            <td>
                              ({peak.modeN}, {peak.modeM})
                            </td>
                            <td className="num">
                              <div className="mag-bar-cell">
                                <div className="mag-bar-track">
                                  <div className="mag-bar-fill" style={{ width: `${pct}%` }} />
                                </div>
                                <span>{peak.magnitude.toFixed(2)}</span>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="peaks-empty">Sin picos modales activos</div>
              )}
            </section>
          </aside>
        )}
      </main>

      {/* Mandatory Discrete Footer */}
      <footer className="lab-footer">
        <div className="footer-credits">
          <span>
            <strong>Resonance Lab</strong> · Autoría: <strong>Erick Basurto Valdivieso</strong>
          </span>
          <span className="footer-sep" aria-hidden="true">|</span>
          <span>
            Desarrollado con <strong>Google Antigravity (v2.10.0) powered by Gemini 4 Neon</strong>
          </span>
        </div>
        <span className="tabular">WS 127.0.0.1:9001 · 20 Hz – 20 kHz</span>
      </footer>
    </div>
  );
}

export default App;
