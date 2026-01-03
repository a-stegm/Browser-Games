// background.js - Enhanced Earth rendering (more realistic surface colors/textures)
//
// This version keeps the rendering stack that fixed:
// - edge artifacts / clipping leaks
// - lights-only-on-night-side
// - no “illumination band” inversion
// - no atmosphere gap (rim underlay + inner limb scatter + atmo starts inside r)
//
// Main upgrade here: MUCH more Earth-like albedo (oceans/land/biomes) + richer
// procedural texture variation (shelves, deserts, forests, tundra, mountains).

import { R_E } from "./physics.js";
import { worldToScreen } from "./render.js";

// ============================================================
// Internal State / Assets
// ============================================================
let _skyW = 0, _skyH = 0;
let _stars = null;

// Earth texture caching
let _earthCanvas = null;
let _cloudCanvas = null;
let _nightCanvas = null;
let _textureSize = 0;

// Offscreen buffer for city lights (masked to night side)
let _lightsCanvas = null;
let _lightsCtx = null;
let _lightsSize = 0;

// Sun direction in inertial space (radians)
const SUN_ANGLE_INERTIAL = Math.PI * 0.25;
const TAU = Math.PI * 2;

// ============================================================
// Small Utilities
// ============================================================
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpColor(c1, c2, t) {
  return {
    r: lerp(c1.r, c2.r, t),
    g: lerp(c1.g, c2.g, t),
    b: lerp(c1.b, c2.b, t)
  };
}

function mulColor(c, k) {
  return { r: c.r * k, g: c.g * k, b: c.b * k };
}

function addColor(c, dr, dg, db) {
  return { r: c.r + dr, g: c.g + dg, b: c.b + db };
}

// ============================================================
// Seeded Random
// ============================================================
function mulberry32(seed) {
  let t = seed >>> 0;
  return function () {
    t += 0x6D2B79F5;
    let x = t;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

// ============================================================
// Star Field
// ============================================================
function ensureSkyAssets(cam) {
  if (_stars && cam.w === _skyW && cam.h === _skyH) return;

  _skyW = cam.w;
  _skyH = cam.h;

  const rng = mulberry32(0xC0FFEE ^ (_skyW * 73856093) ^ (_skyH * 19349663));
  const base = Math.floor((_skyW * _skyH) / 2200);
  const n = Math.max(650, Math.min(1800, base));
  const maxR = Math.hypot(_skyW, _skyH) * 0.70;

  _stars = new Array(n);
  for (let i = 0; i < n; i++) {
    _stars[i] = {
      theta: 2 * Math.PI * rng(),
      rad: maxR * Math.sqrt(rng()),
      alpha: 0.2 + 0.8 * Math.pow(rng(), 2.0),
      size: rng() < 0.1 ? 2 : 1
    };
  }
}

function earthDirectionInCamera(ship, cam) {
  const dx = -ship.r.x;
  const dy = -ship.r.y;
  const d = Math.hypot(dx, dy) || 1.0;
  const ux = dx / d;
  const uy = dy / d;
  return {
    x: cam.c * ux - cam.s * uy,
    y: cam.s * ux + cam.c * uy
  };
}

function drawStars(ctx, cam, ship) {
  if (!_stars) return;

  const R0 = Math.min(cam.w, cam.h) * 0.35;
  const e = earthDirectionInCamera(ship, cam);
  const cx = cam.cx + e.x * R0;
  const cy = cam.cy + e.y * R0;

  ctx.save();
  for (const s of _stars) {
    const a = s.theta + cam.rot;
    const x = cx + Math.cos(a) * s.rad;
    const y = cy + Math.sin(a) * s.rad;

    if (x < -2 || x > cam.w + 2 || y < -2 || y > cam.h + 2) continue;

    ctx.fillStyle = `rgba(255, 255, 255, ${s.alpha.toFixed(2)})`;
    ctx.fillRect(Math.round(x), Math.round(y), s.size, s.size);
  }
  ctx.restore();
}

// ============================================================
// Noise
// ============================================================
function hash(x, y, seed) {
  const n = Math.sin(x * 127.1 + y * 311.7 + seed * 113.5) * 43758.5453;
  return n - Math.floor(n);
}

function smoothNoise(x, y, seed) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;

  const sx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const sy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);

  const v00 = hash(x0, y0, seed);
  const v10 = hash(x0 + 1, y0, seed);
  const v01 = hash(x0, y0 + 1, seed);
  const v11 = hash(x0 + 1, y0 + 1, seed);

  return v00 * (1 - sx) * (1 - sy) +
    v10 * sx * (1 - sy) +
    v01 * (1 - sx) * sy +
    v11 * sx * sy;
}

