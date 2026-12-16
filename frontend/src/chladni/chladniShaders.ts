import * as THREE from 'three';

export const PARTICLE_VERTEX_SHADER = /* glsl */ `
  attribute float aEnergy;

  uniform float uPixelRatio;
  uniform float uPointSize;
  uniform float uTime;
  uniform float uDriveEnergy;

  varying float vEnergy;

  void main() {
    float energy = clamp(aEnergy, 0.0, 1.0);
    vEnergy = energy;

    float phase = position.x * 13.7 + position.y * 17.3 + uTime * 26.0;
    float shimmer = energy * (0.008 + 0.024 * clamp(uDriveEnergy, 0.0, 1.0)) * (0.5 + 0.5 * sin(phase));
    vec3 displaced = vec3(position.x, position.y, position.z + shimmer);

    vec4 mvPosition = modelViewMatrix * vec4(displaced, 1.0);
    float dist = max(-mvPosition.z, 0.6);
    float sizeBoost = mix(0.9, 1.45, energy);
    gl_PointSize = clamp((uPointSize * sizeBoost * uPixelRatio) / dist, 1.5, 22.0);
    gl_Position = projectionMatrix * mvPosition;
  }
`;

export const PARTICLE_FRAGMENT_SHADER = /* glsl */ `
  uniform float uPalette;

  varying float vEnergy;

  vec3 getPaletteColor(float paletteIdx, float energy) {
    float e = clamp(energy, 0.0, 1.0);

    if (paletteIdx < 0.5) {
      // 0: Térmica (ámbar -> oro -> blanco incandescente)
      vec3 cRest = vec3(0.86, 0.63, 0.28);
      vec3 cMid = vec3(1.0, 0.72, 0.18);
      vec3 cHigh = vec3(1.0, 0.96, 0.84);
      return e < 0.5
        ? mix(cRest, cMid, e * 2.0)
        : mix(cMid, cHigh, (e - 0.5) * 2.0);
    }

    if (paletteIdx < 1.5) {
      // 1: Espectral (cian -> violeta -> magenta claro)
      vec3 cRest = vec3(0.22, 0.78, 0.96);
      vec3 cMid = vec3(0.66, 0.35, 0.96);
      vec3 cHigh = vec3(0.98, 0.74, 0.96);
      return e < 0.5
        ? mix(cRest, cMid, e * 2.0)
        : mix(cMid, cHigh, (e - 0.5) * 2.0);
    }

    if (paletteIdx < 2.5) {
      // 2: Fósforo (esmeralda -> lima -> fósforo brillante)
      vec3 cRest = vec3(0.12, 0.78, 0.56);
      vec3 cMid = vec3(0.56, 0.88, 0.22);
      vec3 cHigh = vec3(0.94, 1.0, 0.82);
      return e < 0.5
        ? mix(cRest, cMid, e * 2.0)
        : mix(cMid, cHigh, (e - 0.5) * 2.0);
    }

    // 3: Cobalto (azul cobalto -> celeste -> hielo)
    vec3 cRest = vec3(0.26, 0.54, 0.96);
    vec3 cMid = vec3(0.32, 0.78, 0.98);
    vec3 cHigh = vec3(0.90, 0.97, 1.0);
    return e < 0.5
      ? mix(cRest, cMid, e * 2.0)
      : mix(cMid, cHigh, (e - 0.5) * 2.0);
  }

  void main() {
    vec2 uv = gl_PointCoord - vec2(0.5);
    float r2 = dot(uv, uv);
    if (r2 > 0.25) {
      discard;
    }

    float dist = sqrt(r2) * 2.0;
    float core = exp(-dist * dist * 13.5);
    float halo = smoothstep(1.0, 0.14, dist) * 0.55;
    float alpha = smoothstep(1.0, 0.18, dist) * mix(0.62, 0.96, core);

    vec3 baseColor = getPaletteColor(uPalette, vEnergy);
    vec3 crystalColor = mix(baseColor, vec3(1.0), core * (0.28 + 0.48 * vEnergy));
    vec3 finalColor = crystalColor * (0.85 + 0.35 * halo);

    gl_FragColor = vec4(finalColor, alpha);
  }
`;

