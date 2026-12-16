import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { AudioFrame, DominantPeak, TrackRecordingSummary } from '../types/audio';

interface AcousticComparatorProps {
  frameRef: RefObject<AudioFrame | null>;
}

interface SampleSnapshot {
  bassEnergy: number;
  midEnergy: number;
  trebleEnergy: number;
  rmsDb: number;
  peakDb: number;
  harmonicDensity: number;
  spectralCentroid: number;
  peakFreq: number;
  noteName: string;
  noteCents: number;
  phaseCorrelation: number;
  dominantPeaks: DominantPeak[];
}

type TrackSlot = 'A' | 'B';

const RECORD_DURATION_MS = 10_000;
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

function freqToNoteLabel(freq: number): string {
  if (!Number.isFinite(freq) || freq <= 0) return '--';
  const midi = 69 + 12 * Math.log2(freq / 440);
  const nearest = Math.round(midi);
  const cents = Math.round((midi - nearest) * 100);
  const noteIdx = ((nearest % 12) + 12) % 12;
  const octave = Math.floor(nearest / 12) - 1;
  const sign = cents >= 0 ? '+' : '';
  return `${NOTE_NAMES[noteIdx]}${octave} ${sign}${cents}c`;
}

function summarizeSamples(
  samples: SampleSnapshot[],
  label: string,
  durationSec: number
): TrackRecordingSummary {
  const count = samples.length;
  let sumBass = 0;
  let sumMid = 0;
  let sumTreble = 0;
  let sumRmsDb = 0;
  let maxPeakDb = -120;
  let sumHarmonic = 0;
  let anyHarmonicGtOne = false;
  let sumCentroid = 0;
  let sumPhase = 0;

  const freqHistogram = new Map<number, { weight: number; note: string }>();
  const modeAccum = new Map<string, { modeN: number; modeM: number; freqSum: number; magSum: number; count: number }>();

  for (const s of samples) {
    sumBass += Math.max(0, s.bassEnergy);
    sumMid += Math.max(0, s.midEnergy);
    sumTreble += Math.max(0, s.trebleEnergy);
    if (Number.isFinite(s.rmsDb)) sumRmsDb += s.rmsDb;
    if (Number.isFinite(s.peakDb) && s.peakDb > maxPeakDb) maxPeakDb = s.peakDb;
    if (s.harmonicDensity > 1.0) anyHarmonicGtOne = true;
    sumHarmonic += Math.max(0, s.harmonicDensity);
    if (Number.isFinite(s.spectralCentroid)) sumCentroid += s.spectralCentroid;
    if (Number.isFinite(s.phaseCorrelation)) sumPhase += s.phaseCorrelation;

    if (s.peakFreq > 0) {
      const bucket = Math.round(s.peakFreq);
      const weight = Math.max(0.1, 1 + (Number.isFinite(s.rmsDb) ? (s.rmsDb + 60) / 60 : 0));
      const existing = freqHistogram.get(bucket);
      const formattedNote =
        s.noteName && s.noteName !== '--'
          ? `${s.noteName} ${s.noteCents >= 0 ? '+' : ''}${Math.round(s.noteCents)}c`
          : freqToNoteLabel(s.peakFreq);

      if (existing) {
        existing.weight += weight;
      } else {
        freqHistogram.set(bucket, { weight, note: formattedNote });
      }
    }

    for (const p of s.dominantPeaks) {
      const key = `${p.modeN},${p.modeM}`;
      const existing = modeAccum.get(key);
      if (existing) {
        existing.freqSum += p.freq;
        existing.magSum += p.magnitude;
        existing.count += 1;
      } else {
        modeAccum.set(key, {
          modeN: p.modeN,
          modeM: p.modeM,
          freqSum: p.freq,
          magSum: p.magnitude,
          count: 1,
        });
      }
    }
  }

  const totalBand = sumBass + sumMid + sumTreble;
  const bassPct = totalBand > 0 ? (sumBass / totalBand) * 100 : 0;
  const midPct = totalBand > 0 ? (sumMid / totalBand) * 100 : 0;
  const treblePct = totalBand > 0 ? (sumTreble / totalBand) * 100 : 0;

  const avgRmsDb = count > 0 ? sumRmsDb / count : -120;
  const peakDb = maxPeakDb > -120 ? maxPeakDb : avgRmsDb;
  const dynamicRangeDb = Math.max(0, peakDb - avgRmsDb);

  const avgHarmonicRaw = count > 0 ? sumHarmonic / count : 0;
  const harmonicDensityPct = Math.min(
    100,
    Math.max(0, anyHarmonicGtOne ? avgHarmonicRaw : avgHarmonicRaw * 100)
  );

  const avgCentroidHz = count > 0 ? sumCentroid / count : 0;
  const avgPhaseCorrelation = count > 0 ? Math.max(-1, Math.min(1, sumPhase / count)) : 0;

  let dominantFreqHz = 0;
  let dominantNote = '--';
  let bestWeight = -1;
  for (const [freq, info] of freqHistogram.entries()) {
    if (info.weight > bestWeight) {
      bestWeight = info.weight;
      dominantFreqHz = freq;
      dominantNote = info.note;
    }
  }

  const topPeaks: DominantPeak[] = Array.from(modeAccum.values())
    .sort((a, b) => b.magSum - a.magSum)
    .slice(0, 5)
    .map((m) => ({
      freq: Number((m.freqSum / m.count).toFixed(1)),
      magnitude: Number((m.magSum / m.count).toFixed(3)),
      modeN: m.modeN,
      modeM: m.modeM,
    }));

  return {
    label: label.trim() || 'Muestra',
    durationSec: Number(durationSec.toFixed(1)),
    recordedAtIso: new Date().toISOString(),
    sampleCount: count,
    bassPct: Number(bassPct.toFixed(1)),
    midPct: Number(midPct.toFixed(1)),
    treblePct: Number(treblePct.toFixed(1)),
    avgRmsDb: Number(avgRmsDb.toFixed(1)),
    peakDb: Number(peakDb.toFixed(1)),
    dynamicRangeDb: Number(dynamicRangeDb.toFixed(1)),
    harmonicDensityPct: Number(harmonicDensityPct.toFixed(1)),
    avgCentroidHz: Math.round(avgCentroidHz),
    dominantFreqHz,
    dominantNote,
    avgPhaseCorrelation: Number(avgPhaseCorrelation.toFixed(2)),
    topPeaks,
  };
}