function fbm(x, y, seed, octaves = 5) {
  let value = 0, amplitude = 0.5, frequency = 1, max = 0;
  for (let i = 0; i < octaves; i++) {
    value += smoothNoise(x * frequency, y * frequency, seed + i * 100) * amplitude;
    max += amplitude;
    amplitude *= 0.5;
    frequency *= 2.03;
  }
  return value / max;
}

function warpedFbm(x, y, seed, octaves = 5) {
  const warp1x = fbm(x, y, seed + 50, 3) * 0.9;
  const warp1y = fbm(x, y, seed + 150, 3) * 0.9;

  const warp2x = fbm(x + warp1x, y + warp1y, seed + 250, 3) * 0.5;
  const warp2y = fbm(x + warp1x, y + warp1y, seed + 350, 3) * 0.5;

  return fbm(x + warp1x + warp2x, y + warp1y + warp2y, seed, octaves);
}

function ridgedNoise(x, y, seed, octaves = 4) {
  let value = 0, amplitude = 0.5, frequency = 1, max = 0;
  for (let i = 0; i < octaves; i++) {
    let n = smoothNoise(x * frequency, y * frequency, seed + i * 100);
    n = 1 - Math.abs(n * 2 - 1);
    n = n * n;
    value += n * amplitude;
    max += amplitude;
    amplitude *= 0.55;
    frequency *= 2.0;
  }
  return value / max;
}