export const PLATE_VERTEX_SHADER = /* glsl */ `
  uniform float uPlateRadius;

  varying vec2 vNormPos;
  varying vec3 vViewPos;

  void main() {
    vNormPos = position.xy / max(uPlateRadius, 0.001);
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewPos = mvPos.xyz;
    gl_Position = projectionMatrix * mvPos;
  }
`;

export const PLATE_FRAGMENT_SHADER = /* glsl */ `
  #define PI 3.14159265359

  uniform vec2 uMode1;
  uniform vec2 uMode2;
  uniform vec2 uModeWeights;
  uniform float uGeometry;
  uniform float uDriveEnergy;
  uniform float uPalette;
  uniform float uTime;

  varying vec2 vNormPos;
  varying vec3 vViewPos;

  vec3 getFieldAccent(float paletteIdx) {
    if (paletteIdx < 0.5) return vec3(0.96, 0.64, 0.18);
    if (paletteIdx < 1.5) return vec3(0.20, 0.82, 0.94);
    if (paletteIdx < 2.5) return vec3(0.24, 0.88, 0.58);
    return vec3(0.36, 0.64, 0.98);
  }

  float besselJ(int m, float x) {
    if (x > 8.0) {
      float fm = float(m);
      float chi = x - fm * 1.57079632679 - 0.78539816339;
      float corr = (4.0 * fm * fm - 1.0) / (8.0 * x);
      return sqrt(0.63661977236 / x) * (cos(chi) - corr * sin(chi));
    }

    float halfX = 0.5 * x;
    float term = 1.0;
    for (int j = 1; j <= 6; j++) {
      if (j > m) break;
      term *= halfX / float(j);
    }

    float sum = term;
    float negX2 = -halfX * halfX;
    for (int k = 1; k <= 16; k++) {
      term *= negX2 / (float(k) * float(k + m));
      sum += term;
      if (abs(term) < 1e-5) break;
    }
    return sum;
  }

  float evalSquareMode(vec2 p, vec2 mode) {
    float n = mode.x;
    float m = mode.y;
    return cos(n * PI * p.x) * cos(m * PI * p.y) - cos(m * PI * p.x) * cos(n * PI * p.y);
  }

  float evalCircularMode(float r, float theta, vec2 mode) {
    int m = int(clamp(floor(mode.y + 0.5), 0.0, 6.0));
    float n = max(1.0, mode.x);
    float fm = float(m);
    float beta = (n + 0.5 * fm - 0.25) * PI;
    float alpha = beta - (4.0 * fm * fm - 1.0) / (8.0 * max(beta, 1.0));
    return besselJ(m, alpha * r) * cos(fm * theta);
  }

  void main() {
    vec2 p = vNormPos;
    float r = length(p);

    if (uGeometry >= 0.5 && r > 1.0) {
      discard;
    }

    // Dark anodized scientific metal base + subtle directional brushed micro-grain
    float grain = sin(p.x * 280.0 + sin(p.y * 24.0) * 0.6) * 0.0025
                + sin(p.y * 190.0) * 0.0015;
    float centerVignette = smoothstep(1.35, 0.0, r);
    vec3 baseMetal = mix(vec3(0.026, 0.031, 0.041), vec3(0.046, 0.053, 0.068), centerVignette) + grain;

    // Subtle studio grazing highlight
    vec3 viewDir = normalize(-vViewPos);
    float grazing = pow(1.0 - max(viewDir.z, 0.0), 2.4);
    baseMetal += vec3(0.024, 0.030, 0.042) * grazing;

    // Engraved scientific calibration grid
    float gridMask = 0.0;
    float rimMask = 0.0;

    if (uGeometry < 0.5) {
      vec2 gridUv = abs(fract(p * 4.0 - 0.5) - 0.5) / max(fwidth(p * 4.0), vec2(0.001));
      float minorLine = 1.0 - min(min(gridUv.x, gridUv.y), 1.0);
      vec2 axisDist = abs(p) / max(fwidth(p), vec2(0.001));
      float axisLine = 1.0 - min(min(axisDist.x, axisDist.y), 1.0);
      gridMask = minorLine * 0.045 + axisLine * 0.065;

      float boxEdge = max(abs(p.x), abs(p.y));
      rimMask = smoothstep(0.968, 0.996, boxEdge) * (1.0 - smoothstep(0.996, 1.004, boxEdge));
    } else {
      float ringPos = r * 4.0;
      float ringDist = abs(fract(ringPos - 0.5) - 0.5) / max(fwidth(ringPos), 0.001);
      float ringLine = 1.0 - min(ringDist, 1.0);

      float theta = atan(p.y, p.x);
      float spokeCoord = (theta / PI) * 6.0;
      float spokeDist = abs(fract(spokeCoord - 0.5) - 0.5) / max(fwidth(spokeCoord), 0.002);
      float spokeLine = (1.0 - min(spokeDist, 1.0)) * smoothstep(0.08, 0.22, r);
      gridMask = ringLine * 0.045 + spokeLine * 0.035;

      rimMask = smoothstep(0.968, 0.996, r) * (1.0 - smoothstep(0.996, 1.004, r));
    }

    vec3 gridColor = vec3(0.32, 0.42, 0.55) * gridMask;

    // Standing-wave resonant field visualization beneath the sand
    float phi1 = 0.0;
    float phi2 = 0.0;
    if (uGeometry < 0.5) {
      phi1 = evalSquareMode(p, uMode1);
      phi2 = evalSquareMode(p, uMode2);
    } else {
      float theta = atan(p.y, p.x);
      phi1 = evalCircularMode(r, theta, uMode1);
      phi2 = evalCircularMode(r, theta, uMode2);
    }

    float field = uModeWeights.x * phi1 + uModeWeights.y * phi2;
    float antinode = smoothstep(0.15, 1.15, abs(field));
    float nodalContour = smoothstep(0.06, 0.0, abs(field));
    float drive = clamp(uDriveEnergy, 0.0, 1.0);

    vec3 accent = getFieldAccent(uPalette);
    float pulse = 0.92 + 0.08 * sin(uTime * 4.0);
    vec3 fieldGlow = accent * (antinode * (0.025 + 0.11 * drive) * pulse);
    vec3 nodalTint = accent * (nodalContour * (0.015 + 0.035 * drive));

    // Rim metallic bevel highlight
    vec3 rimColor = mix(vec3(0.24, 0.29, 0.36), accent, 0.18 + 0.15 * drive) * rimMask * 0.72;

    vec3 finalColor = baseMetal + gridColor + fieldGlow + nodalTint + rimColor;
    gl_FragColor = vec4(finalColor, 1.0);
  }
`;

export function createParticleMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: PARTICLE_VERTEX_SHADER,
    fragmentShader: PARTICLE_FRAGMENT_SHADER,
    uniforms: {
      uPixelRatio: { value: 1 },
      uPointSize: { value: 12.5 },
      uTime: { value: 0 },
      uPalette: { value: 0 },
      uDriveEnergy: { value: 0.1 },
    },
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.NormalBlending,
  });
}

export function createPlateMaterial(plateRadius: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: PLATE_VERTEX_SHADER,
    fragmentShader: PLATE_FRAGMENT_SHADER,
    uniforms: {
      uMode1: { value: new THREE.Vector2(3, 5) },
      uMode2: { value: new THREE.Vector2(2, 6) },
      uModeWeights: { value: new THREE.Vector2(0.72, 0.28) },
      uGeometry: { value: 0 },
      uDriveEnergy: { value: 0.1 },
      uPalette: { value: 0 },
      uTime: { value: 0 },
      uPlateRadius: { value: plateRadius },
    },
  });
}
