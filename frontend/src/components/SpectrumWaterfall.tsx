import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { AudioFrame } from '../types/audio';

interface SpectrumWaterfallProps {
  frameRef: RefObject<AudioFrame | null>;
  uiFrame: AudioFrame | null;
}

const BAND_COUNT = 64;
const WATERFALL_DEPTH = 64;
const MIN_FREQ = 20;
const MAX_FREQ = 20000;
const LOG_MIN = Math.log10(MIN_FREQ);
const LOG_RANGE = Math.log10(MAX_FREQ) - LOG_MIN;

const FREQ_TICKS: ReadonlyArray<{ freq: number; label: string }> = [
  { freq: 20, label: '20' },
  { freq: 60, label: '60' },
  { freq: 250, label: '250' },
  { freq: 1000, label: '1k' },
  { freq: 4000, label: '4k' },
  { freq: 16000, label: '16k' },
];

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function freqToX(freq: number, left: number, width: number): number {
  const f = clamp(freq, MIN_FREQ, MAX_FREQ);
  return left + ((Math.log10(f) - LOG_MIN) / LOG_RANGE) * width;
}

function defaultBandFreq(index: number, count: number): number {
  const ratio = count > 1 ? index / (count - 1) : 0;
  return MIN_FREQ * Math.pow(MAX_FREQ / MIN_FREQ, ratio);
}

function thermalCyanRgba(val: number, alpha: number): string {
  const v = clamp(val, 0, 1);
  let r: number;
  let g: number;
  let b: number;

  if (v < 0.25) {
    const t = v / 0.25;
    r = Math.round(14 + t * (8 - 14));
    g = Math.round(36 + t * (145 - 36));
    b = Math.round(64 + t * (178 - 64));
  } else if (v < 0.58) {
    const t = (v - 0.25) / 0.33;
    r = Math.round(8 + t * (34 - 8));
    g = Math.round(145 + t * (211 - 145));
    b = Math.round(178 + t * (238 - 178));
  } else if (v < 0.82) {
    const t = (v - 0.58) / 0.24;
    r = Math.round(34 + t * (245 - 34));
    g = Math.round(211 + t * (158 - 211));
    b = Math.round(238 + t * (11 - 238));
  } else {
    const t = (v - 0.82) / 0.18;
    r = Math.round(245 + t * (254 - 245));
    g = Math.round(158 + t * (240 - 158));
    b = Math.round(11 + t * (185 - 11));
  }

  return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
}

function formatNoteCents(noteName: string, noteCents: number): string {
  if (!noteName || noteName === '--' || noteName === '-') return '--';
  const rounded = Math.round(noteCents);
  const sign = rounded >= 0 ? '+' : '';
  return `${noteName} ${sign}${rounded}c`;
}

