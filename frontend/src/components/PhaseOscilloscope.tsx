import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { AudioFrame } from '../types/audio';

interface PhaseOscilloscopeProps {
  frameRef: RefObject<AudioFrame | null>;
  uiFrame: AudioFrame | null;
}

const INV_SQRT2 = Math.SQRT1_2;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function computeStereoWidthPct(frame: AudioFrame | null): number {
  if (!frame || frame.stereoLeft.length === 0 || frame.stereoRight.length === 0) {
    return 0;
  }
  const len = Math.min(frame.stereoLeft.length, frame.stereoRight.length);
  let sumMidSq = 0;
  let sumSideSq = 0;
  for (let i = 0; i < len; i++) {
    const l = frame.stereoLeft[i];
    const r = frame.stereoRight[i];
    const m = (l + r) * 0.5;
    const s = (l - r) * 0.5;
    sumMidSq += m * m;
    sumSideSq += s * s;
  }
  const total = sumMidSq + sumSideSq;
  if (total < 1e-10) {
    return 0;
  }
  const sideRatio = Math.sqrt(sumSideSq / total);
  return clamp(Math.round(sideRatio * 141.421356), 0, 100);
}

function getPhaseLabel(corr: number, hasSignal: boolean): { text: string; tone: 'cyan' | 'amber' | 'danger' | 'muted' } {
  if (!hasSignal) return { text: 'EN ESPERA', tone: 'muted' };
  if (corr >= 0.85) return { text: 'MONO / CENTRADO', tone: 'cyan' };
  if (corr >= 0.25) return { text: 'ESTÉREO COHERENTE', tone: 'cyan' };
  if (corr >= -0.15) return { text: 'ESTÉREO AMPLIO', tone: 'amber' };
  return { text: 'DERIVA ANTIFASE', tone: 'danger' };
}

function drawGraticule(ctx: CanvasRenderingContext2D, width: number, height: number): { cx: number; cy: number; radius: number } {
  const cx = width * 0.5;
  const cy = height * 0.5;
  const radius = Math.min(width, height) * 0.42;

  ctx.save();

  // Concentric reference rings
  ctx.strokeStyle = 'rgba(26, 36, 54, 0.9)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(26, 36, 54, 0.55)';
  ctx.setLineDash([3, 4]);
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 0.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Stereo bounding diamond (L=±1, R=±1 rotated 45°)
  ctx.strokeStyle = 'rgba(34, 211, 238, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx, cy - radius);
  ctx.lineTo(cx + radius, cy);
  ctx.lineTo(cx, cy + radius);
  ctx.lineTo(cx - radius, cy);
  ctx.closePath();
  ctx.stroke();

  // M / S axes (vertical = Mono, horizontal = Side)
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
  ctx.setLineDash([2, 4]);
  ctx.beginPath();
  ctx.moveTo(cx, cy - radius * 1.06);
  ctx.lineTo(cx, cy + radius * 1.06);
  ctx.moveTo(cx - radius * 1.06, cy);
  ctx.lineTo(cx + radius * 1.06, cy);
  ctx.stroke();

  // L / R diagonal axes (-45 deg L, +45 deg R)
  const diag = radius * INV_SQRT2 * 1.04;
  ctx.strokeStyle = 'rgba(34, 211, 238, 0.22)';
  ctx.beginPath();
  ctx.moveTo(cx - diag, cy + diag);
  ctx.lineTo(cx + diag, cy - diag);
  ctx.moveTo(cx - diag, cy - diag);
  ctx.lineTo(cx + diag, cy + diag);
  ctx.stroke();
  ctx.setLineDash([]);

  // Axis labels
  ctx.font = '600 9px "Cascadia Mono", Consolas, ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
  ctx.fillText('M+', cx, cy - radius - 9);
  ctx.fillText('M-', cx, cy + radius + 9);
  ctx.fillText('S-', cx - radius - 11, cy);
  ctx.fillText('S+', cx + radius + 11, cy);

  ctx.fillStyle = 'rgba(34, 211, 238, 0.85)';
  ctx.fillText('L', cx - diag - 7, cy - diag - 6);
  ctx.fillText('R', cx + diag + 7, cy - diag - 6);

  ctx.restore();
  return { cx, cy, radius };
}