// ============================================================
// Earth Texture Generation (realistic-ish tones + biomes)
// ============================================================
function generateEarthTextures(targetRadiusPx) {
  const size = Math.min(
    512,
    Math.max(128, Math.pow(2, Math.ceil(Math.log2(targetRadiusPx * 2))))
  );

  if (_earthCanvas && _textureSize === size) return;
  _textureSize = size;

  const cx = size / 2;
  const cy = size / 2;
  const radius = (size / 2) - 1;

  // Small edge AA just for cloud/lights softness (surface stays opaque)
  const aaPx = 1.8;

  // --- Earth Surface ---
  _earthCanvas = document.createElement("canvas");
  _earthCanvas.width = size;
  _earthCanvas.height = size;
  const ectx = _earthCanvas.getContext("2d", { willReadFrequently: true });

  const imgData = ectx.createImageData(size, size);
  const data = imgData.data;

  // Ocean palette (more realistic, less saturated)
  const oceanDeep = { r: 2, g: 10, b: 30 };
  const oceanMid = { r: 6, g: 35, b: 85 };
  const oceanShallow = { r: 18, g: 85, b: 125 };
  const oceanCoast = { r: 35, g: 130, b: 150 };

  // Land palette (Earth-like tones)
  const beach = { r: 196, g: 184, b: 140 };
  const dryGrass = { r: 132, g: 144, b: 88 };
  const grass = { r: 78, g: 118, b: 72 };
  const forest = { r: 44, g: 92, b: 54 };
  const rainforest = { r: 25, g: 75, b: 45 };
  const scrub = { r: 108, g: 122, b: 78 };
  const desertSand = { r: 198, g: 181, b: 123 };
  const desertRock = { r: 170, g: 155, b: 108 };
  const tundra = { r: 126, g: 134, b: 110 };
  const rock = { r: 120, g: 115, b: 108 };
  const mountainRock = { r: 135, g: 128, b: 120 };
  const snow = { r: 245, g: 248, b: 252 };
  const ice = { r: 214, g: 235, b: 246 };

  // Controls: land/ocean ratio and biome shaping
  const seaLevel = 0.50; // slightly higher -> more ocean, more Earth-like at this procedural scale

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const dx = px - cx;
      const dy = py - cy;
      const dist = Math.hypot(dx, dy);
      const idx = (py * size + px) * 4;

      if (dist > radius) {
        data[idx + 0] = 0;
        data[idx + 1] = 0;
        data[idx + 2] = 0;
        data[idx + 3] = 0;
        continue;
      }

      // Sphere normal
      const nx = dx / radius;
      const ny = dy / radius;
      const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));

      // Spherical coords derived from disk projection (good enough for a globe albedo)
      const lon = Math.atan2(nx, nz);
      const lat = Math.asin(ny);

      // Noise domain coordinates (keep continuous, Earth-ish scale)
      // U/V roughly in [-1..1]
      const U = lon / Math.PI;
      const V = lat / (Math.PI / 2);

      // --- Macro geography ---
      // "continentalness" (0..1)
      const cont = warpedFbm(U * 1.10, V * 1.05, 42, 6);

      // Add some additional macro variation so landmasses look less blobby
      const plates = fbm(U * 0.55 + 3.1, V * 0.55 - 1.7, 1337, 4);
      const macro = clamp(cont * 0.82 + plates * 0.18, 0, 1);

      // Elevation relative to sea level
      const h = macro;
      const aboveSea = (h - seaLevel) / (1 - seaLevel); // can be <0 in ocean

      // --- Climate fields ---
      // Temperature: mostly latitude, with noise, and cooler at high elevation
      const lat01 = 1 - Math.abs(lat) / (Math.PI / 2); // 1 at equator -> 0 at poles
      const tempNoise = fbm(U * 1.6 + 20.0, V * 1.6 - 10.0, 9001, 4);
      let temperature = clamp(
        lat01 * 0.92 + tempNoise * 0.18 - Math.max(0, aboveSea) * 0.35,
        0, 1
      );

      // Moisture: global noise + a weak latitude dependence (wetter tropics)
      const moistNoise = warpedFbm(U * 1.8 - 5.0, V * 1.8 + 7.0, 8888, 5);
      let moisture = clamp(moistNoise * 0.75 + lat01 * 0.20, 0, 1);

      // Terrain detail
      const detail = fbm(U * 7.0, V * 7.0, 789, 5); // 0..1
      const micro = fbm(U * 14.0 + 0.3, V * 14.0 - 0.2, 31337, 4); // 0..1
      const ridges = ridgedNoise(U * 3.6, V * 3.6, 321, 5); // 0..1

      // Slight albedo variance to prevent flat fills (centered near 0)
      const albedoVar = (fbm(U * 10.0 + 11.0, V * 10.0 - 17.0, 2468, 4) - 0.5);

      let color;

      // ======================================================
      // OCEAN
      // ======================================================
      if (h < seaLevel) {
        const depth = clamp((seaLevel - h) / seaLevel, 0, 1);

        // Continental shelf emphasis near coasts:
        // shelf factor ~1 near coast (shallow), ~0 deep ocean
        const shelf = 1 - smoothstep(0.08, 0.40, depth);

        // Base ocean by depth
        if (depth > 0.70) {
          color = lerpColor(oceanMid, oceanDeep, (depth - 0.70) / 0.30);
        } else if (depth > 0.30) {
          color = lerpColor(oceanShallow, oceanMid, (depth - 0.30) / 0.40);
        } else {
          color = lerpColor(oceanCoast, oceanShallow, depth / 0.30);
        }

        // Add subtle current/bloom color variation
        const current = (detail - 0.5) * 18;
        const bloom = (micro - 0.5) * 10;

        // Cooler oceans towards poles, slightly greener shelves
        const polarCool = (1 - lat01) * 0.20;
        color.b += 18 * polarCool;
        color.g += 6 * polarCool;

        // Shelf tint (a bit greener/turquoise)
        color.g += shelf * 10;
        color.b += shelf * 6;

        color = addColor(color, bloom, current, -bloom * 0.5);

        // A tiny “wave” sparkle in the albedo (not specular, just texture)
        const wave = (fbm(U * 24.0, V * 24.0, 555, 3) - 0.5) * 8;
        color = addColor(color, wave, wave, wave * 1.2);

        // Gentle limb darkening baked (kept mild)
        const limb = 0.70 + 0.30 * Math.pow(nz, 0.35);
        color = mulColor(color, limb);
      }
      // ======================================================
      // LAND
      // ======================================================
      else {
        const elev = clamp(aboveSea, 0, 1);

        // Coastline/beach blend
        const coast = 1 - smoothstep(0.02, 0.08, elev); // 1 near coast

        // Mountain/rock mask
        const mountain = smoothstep(0.55, 0.92, elev) * smoothstep(0.35, 0.85, ridges);

        // Snow/ice:
        // - strong at cold temps
        // - also at very high elevation
        const snowByTemp = smoothstep(0.42, 0.18, temperature);
        const snowByElev = smoothstep(0.78, 0.95, elev);
        const snowAmt = clamp(Math.max(snowByTemp, snowByElev) * (0.55 + 0.45 * ridges), 0, 1);

        // Desert likelihood: dry + warm, with subtropical bias
        const subtropical = smoothstep(0.30, 0.70, Math.abs(V)); // ~higher away from equator a bit
        const arid = clamp((0.45 - moisture) * 1.6 + (temperature - 0.35) * 0.7 + subtropical * 0.25, 0, 1);

        // Biome decision (soft blends)
        const wet = smoothstep(0.45, 0.85, moisture);
        const hot = smoothstep(0.45, 0.85, temperature);
        const cold = 1 - smoothstep(0.20, 0.45, temperature);

        // Base vegetated color mix
        let vegBase = lerpColor(grass, forest, clamp(wet * 0.85 + (1 - arid) * 0.15, 0, 1));
        vegBase = lerpColor(vegBase, rainforest, hot * wet * 0.8);

        // Dry regions shift toward scrub/dry grass
        const dryMix = clamp(arid * 0.85 + (1 - wet) * 0.15, 0, 1);
        let dryBase = lerpColor(dryGrass, scrub, 0.55 + (micro - 0.5) * 0.4);

        // Desert sands/rock variety
        let desertBase = lerpColor(desertSand, desertRock, clamp(ridges * 0.6 + (detail - 0.5) * 0.25, 0, 1));

        // Tundra / cold grass
        let coldBase = lerpColor(tundra, dryGrass, 0.25);
        coldBase = lerpColor(coldBase, ice, smoothstep(0.85, 1.0, 1 - lat01) * 0.8);

        // Blend vegetation vs arid vs cold
        // Start from veg, then blend toward desert if arid, toward tundra if cold
        color = vegBase;
        color = lerpColor(color, dryBase, dryMix * 0.55);
        color = lerpColor(color, desertBase, arid * 0.95);
        color = lerpColor(color, coldBase, cold * 0.65);

        // Beach at coasts
        color = lerpColor(color, beach, coast * 0.85);

        // Rock/mountain tint on high relief
        const rockMix = clamp(mountain * 0.95 + smoothstep(0.72, 0.95, elev) * 0.35, 0, 1);
        const rockCol = lerpColor(rock, mountainRock, ridges);
        color = lerpColor(color, rockCol, rockMix);

        // Snow overlay
        const snowCol = lerpColor(ice, snow, 0.65);
        color = lerpColor(color, snowCol, snowAmt);

        // Fine albedo texture: deserts get more contrast, forests get subtle variation
        const tex = (detail - 0.5) * 22 + (micro - 0.5) * 12 + albedoVar * 10;
        const texScale = 0.55 + arid * 0.55 + rockMix * 0.35;
        color = addColor(color, tex * texScale * 0.6, tex * texScale * 0.45, tex * texScale * 0.25);

        // Slight green bias in wet tropics
        color.g += wet * hot * 10;

        // Gentle limb darkening baked (mild)
        const limb = 0.72 + 0.28 * Math.pow(nz, 0.35);
        color = mulColor(color, limb);
      }

      data[idx + 0] = clamp(color.r, 0, 255);
      data[idx + 1] = clamp(color.g, 0, 255);
      data[idx + 2] = clamp(color.b, 0, 255);
      data[idx + 3] = 255; // opaque inside disk
    }
  }

  ectx.putImageData(imgData, 0, 0);

  // --- Cloud Layer (unchanged logic, slight tuning) ---
  _cloudCanvas = document.createElement("canvas");
  _cloudCanvas.width = size;
  _cloudCanvas.height = size;
  const cctx = _cloudCanvas.getContext("2d", { willReadFrequently: true });

  const cloudData = cctx.createImageData(size, size);
  const cdata = cloudData.data;

  const cloudRadius = radius * 0.985;

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const dx = px - cx;
      const dy = py - cy;
      const dist = Math.hypot(dx, dy);
      const idx = (py * size + px) * 4;

      const edge = cloudRadius - dist;
      if (edge <= 0) {
        cdata[idx + 0] = 0;
        cdata[idx + 1] = 0;
        cdata[idx + 2] = 0;
        cdata[idx + 3] = 0;
        continue;
      }
      const edgeAlpha = smoothstep(0, aaPx, edge);

      const nx = dx / cloudRadius;
      const ny = dy / cloudRadius;
      const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));

      const lon = Math.atan2(nx, nz);
      const lat = Math.asin(ny);

      const U = lon / Math.PI;
      const V = lat / (Math.PI / 2);

      const cloud = warpedFbm(U * 2.4, V * 1.8, 777, 4);
      const detail = fbm(U * 6.0, V * 6.0, 999, 3);

      // More clouds in mid-lats, fewer at poles
      const latBand = 1 - Math.pow(Math.abs(V), 1.6) * 0.55;
      const threshold = 0.52 - latBand * 0.10;

      let alpha = 0;
      if (cloud > threshold) {
        alpha = Math.pow((cloud - threshold) / (1 - threshold), 0.55);
        alpha *= (0.55 + detail * 0.35);
        alpha *= (0.45 + 0.55 * Math.pow(nz, 0.35));
        alpha = Math.min(0.9, alpha * 0.75);
      }

      alpha *= edgeAlpha;

      cdata[idx + 0] = 255;
      cdata[idx + 1] = 255;
      cdata[idx + 2] = 252;
      cdata[idx + 3] = Math.round(clamp(alpha, 0, 1) * 255);
    }
  }

  cctx.putImageData(cloudData, 0, 0);

  // --- Night Lights Layer (same as before) ---
  _nightCanvas = document.createElement("canvas");
  _nightCanvas.width = size;
  _nightCanvas.height = size;
  const nctx = _nightCanvas.getContext("2d", { willReadFrequently: true });

  const nightData = nctx.createImageData(size, size);
  const ndata = nightData.data;

  const nightRadius = radius * 0.985;
  const rng = mulberry32(0xBADA55 ^ size);

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const dx = px - cx;
      const dy = py - cy;
      const dist = Math.hypot(dx, dy);
      const idx = (py * size + px) * 4;

      const edge = nightRadius - dist;
      if (edge <= 0) {
        ndata[idx + 0] = 0;
        ndata[idx + 1] = 0;
        ndata[idx + 2] = 0;
        ndata[idx + 3] = 0;
        continue;
      }
      const edgeAlpha = smoothstep(0, aaPx, edge);

      const nx = dx / nightRadius;
      const ny = dy / nightRadius;
      const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));

      const lon = Math.atan2(nx, nz);
      const lat = Math.asin(ny);

      const U = lon / Math.PI;
      const V = lat / (Math.PI / 2);

      // Recompute macro land mask in the same family as surface
      const cont = warpedFbm(U * 1.10, V * 1.05, 42, 6);
      const plates = fbm(U * 0.55 + 3.1, V * 0.55 - 1.7, 1337, 4);
      const macro = clamp(cont * 0.82 + plates * 0.18, 0, 1);

      const seaLevel = 0.50;
      if (macro < seaLevel) {
        ndata[idx + 3] = 0;
        continue;
      }

      const elev = clamp((macro - seaLevel) / (1 - seaLevel), 0, 1);
      const coastalBonus = elev < 0.12 ? 0.30 : 0;
      const latPenalty = Math.abs(lat) > 1.0 ? 0.65 : 0;

      const cityNoise = fbm(U * 10.0, V * 10.0, 444, 3);
      const cityCluster = fbm(U * 2.2, V * 2.2, 222, 2);

      const cityProb = cityNoise * (0.28 + cityCluster * 0.55 + coastalBonus - latPenalty);

      let brightness = 0;
      if (cityProb > 0.57 && elev < 0.6) {
        brightness = Math.pow((cityProb - 0.57) / 0.43, 0.55);
        brightness *= (0.45 + 0.55 * Math.pow(nz, 0.35));
        brightness *= 0.9;
      }

      brightness *= edgeAlpha;

      ndata[idx + 0] = 255;
      ndata[idx + 1] = Math.round(200 + rng() * 30);
      ndata[idx + 2] = Math.round(120 + rng() * 40);
      ndata[idx + 3] = Math.round(clamp(brightness, 0, 1) * 255);
    }
  }

  nctx.putImageData(nightData, 0, 0);
}

