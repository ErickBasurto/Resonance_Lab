import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type {
  AudioFrame,
  ChladniSettings,
  PlateGeometry,
} from '../types/audio';
import { CHLADNI_PRESETS, getPaletteShaderIndex } from './chladniPresets';
import { createParticleMaterial, createPlateMaterial } from './chladniShaders';

interface ChladniSceneProps {
  frameRef: RefObject<AudioFrame | null>;
  settings: ChladniSettings;
}

const PARTICLE_COUNT = 40000;
const PLATE_RADIUS = 2.4;
const BOUNDARY_LIMIT = 0.985;
const PI = Math.PI;

// Zeros alpha_{m,n} of Bessel functions J_m(x) for m = 0..6, n = 1..5
const BESSEL_ZEROS: readonly (readonly number[])[] = [
  [2.4048256, 5.5200781, 8.6537279, 11.7915344, 14.9309177],
  [3.831706, 7.0155867, 10.1734681, 13.3236919, 16.4706301],
  [5.1356223, 8.4172441, 11.6198412, 14.7959518, 17.9598195],
  [6.3801619, 9.7610231, 13.0152007, 16.2234662, 19.4094152],
  [7.5883424, 11.0647095, 14.3725367, 17.615966, 20.826933],
  [8.7714838, 12.3386042, 15.7001741, 18.9801339, 22.2177999],
  [9.9361095, 13.5892902, 17.0038197, 20.3207892, 23.5860844],
];

const BESSEL_MAX_ORDER = 7; // J_0..J_7 (J_7 needed for J_6' = 0.5 * (J_5 - J_7))
const BESSEL_X_MAX = 26.0;
const BESSEL_STEPS = 520;
const BESSEL_INV_DX = BESSEL_STEPS / BESSEL_X_MAX;

const BESSEL_LUT: Float32Array[] = (() => {
  const tables: Float32Array[] = [];
  for (let m = 0; m <= BESSEL_MAX_ORDER; m++) {
    tables.push(new Float32Array(BESSEL_STEPS + 1));
  }

  // Miller's downward recurrence for stable IEEE-754 Bessel evaluation
  const maxTerm = 64;
  const work = new Float64Array(maxTerm + 2);

  tables[0][0] = 1.0;
  for (let m = 1; m <= BESSEL_MAX_ORDER; m++) {
    tables[m][0] = 0.0;
  }

  for (let i = 1; i <= BESSEL_STEPS; i++) {
    const x = (i / BESSEL_STEPS) * BESSEL_X_MAX;
    const topM = Math.min(maxTerm, Math.max(36, Math.ceil(x) + 26));
    work[topM + 1] = 0.0;
    work[topM] = 1e-30;

    for (let k = topM; k >= 1; k--) {
      work[k - 1] = ((2 * k) / x) * work[k] - work[k + 1];
    }

    let norm = work[0];
    for (let k = 2; k <= topM; k += 2) {
      norm += 2.0 * work[k];
    }

    const invNorm = norm !== 0 ? 1.0 / norm : 0.0;
    for (let m = 0; m <= BESSEL_MAX_ORDER; m++) {
      tables[m][i] = work[m] * invNorm;
    }
  }

  return tables;
})();

function sampleBessel(m: number, x: number): number {
  const clampedX = x <= 0 ? 0 : x >= BESSEL_X_MAX ? BESSEL_X_MAX : x;
  const scaled = clampedX * BESSEL_INV_DX;
  const idx = scaled | 0;
  const frac = scaled - idx;
  const row = BESSEL_LUT[m];
  const nextIdx = idx < BESSEL_STEPS ? idx + 1 : BESSEL_STEPS;
  return row[idx] + (row[nextIdx] - row[idx]) * frac;
}

function sampleBesselDeriv(m: number, x: number): number {
  if (m === 0) {
    return -sampleBessel(1, x);
  }
  return 0.5 * (sampleBessel(m - 1, x) - sampleBessel(m + 1, x));
}