function formatDelta(valB: number, valA: number, unit: string, decimals = 1): string {
  const diff = valB - valA;
  const sign = diff > 0 ? '+' : '';
  return `${sign}${diff.toFixed(decimals)}${unit ? ` ${unit}` : ''}`;
}

function downloadBlob(content: string, mimeType: string, filename: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

function buildMarkdownReport(trackA: TrackRecordingSummary | null, trackB: TrackRecordingSummary | null): string {
  const lines: string[] = [
    '# Resonance Lab — Reporte Comparativo Acústico A/B',
    '',
    `Generado: ${new Date().toISOString()}`,
    '',
  ];

  if (trackA && trackB) {
    lines.push(
      `## Resumen Comparativo: ${trackA.label} vs ${trackB.label}`,
      '',
      `| Métrica | ${trackA.label} | ${trackB.label} | Δ (B − A) |`,
      '| :--- | ---: | ---: | ---: |',
      `| Duración / Muestras | ${trackA.durationSec.toFixed(1)} s (${trackA.sampleCount}) | ${trackB.durationSec.toFixed(1)} s (${trackB.sampleCount}) | — |`,
      `| Graves (20–250 Hz) | ${trackA.bassPct.toFixed(1)}% | ${trackB.bassPct.toFixed(1)}% | ${formatDelta(trackB.bassPct, trackA.bassPct, '%')} |`,
      `| Medios (250 Hz–4 kHz) | ${trackA.midPct.toFixed(1)}% | ${trackB.midPct.toFixed(1)}% | ${formatDelta(trackB.midPct, trackA.midPct, '%')} |`,
      `| Agudos (4–20 kHz) | ${trackA.treblePct.toFixed(1)}% | ${trackB.treblePct.toFixed(1)}% | ${formatDelta(trackB.treblePct, trackA.treblePct, '%')} |`,
      `| Rango Dinámico | ${trackA.dynamicRangeDb.toFixed(1)} dB | ${trackB.dynamicRangeDb.toFixed(1)} dB | ${formatDelta(trackB.dynamicRangeDb, trackA.dynamicRangeDb, 'dB')} |`,
      `| Densidad Armónica | ${trackA.harmonicDensityPct.toFixed(1)}% | ${trackB.harmonicDensityPct.toFixed(1)}% | ${formatDelta(trackB.harmonicDensityPct, trackA.harmonicDensityPct, '%')} |`,
      `| Centroide Promedio | ${trackA.avgCentroidHz} Hz | ${trackB.avgCentroidHz} Hz | ${formatDelta(trackB.avgCentroidHz, trackA.avgCentroidHz, 'Hz', 0)} |`,
      `| RMS Promedio | ${trackA.avgRmsDb.toFixed(1)} dBFS | ${trackB.avgRmsDb.toFixed(1)} dBFS | ${formatDelta(trackB.avgRmsDb, trackA.avgRmsDb, 'dB')} |`,
      `| Pico Máximo | ${trackA.peakDb.toFixed(1)} dBFS | ${trackB.peakDb.toFixed(1)} dBFS | ${formatDelta(trackB.peakDb, trackA.peakDb, 'dB')} |`,
      `| Correlación de Fase | ${trackA.avgPhaseCorrelation.toFixed(2)} | ${trackB.avgPhaseCorrelation.toFixed(2)} | ${formatDelta(trackB.avgPhaseCorrelation, trackA.avgPhaseCorrelation, '', 2)} |`,
      `| Frecuencia / Nota Dominante | ${trackA.dominantFreqHz} Hz (${trackA.dominantNote}) | ${trackB.dominantFreqHz} Hz (${trackB.dominantNote}) | ${formatDelta(trackB.dominantFreqHz, trackA.dominantFreqHz, 'Hz', 0)} |`,
      ''
    );
  }

  const appendPeaks = (track: TrackRecordingSummary | null, slot: string) => {
    if (!track) return;
    lines.push(`### Modos Dominantes — ${slot}: ${track.label}`, '');
    if (track.topPeaks.length === 0) {
      lines.push('_Sin picos modales registrados._', '');
      return;
    }
    lines.push('| Frecuencia (Hz) | Modo (n, m) | Magnitud |', '| ---: | :---: | ---: |');
    for (const p of track.topPeaks) {
      lines.push(`| ${p.freq.toFixed(1)} | (${p.modeN}, ${p.modeM}) | ${p.magnitude.toFixed(3)} |`);
    }
    lines.push('');
  };

  appendPeaks(trackA, 'Pista A');
  appendPeaks(trackB, 'Pista B');
  lines.push('---', 'Resonance Lab · Erick Basurto Valdivieso · Google Antigravity (v2.10.0) powered by Gemini 4 Neon');

  return lines.join('\n');
}

export function AcousticComparator({ frameRef }: AcousticComparatorProps) {
  const [labelA, setLabelA] = useState<string>('Pista A');
  const [labelB, setLabelB] = useState<string>('Pista B');
  const [trackA, setTrackA] = useState<TrackRecordingSummary | null>(null);
  const [trackB, setTrackB] = useState<TrackRecordingSummary | null>(null);

  const [recordingSlot, setRecordingSlot] = useState<TrackSlot | null>(null);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const rafRef = useRef<number>(0);
  const samplesRef = useRef<SampleSnapshot[]>([]);
  const startTimeRef = useRef<number>(0);
  const lastTimestampRef = useRef<number>(-1);
  const activeSlotRef = useRef<TrackSlot | null>(null);
  const labelsRef = useRef<{ A: string; B: string }>({ A: 'Pista A', B: 'Pista B' });

  useEffect(() => {
    labelsRef.current = { A: labelA, B: labelB };
  }, [labelA, labelB]);

  const finishRecording = useCallback((slot: TrackSlot, durationMs: number) => {
    window.cancelAnimationFrame(rafRef.current);
    rafRef.current = 0;
    activeSlotRef.current = null;
    setRecordingSlot(null);
    setElapsedSec(0);

    const collected = samplesRef.current;
    samplesRef.current = [];

    if (collected.length === 0) {
      setStatusMessage('No se capturaron frames durante la grabación. Verifica la conexión WebSocket.');
      return;
    }

    setStatusMessage(null);
    const label = slot === 'A' ? labelsRef.current.A : labelsRef.current.B;
    const summary = summarizeSamples(collected, label, Math.max(0.1, durationMs / 1000));
    if (slot === 'A') {
      setTrackA(summary);
    } else {
      setTrackB(summary);
    }
  }, []);

  const startRecording = useCallback(
    (slot: TrackSlot) => {
      if (activeSlotRef.current !== null) return;

      setStatusMessage(null);
      samplesRef.current = [];
      lastTimestampRef.current = -1;
      startTimeRef.current = performance.now();
      activeSlotRef.current = slot;
      setRecordingSlot(slot);
      setElapsedSec(0);

      let lastUiTick = 0;

      const step = () => {
        if (activeSlotRef.current !== slot) return;

        const now = performance.now();
        const elapsedMs = now - startTimeRef.current;
        const frame = frameRef.current;

        if (frame && frame.timestampMs !== lastTimestampRef.current) {
          lastTimestampRef.current = frame.timestampMs;
          samplesRef.current.push({
            bassEnergy: frame.bassEnergy,
            midEnergy: frame.midEnergy,
            trebleEnergy: frame.trebleEnergy,
            rmsDb: frame.rmsDb,
            peakDb: frame.peakDb,
            harmonicDensity: frame.harmonicDensity,
            spectralCentroid: frame.spectralCentroid,
            peakFreq: frame.peakFreq,
            noteName: frame.noteName,
            noteCents: frame.noteCents,
            phaseCorrelation: frame.phaseCorrelation,
            dominantPeaks: frame.dominantPeaks,
          });
        }

        if (elapsedMs >= RECORD_DURATION_MS) {
          finishRecording(slot, RECORD_DURATION_MS);
          return;
        }

        if (now - lastUiTick >= 60) {
          lastUiTick = now;
          setElapsedSec(elapsedMs / 1000);
        }

        rafRef.current = window.requestAnimationFrame(step);
      };

      rafRef.current = window.requestAnimationFrame(step);
    },
    [finishRecording, frameRef]
  );

  const stopRecordingEarly = useCallback(() => {
    const slot = activeSlotRef.current;
    if (!slot) return;
    const elapsedMs = performance.now() - startTimeRef.current;
    finishRecording(slot, elapsedMs);
  }, [finishRecording]);

  useEffect(() => {
    return () => {
      window.cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const handleExportMarkdown = () => {
    if (!trackA && !trackB) return;
    const md = buildMarkdownReport(trackA, trackB);
    downloadBlob(md, 'text/markdown;charset=utf-8', 'resonance-lab-comparativa-ab.md');
  };

  const handleExportJson = () => {
    if (!trackA && !trackB) return;
    const payload = {
      generatedAtIso: new Date().toISOString(),
      instrument: 'Resonance Lab',
      trackA,
      trackB,
      deltaBvsA:
        trackA && trackB
          ? {
              bassPct: Number((trackB.bassPct - trackA.bassPct).toFixed(1)),
              midPct: Number((trackB.midPct - trackA.midPct).toFixed(1)),
              treblePct: Number((trackB.treblePct - trackA.treblePct).toFixed(1)),
              dynamicRangeDb: Number((trackB.dynamicRangeDb - trackA.dynamicRangeDb).toFixed(1)),
              harmonicDensityPct: Number((trackB.harmonicDensityPct - trackA.harmonicDensityPct).toFixed(1)),
              avgCentroidHz: trackB.avgCentroidHz - trackA.avgCentroidHz,
              avgRmsDb: Number((trackB.avgRmsDb - trackA.avgRmsDb).toFixed(1)),
              avgPhaseCorrelation: Number((trackB.avgPhaseCorrelation - trackA.avgPhaseCorrelation).toFixed(2)),
            }
          : null,
    };
    downloadBlob(JSON.stringify(payload, null, 2), 'application/json;charset=utf-8', 'resonance-lab-comparativa-ab.json');
  };

  const progressPct = Math.min(100, (elapsedSec / 10) * 100);
  const remainingSec = Math.max(0, 10 - elapsedSec);
  const hasAnyTrack = Boolean(trackA || trackB);
  const hasBothTracks = Boolean(trackA && trackB);

  return (
    <section className="inst-card comparator-card">
      <header className="inst-card-header">
        <div className="inst-card-title-group">
          <span className="inst-dot inst-dot-cyan" aria-hidden="true" />
          <h2 className="inst-card-title">COMPARADOR ACÚSTICO A/B</h2>
        </div>
        <span className="inst-tag inst-tag-muted">MUESTREO 10.0 s</span>
      </header>

      <div className="comparator-recorders">
        {/* Track A */}
        <div className={`recorder-slot ${recordingSlot === 'A' ? 'is-recording' : ''}`}>
          <div className="recorder-row">
            <span className="slot-badge slot-a">A</span>
            <input
              type="text"
              className="slot-input"
              value={labelA}
              maxLength={28}
              aria-label="Etiqueta Pista A"
              disabled={recordingSlot === 'A'}
              onChange={(e) => setLabelA(e.target.value)}
            />
            {recordingSlot === 'A' ? (
              <button type="button" className="btn-rec btn-rec-stop" onClick={stopRecordingEarly}>
                DETENER
              </button>
            ) : (
              <button
                type="button"
                className="btn-rec"
                disabled={recordingSlot !== null}
                onClick={() => startRecording('A')}
              >
                {trackA ? 'REGRABAR' : 'GRABAR 10s'}
              </button>
            )}
          </div>
          {recordingSlot === 'A' && (
            <div className="rec-progress-wrap">
              <div className="rec-progress-bar">
                <div className="rec-progress-fill" style={{ width: `${progressPct}%` }} />
              </div>
              <span className="rec-countdown tabular">-{remainingSec.toFixed(1)} s</span>
            </div>
          )}
          {trackA && recordingSlot !== 'A' && (
            <div className="slot-meta tabular">
              <span>{trackA.sampleCount} frames</span>
              <span>{trackA.dominantFreqHz > 0 ? `${trackA.dominantFreqHz} Hz · ${trackA.dominantNote}` : '--'}</span>
            </div>
          )}
        </div>

        {/* Track B */}
        <div className={`recorder-slot ${recordingSlot === 'B' ? 'is-recording' : ''}`}>
          <div className="recorder-row">
            <span className="slot-badge slot-b">B</span>
            <input
              type="text"
              className="slot-input"
              value={labelB}
              maxLength={28}
              aria-label="Etiqueta Pista B"
              disabled={recordingSlot === 'B'}
              onChange={(e) => setLabelB(e.target.value)}
            />
            {recordingSlot === 'B' ? (
              <button type="button" className="btn-rec btn-rec-stop" onClick={stopRecordingEarly}>
                DETENER
              </button>
            ) : (
              <button
                type="button"
                className="btn-rec"
                disabled={recordingSlot !== null}
                onClick={() => startRecording('B')}
              >
                {trackB ? 'REGRABAR' : 'GRABAR 10s'}
              </button>
            )}
          </div>
          {recordingSlot === 'B' && (
            <div className="rec-progress-wrap">
              <div className="rec-progress-bar">
                <div className="rec-progress-fill rec-progress-amber" style={{ width: `${progressPct}%` }} />
              </div>
              <span className="rec-countdown tabular">-{remainingSec.toFixed(1)} s</span>
            </div>
          )}
          {trackB && recordingSlot !== 'B' && (
            <div className="slot-meta tabular">
              <span>{trackB.sampleCount} frames</span>
              <span>{trackB.dominantFreqHz > 0 ? `${trackB.dominantFreqHz} Hz · ${trackB.dominantNote}` : '--'}</span>
            </div>
          )}
        </div>
      </div>

      {statusMessage && <div className="comparator-alert">{statusMessage}</div>}

      {hasAnyTrack && (
        <div className="comparison-card">
          {/* Spectral Energy Distribution Bars */}
          <div className="dist-block">
            <div className="dist-header">
              <span>BALANCE ESPECTRAL (GRAVES / MEDIOS / AGUDOS)</span>
            </div>
            {trackA && (
              <div className="dist-row">
                <span className="dist-tag slot-a-text">A</span>
                <div className="dist-bar" title={`Graves ${trackA.bassPct}% · Medios ${trackA.midPct}% · Agudos ${trackA.treblePct}%`}>
                  <div className="dist-seg seg-bass" style={{ width: `${trackA.bassPct}%` }} />
                  <div className="dist-seg seg-mid" style={{ width: `${trackA.midPct}%` }} />
                  <div className="dist-seg seg-treble" style={{ width: `${trackA.treblePct}%` }} />
                </div>
                <span className="dist-nums tabular">
                  {Math.round(trackA.bassPct)}/{Math.round(trackA.midPct)}/{Math.round(trackA.treblePct)}%
                </span>
              </div>
            )}
            {trackB && (
              <div className="dist-row">
                <span className="dist-tag slot-b-text">B</span>
                <div className="dist-bar" title={`Graves ${trackB.bassPct}% · Medios ${trackB.midPct}% · Agudos ${trackB.treblePct}%`}>
                  <div className="dist-seg seg-bass" style={{ width: `${trackB.bassPct}%` }} />
                  <div className="dist-seg seg-mid" style={{ width: `${trackB.midPct}%` }} />
                  <div className="dist-seg seg-treble" style={{ width: `${trackB.treblePct}%` }} />
                </div>
                <span className="dist-nums tabular">
                  {Math.round(trackB.bassPct)}/{Math.round(trackB.midPct)}/{Math.round(trackB.treblePct)}%
                </span>
              </div>
            )}
            <div className="dist-legend">
              <span><i className="leg-dot seg-bass" />Graves</span>
              <span><i className="leg-dot seg-mid" />Medios</span>
              <span><i className="leg-dot seg-treble" />Agudos</span>
            </div>
          </div>

          {/* Side-by-side metrics table */}
          <div className="comp-table-wrap">
            <table className="comp-table tabular">
              <thead>
                <tr>
                  <th>MÉTRICA</th>
                  <th className="num slot-a-text">{trackA ? trackA.label : 'Pista A'}</th>
                  <th className="num slot-b-text">{trackB ? trackB.label : 'Pista B'}</th>
                  <th className="num">Δ (B−A)</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Graves / Med / Ag</td>
                  <td className="num">{trackA ? `${trackA.bassPct}/${trackA.midPct}/${trackA.treblePct}` : '--'}</td>
                  <td className="num">{trackB ? `${trackB.bassPct}/${trackB.midPct}/${trackB.treblePct}` : '--'}</td>
                  <td className="num delta-muted">
                    {hasBothTracks && trackA && trackB
                      ? `${formatDelta(trackB.bassPct, trackA.bassPct, '', 0)}%`
                      : '--'}
                  </td>
                </tr>
                <tr>
                  <td>Rango Dinámico</td>
                  <td className="num">{trackA ? `${trackA.dynamicRangeDb.toFixed(1)} dB` : '--'}</td>
                  <td className="num">{trackB ? `${trackB.dynamicRangeDb.toFixed(1)} dB` : '--'}</td>
                  <td className="num">
                    {hasBothTracks && trackA && trackB ? (
                      <DeltaBadge value={trackB.dynamicRangeDb - trackA.dynamicRangeDb} unit="dB" />
                    ) : '--'}
                  </td>
                </tr>
                <tr>
                  <td>Densidad Armónica</td>
                  <td className="num">{trackA ? `${trackA.harmonicDensityPct.toFixed(1)}%` : '--'}</td>
                  <td className="num">{trackB ? `${trackB.harmonicDensityPct.toFixed(1)}%` : '--'}</td>
                  <td className="num">
                    {hasBothTracks && trackA && trackB ? (
                      <DeltaBadge value={trackB.harmonicDensityPct - trackA.harmonicDensityPct} unit="%" />
                    ) : '--'}
                  </td>
                </tr>
                <tr>
                  <td>Centroide Prom.</td>
                  <td className="num">{trackA ? `${trackA.avgCentroidHz} Hz` : '--'}</td>
                  <td className="num">{trackB ? `${trackB.avgCentroidHz} Hz` : '--'}</td>
                  <td className="num">
                    {hasBothTracks && trackA && trackB ? (
                      <DeltaBadge value={trackB.avgCentroidHz - trackA.avgCentroidHz} unit="Hz" decimals={0} />
                    ) : '--'}
                  </td>
                </tr>
                <tr>
                  <td>RMS Promedio</td>
                  <td className="num">{trackA ? `${trackA.avgRmsDb.toFixed(1)} dB` : '--'}</td>
                  <td className="num">{trackB ? `${trackB.avgRmsDb.toFixed(1)} dB` : '--'}</td>
                  <td className="num">
                    {hasBothTracks && trackA && trackB ? (
                      <DeltaBadge value={trackB.avgRmsDb - trackA.avgRmsDb} unit="dB" />
                    ) : '--'}
                  </td>
                </tr>
                <tr>
                  <td>Correlación Fase</td>
                  <td className="num">{trackA ? trackA.avgPhaseCorrelation.toFixed(2) : '--'}</td>
                  <td className="num">{trackB ? trackB.avgPhaseCorrelation.toFixed(2) : '--'}</td>
                  <td className="num">
                    {hasBothTracks && trackA && trackB ? (
                      <DeltaBadge value={trackB.avgPhaseCorrelation - trackA.avgPhaseCorrelation} unit="" decimals={2} />
                    ) : '--'}
                  </td>
                </tr>
                <tr>
                  <td>Nota Dominante</td>
                  <td className="num">{trackA ? trackA.dominantNote : '--'}</td>
                  <td className="num">{trackB ? trackB.dominantNote : '--'}</td>
                  <td className="num delta-muted">
                    {hasBothTracks && trackA && trackB
                      ? formatDelta(trackB.dominantFreqHz, trackA.dominantFreqHz, 'Hz', 0)
                      : '--'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="export-actions">
            <button type="button" className="btn-export" onClick={handleExportMarkdown}>
              EXPORTAR .MD
            </button>
            <button type="button" className="btn-export" onClick={handleExportJson}>
              EXPORTAR .JSON
            </button>
          </div>
        </div>
      )}

      {!hasAnyTrack && recordingSlot === null && (
        <div className="comparator-empty">
          Graba dos muestras de 10.0 s (Pista A y Pista B) para comparar balance espectral, dinámica, densidad armónica y modos dominantes.
        </div>
      )}
    </section>
  );
}

function DeltaBadge({ value, unit, decimals = 1 }: { value: number; unit: string; decimals?: number }) {
  const sign = value > 0 ? '+' : '';
  const cls = Math.abs(value) < 0.05 ? 'delta-muted' : value > 0 ? 'text-cyan' : 'text-amber';
  return (
    <span className={cls}>
      {sign}
      {value.toFixed(decimals)}
      {unit ? ` ${unit}` : ''}
    </span>
  );
}