// ============================================================
// Sun direction helpers
// ============================================================
function getSunlitDir(cam) {
  // SUN_ANGLE_INERTIAL is treated as direction of incoming light rays (sun -> earth).
  // The subsolar (sunlit) direction from earth center is the opposite.
  const ang = SUN_ANGLE_INERTIAL + cam.rot;
  const rayX = Math.cos(ang);
  const rayY = Math.sin(ang);
  return { x: -rayX, y: -rayY };
}

// ============================================================
// City lights: offscreen mask to NIGHT side only
// ============================================================
function ensureLightsBuffer(size) {
  if (_lightsCanvas && _lightsSize === size) return;

  _lightsSize = size;
  _lightsCanvas = document.createElement("canvas");
  _lightsCanvas.width = size;
  _lightsCanvas.height = size;
  _lightsCtx = _lightsCanvas.getContext("2d");
}

function renderMaskedLightsBuffer(r, textureRotation, scale, sunlitX, sunlitY) {
  const pad = 8;
  const size = Math.ceil(r * 2 + pad * 2);
  ensureLightsBuffer(size);

  const lctx = _lightsCtx;
  lctx.setTransform(1, 0, 0, 1, 0, 0);
  lctx.clearRect(0, 0, size, size);

  const cx = size / 2;
  const cy = size / 2;

  lctx.save();
  lctx.translate(cx, cy);
  lctx.rotate(textureRotation);
  lctx.drawImage(
    _nightCanvas,
    -(_textureSize / 2) * scale,
    -(_textureSize / 2) * scale,
    _textureSize * scale,
    _textureSize * scale
  );
  lctx.restore();

  // Keep only night hemisphere with soft terminator
  const gsx = cx + sunlitX * r * 0.9;
  const gsy = cy + sunlitY * r * 0.9;
  const gex = cx - sunlitX * r * 1.1;
  const gey = cy - sunlitY * r * 1.1;

  const nightMask = lctx.createLinearGradient(gsx, gsy, gex, gey);
  nightMask.addColorStop(0.0, "rgba(255,255,255,0)");
  nightMask.addColorStop(0.47, "rgba(255,255,255,0)");
  nightMask.addColorStop(0.54, "rgba(255,255,255,1)");
  nightMask.addColorStop(1.0, "rgba(255,255,255,1)");

  lctx.save();
  lctx.globalCompositeOperation = "destination-in";
  lctx.fillStyle = nightMask;
  lctx.fillRect(0, 0, size, size);
  lctx.restore();

  // Hard clip to disk
  lctx.save();
  lctx.globalCompositeOperation = "destination-in";
  lctx.beginPath();
  lctx.arc(cx, cy, r * 0.995, 0, TAU);
  lctx.fillStyle = "rgba(255,255,255,1)";
  lctx.fill();
  lctx.restore();

  return { canvas: _lightsCanvas, size };
}