export function SpectrumWaterfall({ frameRef, uiFrame }: SpectrumWaterfallProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const smoothBandsRef = useRef<Float32Array>(new Float32Array(BAND_COUNT));
  const peakHoldRef = useRef<Float32Array>(new Float32Array(BAND_COUNT));
  const waterfallRef = useRef<Float32Array>(new Float32Array(WATERFALL_DEPTH * BAND_COUNT));
  const headRowRef = useRef<number>(0);
  const lastFrameTsRef = useRef<number>(-1);
  const lastWaterfallPushRef = useRef<number>(0);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    let cssWidth = 300;
    let cssHeight = 290;
    let dpr = Math.min(window.devicePixelRatio || 1, 2.5);

    const resize = () => {
      const rect = container.getBoundingClientRect();
      cssWidth = Math.max(180, Math.floor(rect.width));
      cssHeight = Math.max(200, Math.floor(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      canvas.width = Math.round(cssWidth * dpr);
      canvas.height = Math.round(cssHeight * dpr);
    };

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(container);

    let rafId = 0;

    const render = () => {
      rafId = window.requestAnimationFrame(render);

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const frame = frameRef.current;
      const smooth = smoothBandsRef.current;
      const peaks = peakHoldRef.current;
      const waterfall = waterfallRef.current;

      const now = performance.now();

      if (frame && frame.bands.length > 0) {
        const len = Math.min(BAND_COUNT, frame.bands.length);
        for (let i = 0; i < BAND_COUNT; i++) {
          const target = i < len ? clamp(frame.bands[i], 0, 1) : 0;
          smooth[i] += (target - smooth[i]) * 0.42;
          if (smooth[i] >= peaks[i]) {
            peaks[i] = smooth[i];
          } else {
            peaks[i] = Math.max(smooth[i], peaks[i] - 0.0045);
          }
        }

        // Push a new 3D waterfall slice on incoming frame (rate-limited to ~30-60 Hz)
        if (frame.timestampMs !== lastFrameTsRef.current || now - lastWaterfallPushRef.current > 34) {
          lastFrameTsRef.current = frame.timestampMs;
          lastWaterfallPushRef.current = now;
          const nextRow = (headRowRef.current + WATERFALL_DEPTH - 1) % WATERFALL_DEPTH;
          const offset = nextRow * BAND_COUNT;
          for (let i = 0; i < BAND_COUNT; i++) {
            waterfall[offset + i] = smooth[i];
          }
          headRowRef.current = nextRow;
        }
      } else {
        for (let i = 0; i < BAND_COUNT; i++) {
          smooth[i] *= 0.9;
          peaks[i] = Math.max(0, peaks[i] - 0.0045);
        }
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#070b12';
      ctx.fillRect(0, 0, cssWidth, cssHeight);

      const padLeft = 10;
      const padRight = 10;
      const plotWidth = Math.max(60, cssWidth - padLeft - padRight);

      // Top section: 20 Hz - 20 kHz Spectrum
      const specTop = 10;
      const specHeight = Math.round(cssHeight * 0.37);
      const specBottom = specTop + specHeight;
      const axisY = specBottom + 14;

      // Subtle dB horizontal grid
      ctx.strokeStyle = 'rgba(26, 36, 54, 0.75)';
      ctx.lineWidth = 1;
      for (let g = 0; g <= 3; g++) {
        const gy = specTop + (specHeight * g) / 3;
        ctx.beginPath();
        ctx.moveTo(padLeft, gy);
        ctx.lineTo(padLeft + plotWidth, gy);
        ctx.stroke();
      }

      // Logarithmic frequency vertical grid & labels
      ctx.font = '500 9px "Cascadia Mono", Consolas, ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (const tick of FREQ_TICKS) {
        const tx = freqToX(tick.freq, padLeft, plotWidth);
        ctx.strokeStyle = 'rgba(26, 36, 54, 0.75)';
        ctx.beginPath();
        ctx.moveTo(tx, specTop);
        ctx.lineTo(tx, specBottom);
        ctx.stroke();

        ctx.fillStyle = 'rgba(148, 163, 184, 0.78)';
        ctx.fillText(tick.label, tx, specBottom + 7);
      }

      // Compute X coordinates from frame.bandFreqs or logarithmic fallback
      const bandFreqs = frame?.bandFreqs;
      const xCoords = new Float32Array(BAND_COUNT);
      for (let i = 0; i < BAND_COUNT; i++) {
        const freq = bandFreqs && i < bandFreqs.length && bandFreqs[i] > 0 ? bandFreqs[i] : defaultBandFreq(i, BAND_COUNT);
        xCoords[i] = freqToX(freq, padLeft, plotWidth);
      }

      // Spectrum filled area gradient
      const specFillGrad = ctx.createLinearGradient(0, specTop, 0, specBottom);
      specFillGrad.addColorStop(0, 'rgba(245, 158, 11, 0.38)');
      specFillGrad.addColorStop(0.4, 'rgba(34, 211, 238, 0.34)');
      specFillGrad.addColorStop(1, 'rgba(8, 145, 178, 0.04)');

      ctx.beginPath();
      ctx.moveTo(xCoords[0], specBottom);
      for (let i = 0; i < BAND_COUNT; i++) {
        const y = specBottom - smooth[i] * specHeight;
        ctx.lineTo(xCoords[i], y);
      }
      ctx.lineTo(xCoords[BAND_COUNT - 1], specBottom);
      ctx.closePath();
      ctx.fillStyle = specFillGrad;
      ctx.fill();

      // Spectrum main trace
      ctx.beginPath();
      for (let i = 0; i < BAND_COUNT; i++) {
        const y = specBottom - smooth[i] * specHeight;
        if (i === 0) ctx.moveTo(xCoords[i], y);
        else ctx.lineTo(xCoords[i], y);
      }
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Smooth peak-hold trace
      ctx.beginPath();
      for (let i = 0; i < BAND_COUNT; i++) {
        const y = specBottom - peaks[i] * specHeight;
        if (i === 0) ctx.moveTo(xCoords[i], y);
        else ctx.lineTo(xCoords[i], y);
      }
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
      ctx.lineWidth = 1.1;
      ctx.stroke();

      // Section divider hairline
      ctx.strokeStyle = '#1a2436';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padLeft, axisY + 2);
      ctx.lineTo(padLeft + plotWidth, axisY + 2);
      ctx.stroke();

      // Bottom section: 3D Perspective Spectral Waterfall (64 frames)
      const wfTop = axisY + 12;
      const wfBottom = cssHeight - 10;
      const wfHeight = Math.max(60, wfBottom - wfTop);
      const ridgeMaxLift = Math.min(36, wfHeight * 0.34);
      const horizonY = wfTop + ridgeMaxLift * 0.45;
      const frontY = wfBottom - 4;
      const centerX = padLeft + plotWidth * 0.5;

      // Subtle perspective side guide rails
      const backHalfW = plotWidth * 0.33;
      const frontHalfW = plotWidth * 0.5;
      ctx.strokeStyle = 'rgba(26, 36, 54, 0.7)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(centerX - backHalfW, horizonY);
      ctx.lineTo(centerX - frontHalfW, frontY);
      ctx.moveTo(centerX + backHalfW, horizonY);
      ctx.lineTo(centerX + frontHalfW, frontY);
      ctx.stroke();

      // Draw back-to-front so nearer frames cleanly occlude older ridges
      const head = headRowRef.current;
      for (let depth = WATERFALL_DEPTH - 1; depth >= 0; depth--) {
        const rowIndex = (head + depth) % WATERFALL_DEPTH;
        const rowOffset = rowIndex * BAND_COUNT;

        const t = depth / (WATERFALL_DEPTH - 1); // 0 = front (newest), 1 = back (oldest)
        const perspScale = 1 - t * 0.34;
        const baseY = frontY + (horizonY - frontY) * Math.pow(t, 0.84);
        const liftScale = ridgeMaxLift * (1 - t * 0.42);
        const depthAlpha = 0.25 + (1 - t) * 0.75;

        const leftX = centerX - plotWidth * 0.5 * perspScale;
        const rightX = centerX + plotWidth * 0.5 * perspScale;

        // Build occlusion polygon + ridge path
        ctx.beginPath();
        ctx.moveTo(leftX, baseY + 2);
        let maxRowVal = 0;
        for (let b = 0; b < BAND_COUNT; b++) {
          const normX = (xCoords[b] - padLeft) / plotWidth - 0.5;
          const px = centerX + normX * plotWidth * perspScale;
          const val = waterfall[rowOffset + b];
          if (val > maxRowVal) maxRowVal = val;
          const py = baseY - val * liftScale;
          ctx.lineTo(px, py);
        }
        ctx.lineTo(rightX, baseY + 2);
        ctx.closePath();

        // Dark occlusion fill with subtle energy glow
        ctx.fillStyle = maxRowVal > 0.45 ? 'rgba(10, 18, 30, 0.94)' : 'rgba(7, 11, 18, 0.94)';
        ctx.fill();

        // Thermal/cyan gradient stroke across the 64 bands of this depth slice
        const ridgeGrad = ctx.createLinearGradient(leftX, baseY, rightX, baseY);
        const stopCount = 8;
        for (let s = 0; s <= stopCount; s++) {
          const pos = s / stopCount;
          const bandIdx = Math.min(BAND_COUNT - 1, Math.round(pos * (BAND_COUNT - 1)));
          const val = waterfall[rowOffset + bandIdx];
          ridgeGrad.addColorStop(pos, thermalCyanRgba(val, depthAlpha));
        }

        ctx.beginPath();
        for (let b = 0; b < BAND_COUNT; b++) {
          const normX = (xCoords[b] - padLeft) / plotWidth - 0.5;
          const px = centerX + normX * plotWidth * perspScale;
          const py = baseY - waterfall[rowOffset + b] * liftScale;
          if (b === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.strokeStyle = ridgeGrad;
        ctx.lineWidth = depth === 0 ? 1.55 : t < 0.35 ? 1.15 : 0.85;
        ctx.stroke();
      }

      // Subtle label for 3D waterfall
      ctx.font = '600 9px "Cascadia Mono", Consolas, ui-monospace, monospace';
      ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText('CASCADA 3D · 64 FRAMES', padLeft + 2, axisY + 6);
    };

    rafId = window.requestAnimationFrame(render);

    return () => {
      window.cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [frameRef]);

  const peakFreqStr = uiFrame && uiFrame.peakFreq > 0 ? `${uiFrame.peakFreq.toFixed(1)} Hz` : '-- Hz';
  const noteStr = uiFrame ? formatNoteCents(uiFrame.noteName, uiFrame.noteCents) : '--';
  const centroidStr = uiFrame && uiFrame.spectralCentroid > 0 ? `${Math.round(uiFrame.spectralCentroid)} Hz` : '-- Hz';
  const rmsStr = uiFrame && Number.isFinite(uiFrame.rmsDb) ? `${uiFrame.rmsDb.toFixed(1)} dBFS` : '-∞ dBFS';

  return (
    <section className="inst-card spectrum-card">
      <header className="inst-card-header">
        <div className="inst-card-title-group">
          <span className="inst-dot inst-dot-amber" aria-hidden="true" />
          <h2 className="inst-card-title">ESPECTRO 20 Hz – 20 kHz &amp; CASCADA 3D</h2>
        </div>
        <span className="inst-tag inst-tag-cyan">64 BANDAS LOG</span>
      </header>

      <div className="telemetry-strip">
        <div className="telemetry-cell">
          <span className="telemetry-label">FRECUENCIA PICO</span>
          <span className="telemetry-value tabular text-cyan">{peakFreqStr}</span>
        </div>
        <div className="telemetry-cell">
          <span className="telemetry-label">NOTA MUSICAL</span>
          <span className="telemetry-value tabular text-amber">{noteStr}</span>
        </div>
        <div className="telemetry-cell">
          <span className="telemetry-label">CENTROIDE ESP.</span>
          <span className="telemetry-value tabular">{centroidStr}</span>
        </div>
        <div className="telemetry-cell">
          <span className="telemetry-label">RMS</span>
          <span className="telemetry-value tabular">{rmsStr}</span>
        </div>
      </div>

      <div ref={containerRef} className="spectrum-canvas-wrap">
        <canvas ref={canvasRef} className="inst-canvas" />
      </div>
    </section>
  );
}