function getCircularAlpha(m: number, nFloat: number): number {
  const zeros = BESSEL_ZEROS[m];
  const clampedN = nFloat < 1 ? 1 : nFloat > 5 ? 5 : nFloat;
  const idx0 = Math.min(3, Math.floor(clampedN) - 1);
  const frac = clampedN - (idx0 + 1);
  return zeros[idx0] + (zeros[idx0 + 1] - zeros[idx0]) * frac;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function sanitizeModePair(
  rawN: number,
  rawM: number,
  offset: number,
  out: Float32Array,
  idx: number,
): void {
  const n = Math.max(1, Math.min(9, Math.round(rawN) || 2));
  let m = Math.max(1, Math.min(9, Math.round(rawM) || 3));
  if (n === m) {
    m = n < 9 ? n + 1 : n - 1;
    if (m === n) {
      m = ((n + offset) % 8) + 1;
    }
  }
  out[idx] = n;
  out[idx + 1] = m;
}

interface SceneRuntime {
  scatterParticles: (geometry: PlateGeometry, burst: boolean) => void;
  setGeometry: (geometry: PlateGeometry) => void;
  setPalette: (paletteIndex: number) => void;
  setCameraPreset: (preset: 'orbit' | 'top') => void;
}

export function ChladniScene({ frameRef, settings }: ChladniSceneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const settingsRef = useRef<ChladniSettings>(settings);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const runtimeRef = useRef<SceneRuntime | null>(null);
  const scatterInitRef = useRef<number>(settings.scatterNonce);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const initialSettings = settingsRef.current;
    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);
    const initialPixelRatio = Math.min(window.devicePixelRatio || 1, 2);

    // Scene & Renderer
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#06080d');
    scene.fog = new THREE.FogExp2('#06080d', 0.042);

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 60);
    if (initialSettings.cameraPreset === 'top') {
      camera.fov = 26;
      camera.position.set(0, 10.8, 0.02);
    } else {
      camera.fov = 42;
      camera.position.set(0, 4.35, 4.85);
    }
    camera.updateProjectionMatrix();

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(initialPixelRatio);
    renderer.setSize(width, height, false);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.075;
    controls.minDistance = 3.2;
    controls.maxDistance = 14.5;
    controls.minPolarAngle = 0.02;
    controls.maxPolarAngle = Math.PI * 0.58;
    controls.target.set(0, -0.1, 0);
    controls.update();

    // Lighting for anodized aluminum plate rim & copper/cyan exciter pedestal
    const ambientLight = new THREE.AmbientLight(0xdbeafe, 0.45);
    scene.add(ambientLight);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
    keyLight.position.set(4.5, 7.2, 4.2);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.58);
    rimLight.position.set(-5.0, 3.6, -4.5);
    scene.add(rimLight);

    const exciterLight = new THREE.PointLight(0x22d3ee, 0.95, 5.5);
    exciterLight.position.set(0, -0.55, 1.35);
    scene.add(exciterLight);

    // Acoustic Plate Group (rotated -90deg around X so local XY is plate surface and +Z is vertical bounce)
    const plateGroup = new THREE.Group();
    plateGroup.rotation.x = -Math.PI / 2;
    scene.add(plateGroup);

    const plateMaterial = createPlateMaterial(PLATE_RADIUS);
    plateMaterial.uniforms.uGeometry.value =
      initialSettings.geometry === 'circular' ? 1 : 0;
    plateMaterial.uniforms.uPalette.value = getPaletteShaderIndex(
      initialSettings.palette,
    );

    const rimMaterial = new THREE.MeshStandardMaterial({
      color: 0x1a202c,
      metalness: 0.82,
      roughness: 0.3,
    });

    const squarePlateGeo = new THREE.PlaneGeometry(
      PLATE_RADIUS * 2,
      PLATE_RADIUS * 2,
      1,
      1,
    );
    const squarePlateMesh = new THREE.Mesh(squarePlateGeo, plateMaterial);
    plateGroup.add(squarePlateMesh);

    const squareRimGeo = new THREE.BoxGeometry(
      PLATE_RADIUS * 2 + 0.08,
      PLATE_RADIUS * 2 + 0.08,
      0.056,
    );
    const squareRimMesh = new THREE.Mesh(squareRimGeo, rimMaterial);
    squareRimMesh.position.z = -0.029;
    plateGroup.add(squareRimMesh);

    const circlePlateGeo = new THREE.CircleGeometry(PLATE_RADIUS, 96);
    const circlePlateMesh = new THREE.Mesh(circlePlateGeo, plateMaterial);
    plateGroup.add(circlePlateMesh);

    const circleRimGeo = new THREE.CylinderGeometry(
      PLATE_RADIUS + 0.04,
      PLATE_RADIUS + 0.04,
      0.056,
      96,
    );
    circleRimGeo.rotateX(Math.PI / 2);
    const circleRimMesh = new THREE.Mesh(circleRimGeo, rimMaterial);
    circleRimMesh.position.z = -0.029;
    plateGroup.add(circleRimMesh);

    const syncPlateMeshes = (geometry: PlateGeometry) => {
      const isSquare = geometry === 'square';
      squarePlateMesh.visible = isSquare;
      squareRimMesh.visible = isSquare;
      circlePlateMesh.visible = !isSquare;
      circleRimMesh.visible = !isSquare;
      plateMaterial.uniforms.uGeometry.value = isSquare ? 0 : 1;
    };
    syncPlateMeshes(initialSettings.geometry);

    // 3D Mechanical Acoustic Exciter / Pedestal beneath plate
    const pedestalGroup = new THREE.Group();
    scene.add(pedestalGroup);

    const steelMat = new THREE.MeshStandardMaterial({
      color: 0x8b95a8,
      metalness: 0.88,
      roughness: 0.24,
    });
    const anodizedMat = new THREE.MeshStandardMaterial({
      color: 0x141923,
      metalness: 0.72,
      roughness: 0.36,
    });
    const copperMat = new THREE.MeshStandardMaterial({
      color: 0xc87533,
      metalness: 0.88,
      roughness: 0.22,
    });
    const resonatorRingMat = new THREE.MeshStandardMaterial({
      color: 0x0e7490,
      emissive: 0x22d3ee,
      emissiveIntensity: 0.75,
      metalness: 0.5,
      roughness: 0.25,
    });

    const spindle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.14, 0.36, 32),
      steelMat,
    );
    spindle.position.y = -0.18;
    pedestalGroup.add(spindle);

    const upperCollar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.36, 0.43, 0.16, 40),
      anodizedMat,
    );
    upperCollar.position.y = -0.38;
    pedestalGroup.add(upperCollar);

    const copperRingGeo = new THREE.TorusGeometry(0.45, 0.032, 16, 64);
    copperRingGeo.rotateX(Math.PI / 2);
    const copperRing = new THREE.Mesh(copperRingGeo, copperMat);
    copperRing.position.y = -0.42;
    pedestalGroup.add(copperRing);

    const cyanRingGeo = new THREE.TorusGeometry(0.51, 0.015, 12, 64);
    cyanRingGeo.rotateX(Math.PI / 2);
    const cyanRing = new THREE.Mesh(cyanRingGeo, resonatorRingMat);
    cyanRing.position.y = -0.49;
    pedestalGroup.add(cyanRing);

    const exciterBody = new THREE.Mesh(
      new THREE.CylinderGeometry(0.68, 0.74, 0.68, 48),
      anodizedMat,
    );
    exciterBody.position.y = -0.82;
    pedestalGroup.add(exciterBody);

    const copperBand = new THREE.Mesh(
      new THREE.CylinderGeometry(0.7, 0.7, 0.13, 48),
      copperMat,
    );
    copperBand.position.y = -0.78;
    pedestalGroup.add(copperBand);

    const basePlinth = new THREE.Mesh(
      new THREE.CylinderGeometry(0.95, 1.06, 0.18, 48),
      anodizedMat,
    );
    basePlinth.position.y = -1.25;
    pedestalGroup.add(basePlinth);

    const labFloorGrid = new THREE.PolarGridHelper(
      3.4,
      12,
      6,
      64,
      0x1e293b,
      0x111827,
    );
    labFloorGrid.position.y = -1.34;
    scene.add(labFloorGrid);

    // Pre-allocated Particle Buffers (zero per-frame heap allocations)
    const normPos = new Float32Array(PARTICLE_COUNT * 2);
    const vel = new Float32Array(PARTICLE_COUNT * 2);
    const positions = new Float32Array(PARTICLE_COUNT * 3);
    const energies = new Float32Array(PARTICLE_COUNT);

    let rngState = 0x9e3779b9;
    const nextRand = (): number => {
      rngState ^= rngState << 13;
      rngState ^= rngState >>> 17;
      rngState ^= rngState << 5;
      return (rngState >>> 0) / 4294967296;
    };

    const scatterParticles = (geometry: PlateGeometry, burst: boolean) => {
      const isCircular = geometry === 'circular';
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        let nx: number;
        let ny: number;
        if (isCircular) {
          const rad = 0.96 * Math.sqrt(nextRand());
          const ang = nextRand() * PI * 2;
          nx = rad * Math.cos(ang);
          ny = rad * Math.sin(ang);
        } else {
          nx = (nextRand() * 2 - 1) * 0.96;
          ny = (nextRand() * 2 - 1) * 0.96;
        }

        const p2 = i * 2;
        normPos[p2] = nx;
        normPos[p2 + 1] = ny;

        if (burst) {
          const len = Math.hypot(nx, ny) || 1;
          const speed = 0.45 + nextRand() * 0.95;
          vel[p2] = (nx / len) * speed + (nextRand() - 0.5) * 0.45;
          vel[p2 + 1] = (ny / len) * speed + (nextRand() - 0.5) * 0.45;
          energies[i] = 0.7 + nextRand() * 0.3;
        } else {
          vel[p2] = 0;
          vel[p2 + 1] = 0;
          energies[i] = 0.15;
        }

        const p3 = i * 3;
        positions[p3] = nx * PLATE_RADIUS;
        positions[p3 + 1] = ny * PLATE_RADIUS;
        positions[p3 + 2] = burst ? 0.03 + nextRand() * 0.09 : 0.012;
      }
    };

    const clampSquareToCircle = () => {
      const maxR2 = BOUNDARY_LIMIT * BOUNDARY_LIMIT;
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const p2 = i * 2;
        const x = normPos[p2];
        const y = normPos[p2 + 1];
        if (x * x + y * y > maxR2) {
          const rad = 0.95 * Math.sqrt(nextRand());
          const ang = nextRand() * PI * 2;
          const nx = rad * Math.cos(ang);
          const ny = rad * Math.sin(ang);
          normPos[p2] = nx;
          normPos[p2 + 1] = ny;
          vel[p2] *= 0.25;
          vel[p2 + 1] *= 0.25;
          const p3 = i * 3;
          positions[p3] = nx * PLATE_RADIUS;
          positions[p3 + 1] = ny * PLATE_RADIUS;
        }
      }
    };

    scatterParticles(initialSettings.geometry, false);

    const particleGeo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(positions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const energyAttr = new THREE.BufferAttribute(energies, 1);
    energyAttr.setUsage(THREE.DynamicDrawUsage);

    particleGeo.setAttribute('position', posAttr);
    particleGeo.setAttribute('aEnergy', energyAttr);
    particleGeo.boundingSphere = new THREE.Sphere(
      new THREE.Vector3(0, 0, 0),
      PLATE_RADIUS * 1.65,
    );

    const particleMaterial = createParticleMaterial();
    particleMaterial.uniforms.uPixelRatio.value = initialPixelRatio;
    particleMaterial.uniforms.uPointSize.value = clamp(
      height * 0.017,
      8.5,
      15.5,
    );
    particleMaterial.uniforms.uPalette.value = getPaletteShaderIndex(
      initialSettings.palette,
    );

    const particlesPoints = new THREE.Points(particleGeo, particleMaterial);
    particlesPoints.frustumCulled = false;
    plateGroup.add(particlesPoints);

    // Camera animation state (zero allocations in loop)
    let camAnimActive = false;
    const camStartPos = new THREE.Vector3();
    const camEndPos = new THREE.Vector3();
    const camStartTarget = new THREE.Vector3();
    const camEndTarget = new THREE.Vector3();
    let camStartFov = camera.fov;
    let camEndFov = camera.fov;
    let camAnimProgress = 1;

    const cancelCamAnim = () => {
      camAnimActive = false;
    };
    controls.addEventListener('start', cancelCamAnim);

    const startCameraTransition = (preset: 'orbit' | 'top') => {
      camStartPos.copy(camera.position);
      camStartTarget.copy(controls.target);
      camStartFov = camera.fov;
      if (preset === 'top') {
        camEndPos.set(0, 10.8, 0.02);
        camEndTarget.set(0, 0, 0);
        camEndFov = 26;
      } else {
        camEndPos.set(0, 4.35, 4.85);
        camEndTarget.set(0, -0.1, 0);
        camEndFov = 42;
      }
      camAnimProgress = 0;
      camAnimActive = true;
    };

    const paletteColors: readonly number[] = [
      0xf59e0b, 0x22d3ee, 0x34d399, 0x60a5fa,
    ];

    const applyPaletteTint = (paletteIdx: number) => {
      particleMaterial.uniforms.uPalette.value = paletteIdx;
      plateMaterial.uniforms.uPalette.value = paletteIdx;
      const hex = paletteColors[paletteIdx] ?? 0x22d3ee;
      resonatorRingMat.emissive.setHex(hex);
      exciterLight.color.setHex(hex);
    };
    applyPaletteTint(getPaletteShaderIndex(initialSettings.palette));

    runtimeRef.current = {
      scatterParticles: (geometry: PlateGeometry, burst: boolean) => {
        scatterParticles(geometry, burst);
        posAttr.needsUpdate = true;
        energyAttr.needsUpdate = true;
      },
      setGeometry: (geometry: PlateGeometry) => {
        syncPlateMeshes(geometry);
        if (geometry === 'circular') {
          clampSquareToCircle();
          posAttr.needsUpdate = true;
        }
      },
      setPalette: applyPaletteTint,
      setCameraPreset: startCameraTransition,
    };

    // ResizeObserver for responsive full-bleed canvas
    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const nextW = Math.max(Math.round(entry.contentRect.width), 1);
      const nextH = Math.max(Math.round(entry.contentRect.height), 1);
      const pr = Math.min(window.devicePixelRatio || 1, 2);

      camera.aspect = nextW / nextH;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(pr);
      renderer.setSize(nextW, nextH, false);
      particleMaterial.uniforms.uPixelRatio.value = pr;
      particleMaterial.uniforms.uPointSize.value = clamp(
        nextH * 0.017,
        8.5,
        15.5,
      );
    });
    resizeObserver.observe(container);

    // Pre-allocated mode interpolation scalars & scratch array
    const targetModes = new Float32Array(6); // [n1, m1, n2, m2, n3, m3]
    let curN1 = 3.0;
    let curM1 = 5.0;
    let curN2 = 2.0;
    let curM2 = 6.0;
    let curN3 = 4.0;
    let curM3 = 7.0;
    let curW1 = 0.72;
    let curW2 = 0.2;
    let curW3 = 0.08;
    let curRms = 0.08;

    let lastTimeMs = performance.now();
    let elapsedSec = 0;
    let rafId = 0;

    const animate = (nowMs: number) => {
      rafId = requestAnimationFrame(animate);

      const dt = Math.min((nowMs - lastTimeMs) * 0.001, 0.05);
      lastTimeMs = nowMs;
      elapsedSec += dt;

      const curSettings = settingsRef.current;
      const presetCfg = CHLADNI_PRESETS[curSettings.preset];
      const isCircular = curSettings.geometry === 'circular';

      // Smooth camera preset transition
      if (camAnimActive) {
        camAnimProgress = Math.min(1, camAnimProgress + dt * 2.6);
        const eased =
          1 - (1 - camAnimProgress) * (1 - camAnimProgress) * (1 - camAnimProgress);
        camera.position.lerpVectors(camStartPos, camEndPos, eased);
        controls.target.lerpVectors(camStartTarget, camEndTarget, eased);
        camera.fov = camStartFov + (camEndFov - camStartFov) * eased;
        camera.updateProjectionMatrix();
        if (camAnimProgress >= 1) {
          camAnimActive = false;
        }
      }
      controls.update();

      // Read latest AudioFrame without allocating
      const frame = frameRef.current;
      const peaks = frame?.dominantPeaks;
      let targetRms = 0.08;
      let targetW1 = presetCfg.primaryWeight;
      let targetW2 = presetCfg.secondaryWeight;
      let targetW3 = presetCfg.tertiaryWeight;

      if (frame && peaks && peaks.length > 0 && frame.rms > 0.002) {
        targetRms = clamp(frame.rms * 1.45, 0.04, 1.0);
        const p0 = peaks[0];
        sanitizeModePair(p0.modeN, p0.modeM, 2, targetModes, 0);

        if (peaks.length > 1) {
          const p1 = peaks[1];
          sanitizeModePair(p1.modeN, p1.modeM, 3, targetModes, 2);
        } else {
          sanitizeModePair(
            targetModes[0] + 1,
            targetModes[1] + 2,
            3,
            targetModes,
            2,
          );
        }

        if (peaks.length > 2) {
          const p2 = peaks[2];
          sanitizeModePair(p2.modeN, p2.modeM, 4, targetModes, 4);
        } else {
          sanitizeModePair(
            targetModes[2] + 2,
            targetModes[3] + 1,
            4,
            targetModes,
            4,
          );
        }

        const mag0 = Math.max(0.05, p0.magnitude);
        const mag1 = peaks.length > 1 ? Math.max(0.02, peaks[1].magnitude) : mag0 * 0.35;
        const mag2 = peaks.length > 2 ? Math.max(0.01, peaks[2].magnitude) : mag0 * 0.15;
        const rawW1 = mag0 * presetCfg.primaryWeight;
        const rawW2 = mag1 * presetCfg.secondaryWeight;
        const rawW3 = mag2 * presetCfg.tertiaryWeight;
        const wSum = rawW1 + rawW2 + rawW3 || 1;
        targetW1 = rawW1 / wSum;
        targetW2 = rawW2 / wSum;
        targetW3 = rawW3 / wSum;
      } else {
        // Gentle idle resonance drift when disconnected or silent
        const idlePhase = Math.floor(elapsedSec * 0.18) % 3;
        if (idlePhase === 0) {
          targetModes[0] = 3;
          targetModes[1] = 5;
          targetModes[2] = 2;
          targetModes[3] = 6;
          targetModes[4] = 4;
          targetModes[5] = 7;
        } else if (idlePhase === 1) {
          targetModes[0] = 2;
          targetModes[1] = 7;
          targetModes[2] = 3;
          targetModes[3] = 6;
          targetModes[4] = 5;
          targetModes[5] = 8;
        } else {
          targetModes[0] = 4;
          targetModes[1] = 5;
          targetModes[2] = 2;
          targetModes[3] = 5;
          targetModes[4] = 3;
          targetModes[5] = 8;
        }
        targetRms = 0.08 + 0.02 * Math.sin(elapsedSec * 1.4);
      }

      const modeAlpha = 1 - Math.exp(-presetCfg.modeSmoothRate * dt);
      curN1 += (targetModes[0] - curN1) * modeAlpha;
      curM1 += (targetModes[1] - curM1) * modeAlpha;
      curN2 += (targetModes[2] - curN2) * modeAlpha;
      curM2 += (targetModes[3] - curM2) * modeAlpha;
      curN3 += (targetModes[4] - curN3) * modeAlpha;
      curM3 += (targetModes[5] - curM3) * modeAlpha;

      curW1 += (targetW1 - curW1) * modeAlpha;
      curW2 += (targetW2 - curW2) * modeAlpha;
      curW3 += (targetW3 - curW3) * modeAlpha;
      curRms += (targetRms - curRms) * (1 - Math.exp(-10.0 * dt));

      const sensitivity = curSettings.sensitivity;
      const dampFactor = Math.pow(clamp(curSettings.damping, 0.55, 0.97), dt * 60);
      const driveEnergy = clamp(curRms * sensitivity * presetCfg.agitationScale, 0.03, 1.5);

      // Update shaders
      particleMaterial.uniforms.uTime.value = elapsedSec;
      particleMaterial.uniforms.uDriveEnergy.value = clamp(driveEnergy, 0, 1);

      plateMaterial.uniforms.uTime.value = elapsedSec;
      plateMaterial.uniforms.uDriveEnergy.value = clamp(driveEnergy, 0, 1);
      plateMaterial.uniforms.uModeWeights.value.set(curW1, curW2);

      resonatorRingMat.emissiveIntensity = 0.45 + clamp(driveEnergy, 0, 1) * 0.95;

      // Precompute mode parameters for the 40,000-particle loop
      if (!isCircular) {
        plateMaterial.uniforms.uMode1.value.set(curN1, curM1);
        plateMaterial.uniforms.uMode2.value.set(curN2, curM2);

        const kN1 = curN1 * PI;
        const kM1 = curM1 * PI;
        const kN2 = curN2 * PI;
        const kM2 = curM2 * PI;
        const kN3 = curN3 * PI;
        const kM3 = curM3 * PI;

        const freqNorm =
          1 / (1 + 0.08 * (curN1 + curM1 + curN2 + curM2) * 0.5);
        const forceGain =
          presetCfg.gradientGain *
          freqNorm *
          (0.45 + driveEnergy * 1.45) *
          dt *
          2.2;
        const jitterGain =
          sensitivity *
          presetCfg.agitationScale *
          (0.035 + curRms * 0.62) *
          dt *
          18.0;
        const bounceGain = 0.035 + curRms * 0.13 * sensitivity;
        const energyScale = (0.3 + curRms * 1.45) * sensitivity;

        for (let i = 0; i < PARTICLE_COUNT; i++) {
          const p2 = i * 2;
          let x = normPos[p2];
          let y = normPos[p2 + 1];

          // Mode 1
          const cn1x = Math.cos(kN1 * x);
          const sn1x = Math.sin(kN1 * x);
          const cm1y = Math.cos(kM1 * y);
          const sm1y = Math.sin(kM1 * y);
          const cm1x = Math.cos(kM1 * x);
          const sm1x = Math.sin(kM1 * x);
          const cn1y = Math.cos(kN1 * y);
          const sn1y = Math.sin(kN1 * y);

          const phi1 = cn1x * cm1y - cm1x * cn1y;
          const dPhi1Dx = -kN1 * sn1x * cm1y + kM1 * sm1x * cn1y;
          const dPhi1Dy = -kM1 * cn1x * sm1y + kN1 * cm1x * sn1y;

          // Mode 2
          const cn2x = Math.cos(kN2 * x);
          const sn2x = Math.sin(kN2 * x);
          const cm2y = Math.cos(kM2 * y);
          const sm2y = Math.sin(kM2 * y);
          const cm2x = Math.cos(kM2 * x);
          const sm2x = Math.sin(kM2 * x);
          const cn2y = Math.cos(kN2 * y);
          const sn2y = Math.sin(kN2 * y);

          const phi2 = cn2x * cm2y - cm2x * cn2y;
          const dPhi2Dx = -kN2 * sn2x * cm2y + kM2 * sm2x * cn2y;
          const dPhi2Dy = -kM2 * cn2x * sm2y + kN2 * cm2x * sn2y;

          // Mode 3
          const cn3x = Math.cos(kN3 * x);
          const sn3x = Math.sin(kN3 * x);
          const cm3y = Math.cos(kM3 * y);
          const sm3y = Math.sin(kM3 * y);
          const cm3x = Math.cos(kM3 * x);
          const sm3x = Math.sin(kM3 * x);
          const cn3y = Math.cos(kN3 * y);
          const sn3y = Math.sin(kN3 * y);

          const phi3 = cn3x * cm3y - cm3x * cn3y;
          const dPhi3Dx = -kN3 * sn3x * cm3y + kM3 * sm3x * cn3y;
          const dPhi3Dy = -kM3 * cn3x * sm3y + kN3 * cm3x * sn3y;

          const phi = curW1 * phi1 + curW2 * phi2 + curW3 * phi3;
          const dPhiDx = curW1 * dPhi1Dx + curW2 * dPhi2Dx + curW3 * dPhi3Dx;
          const dPhiDy = curW1 * dPhi1Dy + curW2 * dPhi2Dy + curW3 * dPhi3Dy;

          // Gradient of 0.5 * Phi^2 drives particles toward Phi = 0
          let fx = -phi * dPhiDx * forceGain;
          let fy = -phi * dPhiDy * forceGain;
          const fMag = Math.hypot(fx, fy);
          if (fMag > 0.16) {
            const scale = 0.16 / fMag;
            fx *= scale;
            fy *= scale;
          }

          const absPhi = phi < 0 ? -phi : phi;
          const amp = absPhi > 1.4 ? 1.4 : absPhi;
          const jx = (nextRand() * 2 - 1) * amp * jitterGain;
          const jy = (nextRand() * 2 - 1) * amp * jitterGain;

          let vx = (vel[p2] + fx + jx) * dampFactor;
          let vy = (vel[p2 + 1] + fy + jy) * dampFactor;

          x += vx * dt;
          y += vy * dt;

          if (x < -BOUNDARY_LIMIT) {
            x = -BOUNDARY_LIMIT;
            vx = Math.abs(vx) * 0.45;
          } else if (x > BOUNDARY_LIMIT) {
            x = BOUNDARY_LIMIT;
            vx = -Math.abs(vx) * 0.45;
          }

          if (y < -BOUNDARY_LIMIT) {
            y = -BOUNDARY_LIMIT;
            vy = Math.abs(vy) * 0.45;
          } else if (y > BOUNDARY_LIMIT) {
            y = BOUNDARY_LIMIT;
            vy = -Math.abs(vy) * 0.45;
          }

          normPos[p2] = x;
          normPos[p2 + 1] = y;
          vel[p2] = vx;
          vel[p2 + 1] = vy;

          const targetEnergy = clamp(amp * energyScale, 0, 1);
          const smoothedEnergy =
            energies[i] + (targetEnergy - energies[i]) * 0.25;
          energies[i] = smoothedEnergy;

          const p3 = i * 3;
          positions[p3] = x * PLATE_RADIUS;
          positions[p3 + 1] = y * PLATE_RADIUS;
          positions[p3 + 2] = 0.012 + smoothedEnergy * bounceGain * nextRand();
        }
      } else {
        // Circular geometry: exact precomputed Bessel J_m(alpha_{m,n} * r) * cos(m * theta)
        const cm1 = Math.max(0, Math.min(6, Math.round(curM1) - 1));
        const cn1 = clamp(curN1, 1, 5);
        const cm2 = Math.max(0, Math.min(6, Math.round(curM2) - 1));
        const cn2 = clamp(curN2, 1, 5);
        const cm3 = Math.max(0, Math.min(6, Math.round(curM3) - 1));
        const cn3 = clamp(curN3, 1, 5);

        plateMaterial.uniforms.uMode1.value.set(cn1, cm1);
        plateMaterial.uniforms.uMode2.value.set(cn2, cm2);

        const alpha1 = getCircularAlpha(cm1, cn1);
        const alpha2 = getCircularAlpha(cm2, cn2);
        const alpha3 = getCircularAlpha(cm3, cn3);

        const freqNorm = 1 / (1 + 0.07 * (alpha1 + alpha2) * 0.5);
        const forceGain =
          presetCfg.gradientGain *
          freqNorm *
          (0.65 + driveEnergy * 1.65) *
          dt *
          2.6;
        const jitterGain =
          sensitivity *
          presetCfg.agitationScale *
          (0.035 + curRms * 0.58) *
          dt *
          17.5;
        const bounceGain = 0.035 + curRms * 0.13 * sensitivity;
        const energyScale = (0.35 + curRms * 1.55) * sensitivity;
        const maxR2 = BOUNDARY_LIMIT * BOUNDARY_LIMIT;

        for (let i = 0; i < PARTICLE_COUNT; i++) {
          const p2 = i * 2;
          let x = normPos[p2];
          let y = normPos[p2 + 1];

          const r = Math.hypot(x, y);
          const safeR = r > 1e-4 ? r : 1e-4;
          const cosT = x / safeR;
          const sinT = y / safeR;
          const theta = Math.atan2(y, x);

          // Mode 1
          const u1 = alpha1 * r;
          const j1 = sampleBessel(cm1, u1);
          const dj1 = sampleBesselDeriv(cm1, u1);
          const cosM1 = Math.cos(cm1 * theta);
          const sinM1 = Math.sin(cm1 * theta);
          const phi1 = j1 * cosM1;
          const dPhi1Dr = alpha1 * dj1 * cosM1;
          const dPhi1DtOverR =
            cm1 === 0
              ? 0
              : r > 1e-3
                ? (-cm1 * j1 * sinM1) / r
                : cm1 === 1
                  ? -0.5 * alpha1 * sinM1
                  : 0;
          const dPhi1Dx = dPhi1Dr * cosT - dPhi1DtOverR * sinT;
          const dPhi1Dy = dPhi1Dr * sinT + dPhi1DtOverR * cosT;

          // Mode 2
          const u2 = alpha2 * r;
          const j2 = sampleBessel(cm2, u2);
          const dj2 = sampleBesselDeriv(cm2, u2);
          const cosM2 = Math.cos(cm2 * theta);
          const sinM2 = Math.sin(cm2 * theta);
          const phi2 = j2 * cosM2;
          const dPhi2Dr = alpha2 * dj2 * cosM2;
          const dPhi2DtOverR =
            cm2 === 0
              ? 0
              : r > 1e-3
                ? (-cm2 * j2 * sinM2) / r
                : cm2 === 1
                  ? -0.5 * alpha2 * sinM2
                  : 0;
          const dPhi2Dx = dPhi2Dr * cosT - dPhi2DtOverR * sinT;
          const dPhi2Dy = dPhi2Dr * sinT + dPhi2DtOverR * cosT;

          // Mode 3
          const u3 = alpha3 * r;
          const j3 = sampleBessel(cm3, u3);
          const dj3 = sampleBesselDeriv(cm3, u3);
          const cosM3 = Math.cos(cm3 * theta);
          const sinM3 = Math.sin(cm3 * theta);
          const phi3 = j3 * cosM3;
          const dPhi3Dr = alpha3 * dj3 * cosM3;
          const dPhi3DtOverR =
            cm3 === 0
              ? 0
              : r > 1e-3
                ? (-cm3 * j3 * sinM3) / r
                : cm3 === 1
                  ? -0.5 * alpha3 * sinM3
                  : 0;
          const dPhi3Dx = dPhi3Dr * cosT - dPhi3DtOverR * sinT;
          const dPhi3Dy = dPhi3Dr * sinT + dPhi3DtOverR * cosT;

          const phi = curW1 * phi1 + curW2 * phi2 + curW3 * phi3;
          const dPhiDx = curW1 * dPhi1Dx + curW2 * dPhi2Dx + curW3 * dPhi3Dx;
          const dPhiDy = curW1 * dPhi1Dy + curW2 * dPhi2Dy + curW3 * dPhi3Dy;

          let fx = -phi * dPhiDx * forceGain;
          let fy = -phi * dPhiDy * forceGain;
          const fMag = Math.hypot(fx, fy);
          if (fMag > 0.16) {
            const scale = 0.16 / fMag;
            fx *= scale;
            fy *= scale;
          }

          const absPhi = phi < 0 ? -phi : phi;
          const amp = absPhi > 1.2 ? 1.2 : absPhi;
          const jx = (nextRand() * 2 - 1) * amp * jitterGain;
          const jy = (nextRand() * 2 - 1) * amp * jitterGain;

          let vx = (vel[p2] + fx + jx) * dampFactor;
          let vy = (vel[p2 + 1] + fy + jy) * dampFactor;

          x += vx * dt;
          y += vy * dt;

          const r2 = x * x + y * y;
          if (r2 > maxR2) {
            const rCur = Math.sqrt(r2);
            const nx = x / rCur;
            const ny = y / rCur;
            x = nx * BOUNDARY_LIMIT;
            y = ny * BOUNDARY_LIMIT;
            const vDotN = vx * nx + vy * ny;
            if (vDotN > 0) {
              vx -= 1.45 * vDotN * nx;
              vy -= 1.45 * vDotN * ny;
            }
          }

          normPos[p2] = x;
          normPos[p2 + 1] = y;
          vel[p2] = vx;
          vel[p2 + 1] = vy;

          const targetEnergy = clamp(amp * energyScale, 0, 1);
          const smoothedEnergy =
            energies[i] + (targetEnergy - energies[i]) * 0.25;
          energies[i] = smoothedEnergy;

          const p3 = i * 3;
          positions[p3] = x * PLATE_RADIUS;
          positions[p3 + 1] = y * PLATE_RADIUS;
          positions[p3 + 2] = 0.012 + smoothedEnergy * bounceGain * nextRand();
        }
      }

      posAttr.needsUpdate = true;
      energyAttr.needsUpdate = true;

      renderer.render(scene, camera);
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      controls.removeEventListener('start', cancelCamAnim);
      controls.dispose();
      runtimeRef.current = null;

      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Points) {
          obj.geometry.dispose();
          if (Array.isArray(obj.material)) {
            for (let i = 0; i < obj.material.length; i++) {
              obj.material[i].dispose();
            }
          } else {
            obj.material.dispose();
          }
        }
      });

      labFloorGrid.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [frameRef]);

  useEffect(() => {
    runtimeRef.current?.setGeometry(settings.geometry);
  }, [settings.geometry]);

  useEffect(() => {
    runtimeRef.current?.setPalette(getPaletteShaderIndex(settings.palette));
  }, [settings.palette]);

  useEffect(() => {
    runtimeRef.current?.setCameraPreset(settings.cameraPreset);
  }, [settings.cameraPreset]);

  useEffect(() => {
    if (settings.scatterNonce === scatterInitRef.current) return;
    scatterInitRef.current = settings.scatterNonce;
    runtimeRef.current?.scatterParticles(settingsRef.current.geometry, true);
  }, [settings.scatterNonce]);

  return (
    <div
      ref={containerRef}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        minHeight: '320px',
        overflow: 'hidden',
        background: '#06080d',
      }}
    />
  );
}