export function PhaseOscilloscope({ frameRef, uiFrame }: PhaseOscilloscopeProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const trailCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const agcGainRef = useRef<number>(1.0);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    if (!trailCanvasRef.current) {
      trailCanvasRef.current = document.createElement('canvas');
    }
    const trailCanvas = trailCanvasRef.current;

    let cssWidth = 280;
    let cssHeight = 200;
    let dpr = Math.min(window.devicePixelRatio || 1, 2.5);

    const resize = () => {
      const rect = container.getBoundingClientRect();
      cssWidth = Math.max(120, Math.floor(rect.width));
      cssHeight = Math.max(120, Math.floor(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2.5);

      canvas.width = Math.round(cssWidth * dpr);
      canvas.height = Math.round(cssHeight * dpr);
      trailCanvas.width = canvas.width;
      trailCanvas.height = canvas.height;
    };

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(container);

    let rafId = 0;

    const render = () => {
      rafId = window.requestAnimationFrame(render);

      const ctx = canvas.getContext('2d');
      const trailCtx = trailCanvas.getContext('2d');
      if (!ctx || !trailCtx) return;

      // Clear & draw background + crisp graticule on main canvas
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#070b12';
      ctx.fillRect(0, 0, cssWidth, cssHeight);

      const { cx, cy, radius } = drawGraticule(ctx, cssWidth, cssHeight);

      // Decay phosphor persistence buffer cleanly
      trailCtx.setTransform(1, 0, 0, 1, 0, 0);
      trailCtx.globalCompositeOperation = 'destination-out';
      trailCtx.fillStyle = 'rgba(0, 0, 0, 0.22)';
      trailCtx.fillRect(0, 0, trailCanvas.width, trailCanvas.height);

      trailCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      trailCtx.globalCompositeOperation = 'lighter';

      const frame = frameRef.current;
      if (frame && frame.stereoLeft.length > 1 && frame.stereoRight.length > 1) {
        const left = frame.stereoLeft;
        const right = frame.stereoRight;
        const len = Math.min(left.length, right.length);

        let peak = 0;
        for (let i = 0; i < len; i++) {
          const al = Math.abs(left[i]);
          const ar = Math.abs(right[i]);
          if (al > peak) peak = al;
          if (ar > peak) peak = ar;
        }

        // Smooth AGC so quiet signals still fill the Lissajous graticule cleanly
        const targetGain = peak > 0.015 ? clamp(0.76 / peak, 1.0, 6.0) : 1.0;
        agcGainRef.current += (targetGain - agcGainRef.current) * 0.14;
        const gain = agcGainRef.current;

        if (peak > 0.002) {
          const isAntiphase = frame.phaseCorrelation < -0.15;
          const primaryStroke = isAntiphase ? 'rgba(245, 158, 11, 0.86)' : 'rgba(34, 211, 238, 0.85)';
          const glowStroke = isAntiphase ? 'rgba(245, 158, 11, 0.24)' : 'rgba(34, 211, 238, 0.22)';

          const tracePath = (targetCtx: CanvasRenderingContext2D) => {
            targetCtx.beginPath();
            for (let i = 0; i < len; i++) {
              const l = clamp(left[i] * gain, -1.05, 1.05);
              const r = clamp(right[i] * gain, -1.05, 1.05);
              const x = cx + (r - l) * INV_SQRT2 * radius;
              const y = cy - (l + r) * INV_SQRT2 * radius;
              if (i === 0) {
                targetCtx.moveTo(x, y);
              } else {
                targetCtx.lineTo(x, y);
              }
            }
          };

          // Soft phosphor bloom pass
          trailCtx.strokeStyle = glowStroke;
          trailCtx.lineWidth = 3.2;
          trailCtx.lineJoin = 'round';
          trailCtx.lineCap = 'round';
          tracePath(trailCtx);
          trailCtx.stroke();

          // Sharp electron-beam core pass
          trailCtx.strokeStyle = primaryStroke;
          trailCtx.lineWidth = 1.25;
          tracePath(trailCtx);
          trailCtx.stroke();
        }

        // Subtle gain readout on canvas corner
        ctx.font = '500 9px "Cascadia Mono", Consolas, ui-monospace, monospace';
        ctx.fillStyle = 'rgba(148, 163, 184, 0.6)';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'top';
        ctx.fillText(`AGC ×${gain.toFixed(1)}`, cssWidth - 8, 6);
      } else {
        ctx.font = '500 10px "Cascadia Mono", Consolas, ui-monospace, monospace';
        ctx.fillStyle = 'rgba(148, 163, 184, 0.45)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('SIN SEÑAL ESTÉREO', cx, cy);
      }

      // Composite phosphor persistence onto main canvas
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(trailCanvas, 0, 0);
    };

    rafId = window.requestAnimationFrame(render);

    return () => {
      window.cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [frameRef]);

  const hasSignal = Boolean(uiFrame && uiFrame.rms > 0.001);
  const corr = uiFrame ? clamp(uiFrame.phaseCorrelation, -1, 1) : 0;
  const corrPct = ((corr + 1) * 0.5) * 100;
  const widthPct = computeStereoWidthPct(uiFrame);
  const phaseTag = getPhaseLabel(corr, hasSignal);

  return (
    <section className="inst-card phase-card">
      <header className="inst-card-header">
        <div className="inst-card-title-group">
          <span className="inst-dot inst-dot-cyan" aria-hidden="true" />
          <h2 className="inst-card-title">OSCILOSCOPIO DE FASE (X-Y)</h2>
        </div>
        <span className={`inst-tag inst-tag-${phaseTag.tone}`}>{phaseTag.text}</span>
      </header>

      <div ref={containerRef} className="phase-canvas-wrap">
        <canvas ref={canvasRef} className="inst-canvas" />
      </div>

      <div className="phase-meters">
        <div className="phase-meter-row">
          <div className="phase-meter-labels">
            <span className="meter-label">CORRELACIÓN DE FASE</span>
            <span className={`meter-value tabular ${corr < -0.15 ? 'text-amber' : 'text-cyan'}`}>
              {corr >= 0 ? `+${corr.toFixed(2)}` : corr.toFixed(2)}
            </span>
          </div>
          <div className="corr-track" role="meter" aria-valuenow={corr} aria-valuemin={-1} aria-valuemax={1} aria-label="Correlación de fase">
            <div className="corr-center-tick" />
            <div
              className="corr-fill"
              style={{
                left: corr >= 0 ? '50%' : `${corrPct}%`,
                width: `${Math.abs(corr) * 50}%`,
                background: corr < -0.15 ? 'var(--accent-amber)' : 'var(--accent-cyan)',
              }}
            />
            <div className="corr-needle" style={{ left: `${corrPct}%` }} />
          </div>
          <div className="corr-scale tabular">
            <span>-1.0</span>
            <span>0.0</span>
            <span>+1.0</span>
          </div>
        </div>

        <div className="phase-width-row">
          <span className="meter-label">ANCHO ESTÉREO</span>
          <div className="width-bar-wrap">
            <div className="width-bar-fill" style={{ width: `${widthPct}%` }} />
          </div>
          <span className="meter-value tabular">{widthPct}%</span>
        </div>
      </div>
    </section>
  );
}
