// render.js
import { DOCK_DIST } from "./physics.js";

// ============================================================
// Canvas Helpers
// ============================================================

export function resizeCanvas(canvas, ctx) {
  const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
  canvas.width = Math.floor(window.innerWidth * dpr);
  canvas.height = Math.floor(window.innerHeight * dpr);
  canvas.style.width = window.innerWidth + "px";
  canvas.style.height = window.innerHeight + "px";
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

/* ============================================================
   Fuzzy Dot Helper
============================================================ */

function drawFuzzyDot(ctx, x, y, sharpness, rgb) {
  // sharpness: 0 = very fuzzy/weak, 1 = sharp/bright
  const s = Math.max(0, Math.min(1, sharpness));

  // Core size: 2px when fuzzy, 6px when sharp
  const coreSize = 2 + 4 * s;
  // Blur radius: 10px when fuzzy, 1px when sharp
  const blurSize = 10 * (1 - s) + 1;
  // Alpha: 0.25 when fuzzy, 1.0 when sharp
  const alpha = 0.25 + 0.75 * s;

  const totalRadius = coreSize + blurSize;

  ctx.save();

  // Outer glow gradient
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, totalRadius);
  gradient.addColorStop(0, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`);
  gradient.addColorStop(Math.min(0.4, coreSize / totalRadius), `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha * 0.6})`);
  gradient.addColorStop(1, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0)`);

  ctx.beginPath();
  ctx.arc(x, y, totalRadius, 0, Math.PI * 2);
  ctx.fillStyle = gradient;
  ctx.fill();

  // Bright center when sharp
  if (s > 0.5) {
    const centerAlpha = (s - 0.5) * 2; // 0 to 1 as s goes 0.5 to 1
    ctx.beginPath();
    ctx.arc(x, y, coreSize * 0.5, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255, 255, 255, ${centerAlpha * 0.9})`;
    ctx.fill();
  }

  ctx.restore();
}

/* ============================================================
   Relative Velocity HUD
============================================================ */

export function drawRelativeVelocityHUD(ship, target, cam) {
  const canvas = document.getElementById("relVelCanvas");
  if (!canvas || !ship || !target || !cam) return;

  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const W = canvas.width;
  const H = canvas.height;
  const cx = W * 0.5;
  const cy = H * 0.45;
  const rMax = Math.min(cx, cy) - 8;

  // --- Check distance threshold (1000 km) ---
  const dx = target.r.x - ship.r.x;
  const dy = target.r.y - ship.r.y;
  const dist = Math.hypot(dx, dy);
  const RANGE_LIMIT = 1000e3; // 1000 km

  if (dist > RANGE_LIMIT) {
    ctx.save();
    ctx.font = "12px system-ui, sans-serif";
    ctx.fillStyle = "rgba(180,200,220,0.7)";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("OUT OF RANGE", cx, H * 0.45);
    ctx.font = "10px system-ui, sans-serif";
    ctx.fillStyle = "rgba(180,200,220,0.5)";
    ctx.fillText(`(> 1000 km)`, cx, H * 0.55);
    ctx.restore();
    return;
  }

  // --- Relative velocity in world coords ---
  const vx_world = target.v.x - ship.v.x;
  const vy_world = target.v.y - ship.v.y;
  const vmag = Math.hypot(vx_world, vy_world);

  // Rotate to camera/screen frame
  const vx = cam.c * vx_world - cam.s * vy_world;
  const vy = cam.s * vx_world + cam.c * vy_world;

  const vMin = 0.1;    // 0.1 m/s
  const vMax = 1e4;    // 10 km/s

  function vToRadius(v) {
    const vv = Math.max(v, vMin);
    const ratio = (Math.log10(vv) - Math.log10(vMin)) /
      (Math.log10(vMax) - Math.log10(vMin));
    return rMax * Math.max(0, Math.min(1, ratio));
  }

  // Sharpness: high when velocity is LOW (close to docking)
  // At 1.0 m/s: sharpness = 1, at 100 m/s: sharpness = 0
  function distToSharpness(d) {
    const dClamp = Math.max(100, Math.min(100e3, d));
    return 1 - (Math.log10(dClamp) - Math.log10(100)) /
      (Math.log10(100e3) - Math.log10(100));
  }

  // --- Range rings ---
  ctx.strokeStyle = "rgba(0,255,100,0.2)";
  ctx.lineWidth = 1;
  for (const v of [0.1, 1, 10, 100, 1000, 10000]) {
    ctx.beginPath();
    ctx.arc(cx, cy, vToRadius(v), 0, Math.PI * 2);
    ctx.stroke();
  }

  // --- Ring labels ---
  ctx.save();
  ctx.font = "9px system-ui, sans-serif";
  ctx.fillStyle = "rgba(0,255,100,0.4)";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  for (const v of [1, 100, 10000]) {
    const r = vToRadius(v);
    const label = v >= 1000 ? `${v / 1000}k` : `${v}`;
    ctx.fillText(label, cx + r + 2, cy);
  }
  ctx.restore();

  // --- Center crosshair ---
  ctx.strokeStyle = "rgba(0,255,100,0.3)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx - 6, cy);
  ctx.lineTo(cx + 6, cy);
  ctx.moveTo(cx, cy - 6);
  ctx.lineTo(cx, cy + 6);
  ctx.stroke();

  // --- Fuzzy dot for velocity ---
  if (vmag > 0.001) {
    const r = vToRadius(vmag);
    const dotX = cx + (vx / vmag) * r;
    const dotY = cy + (vy / vmag) * r;
    const sharpness = distToSharpness(dist);

    drawFuzzyDot(ctx, dotX, dotY, sharpness, { r: 0, g: 255, b: 102 });
  }

  // --- Numeric readout ---
  ctx.save();
  ctx.font = "11px system-ui, sans-serif";
  ctx.fillStyle = "rgba(220,255,230,0.9)";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillText(`|Δv| = ${formatVelocity(vmag)}`, cx, cy + rMax + 6);
  ctx.restore();
}

/* ============================================================
   Relative Distance HUD
============================================================ */

export function drawRelativeDistanceHUD(ship, target, cam) {
  const canvas = document.getElementById("relDistCanvas");
  if (!canvas || !ship || !target || !cam) return;

  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const W = canvas.width;
  const H = canvas.height;
  const cx = W * 0.5;
  const cy = H * 0.45;
  const rMax = Math.min(cx, cy) - 8;

  // --- Relative position in world coords ---
  const dx_world = target.r.x - ship.r.x;
  const dy_world = target.r.y - ship.r.y;
  const dist = Math.hypot(dx_world, dy_world);

  const RANGE_LIMIT = 1000e3; // 1000 km

  // --- Out of range ---
  if (dist > RANGE_LIMIT) {
    ctx.save();
    ctx.font = "12px system-ui, sans-serif";
    ctx.fillStyle = "rgba(200,180,150,0.7)";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("OUT OF RANGE", cx, H * 0.45);
    ctx.font = "10px system-ui, sans-serif";
    ctx.fillStyle = "rgba(200,180,150,0.5)";
    ctx.fillText(`(> 1000 km)`, cx, H * 0.55);
    ctx.restore();
    return;
  }

  // Rotate to camera/screen frame
  const dx = cam.c * dx_world - cam.s * dy_world;
  const dy = cam.s * dx_world + cam.c * dy_world;

  const distMin = 10;        // 10 m
  const distMax = 1000e3;    // 1000 km

  function distToRadius(d) {
    const dd = Math.max(d, distMin);
    const ratio = (Math.log10(dd) - Math.log10(distMin)) /
      (Math.log10(distMax) - Math.log10(distMin));
    return rMax * Math.max(0, Math.min(1, ratio));
  }

  // Sharpness: high when distance is LOW (close)
  // At 100m: sharpness = 1, at 100km: sharpness = 0
  function distToSharpness(d) {
    const dClamp = Math.max(100, Math.min(100e3, d));
    return 1 - (Math.log10(dClamp) - Math.log10(100)) /
      (Math.log10(100e3) - Math.log10(100));
  }

  // --- Range rings ---
  ctx.strokeStyle = "rgba(255,180,80,0.2)";
  ctx.lineWidth = 1;
  // 10m, 100m, 1km, 10km, 100km, 1000km
  for (const d of [10, 100, 1000, 10000, 100000, 1000000]) {
    ctx.beginPath();
    ctx.arc(cx, cy, distToRadius(d), 0, Math.PI * 2);
    ctx.stroke();
  }

  // --- Ring labels ---
  ctx.save();
  ctx.font = "9px system-ui, sans-serif";
  ctx.fillStyle = "rgba(255,180,80,0.4)";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  for (const [d, label] of [[100, "100m"], [10000, "10k"], [1000000, "1M"]]) {
    const r = distToRadius(d);
    ctx.fillText(label, cx + r + 2, cy);
  }
  ctx.restore();

  // --- Center crosshair ---
  ctx.strokeStyle = "rgba(255,180,80,0.3)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx - 6, cy);
  ctx.lineTo(cx + 6, cy);
  ctx.moveTo(cx, cy - 6);
  ctx.lineTo(cx, cy + 6);
  ctx.stroke();

  // --- Fuzzy dot for distance ---
  if (dist > 0.01) {
    const r = distToRadius(dist);
    const dotX = cx + (dx / dist) * r;
    const dotY = cy + (dy / dist) * r;
    const sharpness = distToSharpness(dist);

    drawFuzzyDot(ctx, dotX, dotY, sharpness, { r: 255, g: 170, b: 68 });
  }

  // --- Numeric readout ---
  ctx.save();
  ctx.font = "11px system-ui, sans-serif";
  ctx.fillStyle = "rgba(255,230,200,0.9)";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillText(`|Δr| = ${formatDistanceShort(dist)}`, cx, cy + rMax + 6);
  ctx.restore();
}

/* ============================================================
   Formatting Helpers
============================================================ */

function formatDistanceShort(d) {
  if (d >= 1e6) return (d / 1e6).toFixed(2) + " Mm";
  if (d >= 1e3) return (d / 1e3).toFixed(2) + " km";
  return d.toFixed(1) + " m";
}

function formatVelocity(v) {
  if (v >= 1e3) return (v / 1e3).toFixed(2) + " km/s";
  if (v >= 1) return v.toFixed(2) + " m/s";
  if (v >= 0.001) return (v * 1e3).toFixed(2) + " mm/s";
  return (v * 1e3).toFixed(3) + " mm/s";
}

/* ============================================================
   Camera + transformations
============================================================ */

export function makeCamera(ship, pxPerMeter) {
  const w = window.innerWidth, h = window.innerHeight;
  const cx = w * 0.5;
  const cy = h * 0.55;

  const ex = -ship.r.x, ey = -ship.r.y;
  const angEarth = Math.atan2(ey, ex);
  const rot = (Math.PI / 2) - angEarth;

  return {
    cx, cy, w, h,
    rot,
    c: Math.cos(rot),
    s: Math.sin(rot),
    pxPerMeter
  };
}

export function worldToScreen(p, ship, cam) {
  const dx = p.x - ship.r.x;
  const dy = p.y - ship.r.y;
  return {
    x: cam.cx + (cam.c * dx - cam.s * dy) * cam.pxPerMeter,
    y: cam.cy + (cam.s * dx + cam.c * dy) * cam.pxPerMeter
  };
}

export function drawGrid(ctx, cam, ship) {
  ctx.save();

  // Fixed 1000 km grid spacing
  const worldStep = 1000000;
  const screenStep = worldStep * cam.pxPerMeter;

  // Reseau-style cross size
  const crossSize = 12;

  // If grid spacing < 50 CSS pixels, skip to avoid visual clutter
  if (screenStep < 50) {
    ctx.restore();
    return;
  }

  ctx.strokeStyle = "rgba(255,255,255,0.35)";
  ctx.lineWidth = 1.5;

  // Ship is always at screen center (cam.cx, cam.cy)
  const centerX = cam.cx;
  const centerY = cam.cy;

  // 11×11 grid: indices from -5 to +5 (ship at 0,0)
  const halfCount = 5;

  ctx.beginPath();

  for (let i = -halfCount; i <= halfCount; i++) {
    for (let j = -halfCount; j <= halfCount; j++) {
      const sx = centerX + i * screenStep;
      const sy = centerY + j * screenStep;

      // Skip if off-screen
      if (sx < -crossSize || sx > cam.w + crossSize ||
        sy < -crossSize || sy > cam.h + crossSize) continue;

      // Draw Reseau '+' mark
      ctx.moveTo(sx - crossSize / 2, sy);
      ctx.lineTo(sx + crossSize / 2, sy);
      ctx.moveTo(sx, sy - crossSize / 2);
      ctx.lineTo(sx, sy + crossSize / 2);
    }
  }

  ctx.stroke();
  ctx.restore();
}

export function drawDockingRing(ctx, targetScreen, cam) {
  const rr = DOCK_DIST * cam.pxPerMeter;
  ctx.save();
  ctx.globalAlpha = 0.35;
  ctx.strokeStyle = "#b8ffcf";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(targetScreen.x, targetScreen.y, rr, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

// Segment-wise alpha fade
export function drawTrailPast(ctx, trail, ship, cam, rgb, alphaMax = 0.5) {
  const n = trail.length;
  if (n < 2) return;
  for (let i = 1; i < n; i++) {
    const a = alphaMax * (i / (n - 1));
    const p0 = worldToScreen(trail[i - 1], ship, cam);
    const p1 = worldToScreen(trail[i], ship, cam);
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }
}

export function drawTrailFuture(ctx, pred, ship, cam, rgb, alphaMax = 0.4) {
  const n = pred.length;
  if (n < 2) return;
  ctx.save();
  ctx.setLineDash([7, 7]);
  for (let i = 1; i < n; i++) {
    const a = alphaMax * (1 - i / (n - 1));
    const p0 = worldToScreen(pred[i - 1], ship, cam);
    const p1 = worldToScreen(pred[i], ship, cam);
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
    ctx.lineWidth = 1.25;
    ctx.stroke();
  }
  ctx.restore();
}

export function drawTargetIcon(ctx, p) {
  // dot
  ctx.beginPath();
  ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
  ctx.fillStyle = "#ffcf7a";
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.45)";
  ctx.lineWidth = 1;
  ctx.stroke();

  // crosshair
  ctx.save();
  ctx.globalAlpha = 0.9;
  ctx.strokeStyle = "rgba(255,240,200,0.85)";
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(p.x - 14, p.y); ctx.lineTo(p.x + 14, p.y);
  ctx.moveTo(p.x, p.y - 14); ctx.lineTo(p.x, p.y + 14);
  ctx.stroke();
  ctx.restore();
}

export function drawShipTriangle(ctx, shipScreen, shipAngleInertial, cam) {
  // ship facing in camera frame = inertial + cam.rot
  const ang = shipAngleInertial + cam.rot;

  const x = shipScreen.x, y = shipScreen.y;
  const L = 14, W = 9;

  const c = Math.cos(ang), s = Math.sin(ang);
  const nx = c, ny = s;
  const px = -s, py = c;

  const tip = { x: x + nx * L, y: y + ny * L };
  const left = { x: x - nx * 6 + px * W, y: y - ny * 6 + py * W };
  const rght = { x: x - nx * 6 - px * W, y: y - ny * 6 - py * W };

  ctx.beginPath();
  ctx.moveTo(tip.x, tip.y);
  ctx.lineTo(left.x, left.y);
  ctx.lineTo(rght.x, rght.y);
  ctx.closePath();
  ctx.fillStyle = "#7cd6ff";
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.35)";
  ctx.lineWidth = 1;
  ctx.stroke();
}

export function drawFrameWithLabels(ctx, center, labelTop, labelBottom, sizePx, rgbaStroke) {
  const s = Math.max(48, sizePx);
  const h = s * 0.5;

  ctx.save();
  ctx.strokeStyle = rgbaStroke;
  ctx.lineWidth = 2;
  ctx.strokeRect(center.x - h, center.y - h, s, s);

  ctx.font = "12px system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
  ctx.textAlign = "center";

  if (labelTop) {
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.textBaseline = "bottom";
    ctx.fillText(labelTop, center.x, center.y - h - 6);
  }

  if (labelBottom) {
    ctx.fillStyle = "rgba(230,240,255,0.85)";
    ctx.textBaseline = "top";
    ctx.fillText(labelBottom, center.x, center.y + h + 6);
  }
  ctx.restore();
}

export function drawRelativeVelocityVector(ctx, shipScreen, dv_world, cam) {
  // rotate dv into camera frame for on-screen guidance
  const rvx = cam.c * dv_world.x - cam.s * dv_world.y;
  const rvy = cam.s * dv_world.x + cam.c * dv_world.y;

  const vecScale = 2.0; // px per (m/s)
  ctx.save();
  ctx.globalAlpha = 0.6;
  ctx.strokeStyle = "rgba(200,255,220,0.75)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(shipScreen.x, shipScreen.y);
  ctx.lineTo(shipScreen.x + rvx * vecScale, shipScreen.y + rvy * vecScale);
  ctx.stroke();
  ctx.restore();
}

export function drawOffscreenArrow(ctx, cam, ship, targetWorld, distMeters) {
  const center = { x: cam.cx, y: cam.cy };
  const tScr = worldToScreen(targetWorld, ship, cam);

  const margin = 28;
  const minX = margin, maxX = cam.w - margin;
  const minY = margin, maxY = cam.h - margin;
  const inside = (tScr.x >= minX && tScr.x <= maxX && tScr.y >= minY && tScr.y <= maxY);
  if (inside) return;

  const vx = tScr.x - center.x;
  const vy = tScr.y - center.y;

  const eps = 1e-9;
  const tCandidates = [];

  if (Math.abs(vx) > eps) { tCandidates.push((minX - center.x) / vx, (maxX - center.x) / vx); }
  if (Math.abs(vy) > eps) { tCandidates.push((minY - center.y) / vy, (maxY - center.y) / vy); }

  let best = null;
  for (const t of tCandidates) {
    if (t <= 0) continue;
    const x = center.x + vx * t;
    const y = center.y + vy * t;
    if (x >= minX - 1 && x <= maxX + 1 && y >= minY - 1 && y <= maxY + 1) {
      if (best === null || t < best.t) best = { t, x, y };
    }
  }
  if (!best) return;

  const x = best.x, y = best.y;
  const ang = Math.atan2(vy, vx);

  const L = 18, W = 10;
  const c = Math.cos(ang), s = Math.sin(ang);

  const tip = { x: x + c * L, y: y + s * L };
  const left = { x: x - c * 6 - s * W, y: y - s * 6 + c * W };
  const right = { x: x - c * 6 + s * W, y: y - s * 6 - c * W };

  ctx.save();
  ctx.globalAlpha = 0.95;
  ctx.fillStyle = "rgba(255,207,122,0.95)";
  ctx.strokeStyle = "rgba(255,255,255,0.35)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(tip.x, tip.y);
  ctx.lineTo(left.x, left.y);
  ctx.lineTo(right.x, right.y);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  const tx = x - c * 10;
  const ty = y - s * 10;
  ctx.font = "12px system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
  ctx.textAlign = (Math.cos(ang) > 0) ? "right" : "left";
  ctx.textBaseline = "bottom";
  ctx.fillStyle = "rgba(255,255,255,0.92)";
  ctx.fillText("TARGET", tx, ty);
  ctx.textBaseline = "top";
  ctx.fillStyle = "rgba(230,240,255,0.85)";
  ctx.fillText(formatSI_m(distMeters), tx, ty);
  ctx.restore();
}

export function formatSI_m(x) {
  const ax = Math.abs(x);
  if (ax >= 1e9) return (x / 1e9).toFixed(3) + " Gm";
  if (ax >= 1e6) return (x / 1e6).toFixed(3) + " Mm";
  if (ax >= 1e3) return (x / 1e3).toFixed(3) + " km";
  if (ax >= 1) return x.toFixed(2) + " m";
  if (ax >= 1e-3) return (x * 1e3).toFixed(2) + " mm";
  return x.toExponential(2) + " m";
}