// ============================================================
// Atmosphere: continuous gradient starting INSIDE r (no seam)
// ============================================================
function drawAtmosphere(ctx, earthPos, r, sunlitX, sunlitY) {
  const atmoPx = clamp(r * 0.018, 2.0, 14.0);
  const overlap = clamp(r * 0.012, 2.5, 7.0);
  const inner = r - overlap;
  const outer = r + atmoPx;

  ctx.save();
  ctx.globalCompositeOperation = "lighter";

  const tR = overlap / (overlap + atmoPx);

  const base = ctx.createRadialGradient(
    earthPos.x, earthPos.y, inner,
    earthPos.x, earthPos.y, outer
  );
  base.addColorStop(0.0, "rgba(90,160,255,0.00)");
  base.addColorStop(Math.max(0, tR * 0.75), "rgba(110,180,255,0.08)");
  base.addColorStop(clamp(tR, 0, 1), "rgba(120,190,255,0.15)");
  base.addColorStop(1.0, "rgba(120,190,255,0.00)");

  ctx.beginPath();
  ctx.arc(earthPos.x, earthPos.y, outer, 0, TAU);
  ctx.fillStyle = base;
  ctx.fill();

  const sunBoost = ctx.createRadialGradient(
    earthPos.x + sunlitX * r * 0.35,
    earthPos.y + sunlitY * r * 0.35,
    r * 0.5,
    earthPos.x + sunlitX * r * 0.15,
    earthPos.y + sunlitY * r * 0.15,
    outer
  );
  sunBoost.addColorStop(0.0, "rgba(160,225,255,0.00)");
  sunBoost.addColorStop(0.7, "rgba(160,225,255,0.10)");
  sunBoost.addColorStop(0.9, "rgba(160,225,255,0.16)");
  sunBoost.addColorStop(1.0, "rgba(160,225,255,0.00)");

  ctx.beginPath();
  ctx.arc(earthPos.x, earthPos.y, outer, 0, TAU);
  ctx.fillStyle = sunBoost;
  ctx.fill();

  // subtle rim line
  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  ctx.beginPath();
  ctx.arc(earthPos.x, earthPos.y, r, 0, TAU);
  ctx.strokeStyle = "rgba(140,205,255,0.10)";
  ctx.lineWidth = 1.1;
  ctx.stroke();
  ctx.restore();

  ctx.restore();
}

// ============================================================
// Draw Earth
// ============================================================
export function drawEarth(ctx, cam, ship, simTime) {
  const earthPos = worldToScreen({ x: 0, y: 0 }, ship, cam);
  const r = R_E * cam.pxPerMeter;

  const pad = r * 1.2;
  if (
    earthPos.x < -pad || earthPos.x > cam.w + pad ||
    earthPos.y < -pad || earthPos.y > cam.h + pad
  ) return;

  if (r < 8) {
    ctx.beginPath();
    ctx.arc(earthPos.x, earthPos.y, Math.max(2, r), 0, TAU);
    ctx.fillStyle = "#0b2a6a";
    ctx.fill();
    return;
  }

  generateEarthTextures(r);

  const shipOrbitalAngle = Math.atan2(ship.r.y, ship.r.x);
  const earthRotation = -shipOrbitalAngle;
  const textureRotation = earthRotation + cam.rot;

  const sunlit = getSunlitDir(cam);
  const sunlitX = sunlit.x;
  const sunlitY = sunlit.y;

  const scale = (r * 2) / _textureSize;

  ctx.imageSmoothingEnabled = true;
  if ("imageSmoothingQuality" in ctx) ctx.imageSmoothingQuality = "high";

  // Rim underlay to avoid dark fringe at the clip edge
  ctx.save();
  ctx.beginPath();
  ctx.arc(earthPos.x, earthPos.y, r + 2.0, 0, TAU);
  ctx.fillStyle = "rgba(3, 15, 36, 1)"; // deep ocean underlay (darker)
  ctx.fill();
  ctx.restore();

  // One clip for all surface passes
  ctx.save();
  ctx.beginPath();
  ctx.arc(earthPos.x, earthPos.y, r, 0, TAU);
  ctx.clip();

  // Base texture
  ctx.save();
  ctx.translate(earthPos.x, earthPos.y);
  ctx.rotate(textureRotation);
  ctx.drawImage(
    _earthCanvas,
    -(_textureSize / 2) * scale,
    -(_textureSize / 2) * scale,
    _textureSize * scale,
    _textureSize * scale
  );
  ctx.restore();

  // Clouds
  ctx.save();
  ctx.translate(earthPos.x, earthPos.y);
  ctx.rotate(textureRotation + simTime * 0.00015);
  ctx.globalAlpha = 0.6;
  ctx.drawImage(
    _cloudCanvas,
    -(_textureSize / 2) * scale,
    -(_textureSize / 2) * scale,
    _textureSize * scale,
    _textureSize * scale
  );
  ctx.restore();
  ctx.globalAlpha = 1;

  // Day-side illumination falloff (Lambert-ish)
  const dayLight = ctx.createRadialGradient(
    earthPos.x + sunlitX * r * 0.45,
    earthPos.y + sunlitY * r * 0.45,
    0,
    earthPos.x + sunlitX * r * 0.25,
    earthPos.y + sunlitY * r * 0.25,
    r * 1.15
  );
  dayLight.addColorStop(0.0, "rgba(255,255,245,0.16)");
  dayLight.addColorStop(0.55, "rgba(255,255,235,0.05)");
  dayLight.addColorStop(1.0, "rgba(255,255,230,0.00)");

  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.fillStyle = dayLight;
  ctx.fillRect(earthPos.x - r, earthPos.y - r, r * 2, r * 2);
  ctx.restore();

  // Night shadow (multi-stop)
  const gradStart = {
    x: earthPos.x + sunlitX * r * 0.95,
    y: earthPos.y + sunlitY * r * 0.95
  };
  const gradEnd = {
    x: earthPos.x - sunlitX * r * 1.25,
    y: earthPos.y - sunlitY * r * 1.25
  };

  const shadow = ctx.createLinearGradient(
    gradStart.x, gradStart.y,
    gradEnd.x, gradEnd.y
  );
  shadow.addColorStop(0.00, "rgba(0,0,0,0.00)");
  shadow.addColorStop(0.34, "rgba(0,0,0,0.00)");
  shadow.addColorStop(0.46, "rgba(0,0,10,0.18)");
  shadow.addColorStop(0.52, "rgba(0,0,15,0.50)");
  shadow.addColorStop(0.64, "rgba(0,0,12,0.82)");
  shadow.addColorStop(1.00, "rgba(0,0,8,0.96)");

  ctx.fillStyle = shadow;
  ctx.fillRect(earthPos.x - r, earthPos.y - r, r * 2, r * 2);

  // Limb vignette
  const limbVignette = ctx.createRadialGradient(
    earthPos.x, earthPos.y, r * 0.15,
    earthPos.x, earthPos.y, r
  );
  limbVignette.addColorStop(0.0, "rgba(0,0,0,0.00)");
  limbVignette.addColorStop(0.75, "rgba(0,0,0,0.03)");
  limbVignette.addColorStop(1.0, "rgba(0,0,0,0.18)");

  ctx.fillStyle = limbVignette;
  ctx.fillRect(earthPos.x - r, earthPos.y - r, r * 2, r * 2);

  // Inner limb scatter (bridges into atmosphere)
  const overlap = clamp(r * 0.012, 2.5, 7.0);
  const innerLimb = ctx.createRadialGradient(
    earthPos.x, earthPos.y, Math.max(0, r - overlap * 2.2),
    earthPos.x, earthPos.y, r + 1.0
  );
  innerLimb.addColorStop(0.0, "rgba(120,190,255,0.00)");
  innerLimb.addColorStop(0.70, "rgba(120,190,255,0.00)");
  innerLimb.addColorStop(1.0, "rgba(120,190,255,0.09)");

  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.fillStyle = innerLimb;
  ctx.fillRect(earthPos.x - r, earthPos.y - r, r * 2, r * 2);
  ctx.restore();

  // Terminator glow
  const termCenterX = earthPos.x - sunlitX * r * 0.05;
  const termCenterY = earthPos.y - sunlitY * r * 0.05;

  const termGrad = ctx.createRadialGradient(
    termCenterX, termCenterY, r * 0.70,
    termCenterX, termCenterY, r * 1.05
  );
  termGrad.addColorStop(0.0, "rgba(255,120,50,0)");
  termGrad.addColorStop(0.86, "rgba(255,100,40,0.07)");
  termGrad.addColorStop(0.95, "rgba(255,80,30,0.05)");
  termGrad.addColorStop(1.0, "rgba(255,60,20,0)");

  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.fillStyle = termGrad;
  ctx.fillRect(earthPos.x - r, earthPos.y - r, r * 2, r * 2);
  ctx.restore();

  // End surface clip
  ctx.restore();

  // City lights (masked to night side)
  if (r > 25) {
    const { canvas: lightsBuf, size: bufSize } =
      renderMaskedLightsBuffer(r, textureRotation, scale, sunlitX, sunlitY);

    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = 0.95;
    ctx.drawImage(lightsBuf, earthPos.x - bufSize / 2, earthPos.y - bufSize / 2);
    ctx.restore();
  }

  // Atmosphere (no seam)
  drawAtmosphere(ctx, earthPos, r, sunlitX, sunlitY);
}

// ============================================================
// Main Background Draw
// ============================================================
export function drawBackground(ctx, cam, ship, simTime) {
  ensureSkyAssets(cam);

  ctx.fillStyle = "#030508";
  ctx.fillRect(0, 0, cam.w, cam.h);

  drawStars(ctx, cam, ship);

  const g = ctx.createRadialGradient(
    cam.w * 0.5, cam.h * 0.55, 0,
    cam.w * 0.5, cam.h * 0.55, Math.hypot(cam.w, cam.h) * 0.72
  );
  g.addColorStop(0.0, "rgba(0,0,0,0)");
  g.addColorStop(1.0, "rgba(0,0,0,0.4)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, cam.w, cam.h);

  drawEarth(ctx, cam, ship, simTime);
}