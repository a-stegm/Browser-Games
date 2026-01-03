// main.js
import {
  makeBody, stepVerlet, predictTrajectory,
  DOCK_DIST, DOCK_DV, R_E, MU,
  orbitalElements2D
} from "./physics.js";

import * as R from "./render.js";
import * as BG from "./background.js";
import { calculateHohmann } from "./optimals.js";

const canvas = document.getElementById("c");
const ctx = canvas.getContext("2d", { alpha: false });

R.resizeCanvas(canvas, ctx);
window.addEventListener("resize", () => R.resizeCanvas(canvas, ctx));

const hud = document.getElementById("hud");

// --- overlay DOM ids per your current index.html ---
const winOverlay = document.getElementById("win");
const restartWinBtn = document.getElementById("restartWin");

const lossOverlay = document.getElementById("loss");
const lossReasonEl = document.getElementById("lossReason");
const restartLossBtn = document.getElementById("restartLoss");

// Camera scale (px per meter)
const SCALE_MIN = 1 / 12000;
const SCALE_MAX = 1 / 2;      // 2 m/px at max zoom-in
let pxPerMeter = 1 / 1400;

// Game/ship parameters
const ROT_RATE = 1.7;      // rad/s
const THRUST_ACC = 20.0;   // m/s^2 (gamey)

// Integration control
const dtSim = 0.08;

// Trajectories
const MAX_TRAIL = 900;
const FUTURE_STEPS = 260;
const FUTURE_DT = 2.0;

// Marker frame physical sizes (scaled by zoom), with min px enforced in render
const SHIP_MARKER_PHYS = 250; // m
const TARG_MARKER_PHYS = 350; // m

// Loss conditions
const LOSS_EARTH_ALT = 300e3;   // m above surface
const LOSS_DOCK_DIST = 100.0;   // m
const LOSS_DOCK_DV = 100.0;   // m/s

// State
const ship = makeBody();
const target = makeBody();
let shipAngle = 0;  // inertial angle (rad)
let simTime = 0;
let timeWarp = 1;
let paused = false;
let won = false;
let lost = false;

// Scoring
let totalDv = 0;
let referenceScore = { totalDv: 0, time: 0 };

function randUniform(a, b) { return a + (b - a) * Math.random(); }
function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }

function hideOverlays() {
  if (winOverlay) winOverlay.style.display = "none";
  if (lossOverlay) lossOverlay.style.display = "none";
}

function showWin() {
  if (won || lost) return;
  won = true;
  paused = true;
  if (winOverlay) {
    winOverlay.style.display = "flex";
    const h1 = winOverlay.querySelector("h1");
    if (h1) h1.textContent = "Docking Success ✅";

    // Find or create paragraph for stats
    let p = winOverlay.querySelector("p");
    if (!p) {
      p = document.createElement("p");
      winOverlay.querySelector(".card").insertBefore(p, winOverlay.querySelector("button"));
    }

    p.innerHTML = `
      Mission Time: <b>${(simTime / 60).toFixed(1)} min</b> <small>(Ref: ${(referenceScore.time / 60).toFixed(1)})</small><br>
      Delta-V Used: <b>${totalDv.toFixed(1)} m/s</b> <small>(Ref: ${referenceScore.totalDv.toFixed(1)})</small>
    `;
  }
}

function showLoss(reason) {
  if (lost || won) return;
  lost = true;
  paused = true;
  if (lossReasonEl) lossReasonEl.textContent = reason;
  if (lossOverlay) lossOverlay.style.display = "flex";
}

function reset() {
  simTime = 0;
  totalDv = 0;
  ship.trail.length = 0;
  target.trail.length = 0;
  won = false;
  lost = false;
  paused = false;
  hideOverlays();

  // Ship: circular ~400 km
  const alt = 400e3;
  const r0 = R_E + alt;
  ship.r.x = r0; ship.r.y = 0;
  const vCirc = Math.sqrt(MU / r0);
  ship.v.x = 0; ship.v.y = vCirc;
  shipAngle = Math.atan2(ship.v.y, ship.v.x);

  // Target: random prograde ellipse
  const rp = R_E + randUniform(250e3, 700e3);
  const ra = R_E + randUniform(700e3, 2600e3);
  const a = 0.5 * (rp + ra);
  const e = (ra - rp) / (ra + rp);

  const nu = randUniform(0, 2 * Math.PI);
  const r = a * (1 - e * e) / (1 + e * Math.cos(nu));
  const px = r * Math.cos(nu);
  const py = r * Math.sin(nu);

  const p = a * (1 - e * e);
  const vfac = Math.sqrt(MU / p);
  const vx_p = -vfac * Math.sin(nu);
  const vy_p = vfac * (e + Math.cos(nu));

  target.r.x = px; target.r.y = py;
  target.v.x = vx_p; target.v.y = vy_p;

  // Ensure prograde (positive h)
  const h = target.r.x * target.v.y - target.r.y * target.v.x;
  if (h < 0) { target.v.x *= -1; target.v.y *= -1; }

  // Avoid spawn too close
  if (Math.hypot(target.r.x - ship.r.x, target.r.y - ship.r.y) < 50e3) {
    const tx = target.r.x, ty = target.r.y;
    target.r.x = -ty; target.r.y = tx;
    const tvx = target.v.x, tvy = target.v.y;
    target.v.x = -tvy; target.v.y = tvx;
  }

  // Calculate reference optimization (Hohmann)
  // Ship is at r0. Target effective altitude ~ a.
  // Note: Target is elliptical, so "a" is a reasonable approx for energy matching.
  referenceScore = calculateHohmann(r0, a, MU);
}
reset();

restartWinBtn?.addEventListener("click", reset);
restartLossBtn?.addEventListener("click", reset);

// Input
const keys = new Set();
window.addEventListener("keydown", (e) => {
  keys.add(e.key);
  if (["ArrowUp", "ArrowLeft", "ArrowRight", " "].includes(e.key)) e.preventDefault();

  if (e.key === "p" || e.key === "P") paused = !paused;
  if (e.key === "r" || e.key === "R") reset();

  // Time warp: 1..8 => 1×..128×
  if (e.key >= "1" && e.key <= "8") timeWarp = 1 << (parseInt(e.key, 10) - 1);

  if (e.key === "-" || e.key === "_") pxPerMeter = clamp(pxPerMeter * 0.88, SCALE_MIN, SCALE_MAX);
  if (e.key === "=" || e.key === "+") pxPerMeter = clamp(pxPerMeter * 1.14, SCALE_MIN, SCALE_MAX);
});
window.addEventListener("keyup", (e) => keys.delete(e.key));

// Wheel zoom
window.addEventListener("wheel", (e) => {
  e.preventDefault();
  const s = Math.exp(-e.deltaY * 0.0012);
  pxPerMeter = clamp(pxPerMeter * s, SCALE_MIN, SCALE_MAX);
}, { passive: false });

function thrustAccel() {
  const thrusting = keys.has("w") || keys.has("W") || keys.has("ArrowUp") || keys.has(" ");
  if (!thrusting) return { x: 0, y: 0 };
  return { x: THRUST_ACC * Math.cos(shipAngle), y: THRUST_ACC * Math.sin(shipAngle) };
}

function pushTrail(body) {
  body.trail.push({ x: body.r.x, y: body.r.y });
  if (body.trail.length > MAX_TRAIL) body.trail.shift();
}

function checkLoss(dist, relv) {
  if (won || lost) return;

  // 1) < 300 km altitude
  const shipAlt = Math.hypot(ship.r.x, ship.r.y) - R_E;
  if (shipAlt < LOSS_EARTH_ALT) {
    showLoss(`Too close to Earth: altitude ${(shipAlt / 1000).toFixed(1)} km (< ${(LOSS_EARTH_ALT / 1000).toFixed(0)} km)`);
    return true;
  }

  // 2) > 100 m/s within 100 m
  if (dist < LOSS_DOCK_DIST && relv > LOSS_DOCK_DV) {
    showLoss(`Unsafe docking: distance ${dist.toFixed(1)} m (< ${LOSS_DOCK_DIST} m), |Δv| ${relv.toFixed(1)} m/s (> ${LOSS_DOCK_DV} m/s)`);
    return true;
  }

  return false;
}

function checkWin(dist, relv) {
  if (!won && !lost && dist < DOCK_DIST && relv < DOCK_DV) {
    showWin();
    return true;
  }
  return false;
}

function renderHUD(dist, relv) {
  const shipAlt = Math.hypot(ship.r.x, ship.r.y) - R_E;
  const targAlt = Math.hypot(target.r.x, target.r.y) - R_E;

  const elS = orbitalElements2D(ship.r, ship.v);
  const elT = orbitalElements2D(target.r, target.v);

  const thrusting = keys.has("w") || keys.has("W") || keys.has("ArrowUp") || keys.has(" ");
  const rotL = keys.has("a") || keys.has("A") || keys.has("ArrowLeft");
  const rotR = keys.has("d") || keys.has("D") || keys.has("ArrowRight");

  const dockOk = (dist < DOCK_DIST && relv < DOCK_DV);

  hud.innerHTML = `
    <div class="row">
      <span class="pill"><b>Mission time:</b> ${(simTime / 60).toFixed(2)} min</span>
      <span class="pill"><b>Warp:</b> ${timeWarp}×</span>
      <span class="pill"><b>Zoom:</b> ${(1 / pxPerMeter).toFixed(0)} m/px</span>
      <span class="pill"><b>Paused:</b> ${paused ? "yes" : "no"}</span>
    </div>
    <div class="row">
      <span class="pill"><b>Status:</b> ${won ? "✅ DOCKED" : (lost ? "❌ LOST" : (dockOk ? "✅ DOCK" : "…"))}
      (need < ${DOCK_DIST} m & < ${DOCK_DV} m/s)</span>
    </div>
    <div class="row">
      <span class="pill"><b>Ship alt:</b> ${(shipAlt / 1000).toFixed(1)} km</span>
      <span class="pill"><b>Target alt:</b> ${(targAlt / 1000).toFixed(1)} km</span>
    </div>
    <div class="row">
      <span class="pill"><b>Ship orbit:</b> a=${(elS.a / 1000).toFixed(1)} km, e=${elS.e.toFixed(4)}</span>
      <span class="pill"><b>Target orbit:</b> a=${(elT.a / 1000).toFixed(1)} km, e=${elT.e.toFixed(4)}</span>
    </div>
    <div class="row" style="opacity:0.9">
      <span class="pill"><b>Input:</b> ${rotL ? "⟲" : ""}${rotR ? "⟳" : ""}${thrusting ? "🔥" : ""}${(!rotL && !rotR && !thrusting) ? "(none)" : ""}</span>
      <span class="pill"><b>Tip:</b> dashed future paths assume ballistic (no thrust).</span>
    </div>
  `;
}

// Main loop
let lastT = performance.now();
function frame(now) {
  const dtReal = (now - lastT) / 1000;
  lastT = now;

  if (!paused) {
    // attitude update
    const left = keys.has("a") || keys.has("A") || keys.has("ArrowLeft");
    const right = keys.has("d") || keys.has("D") || keys.has("ArrowRight");
    const turn = (right ? 1 : 0) - (left ? 1 : 0);
    shipAngle += turn * ROT_RATE * dtReal;

    const dtCoarse = Math.min(2.0, dtSim * Math.max(1, timeWarp / 16));
    let remaining = Math.min(dtReal * timeWarp, 0.5 * timeWarp);

    while (remaining > 0) {
      const dt = Math.min(dtCoarse, remaining);
      const aT = thrustAccel();

      // Accumulate dV
      if (aT.x !== 0 || aT.y !== 0) {
        const aMag = Math.hypot(aT.x, aT.y);
        totalDv += aMag * dt;
      }

      stepVerlet(ship, dt, aT);
      stepVerlet(target, dt, null);

      simTime += dt;
      remaining -= dt;

      // sample trails ~10 Hz
      if (Math.floor(simTime * 10) !== Math.floor((simTime - dt) * 10)) {
        pushTrail(ship);
        pushTrail(target);
      }

      // Evaluate conditions inside substeps (prevents tunneling)
      const dx = target.r.x - ship.r.x, dy = target.r.y - ship.r.y;
      const dist = Math.hypot(dx, dy);
      const dvx = target.v.x - ship.v.x, dvy = target.v.y - ship.v.y;
      const relv = Math.hypot(dvx, dvy);

      if (checkLoss(dist, relv)) break;
      if (checkWin(dist, relv)) break;
    }
  }

  const cam = R.makeCamera(ship, pxPerMeter);

  // --- Background (stars + Earth) ---
  BG.drawBackground(ctx, cam, ship, simTime);

  // --- GUI overlay grid (should NOT clear) ---
  R.drawGrid(ctx, cam, ship);

  // Compute dist/relv for rendering + HUD (ALWAYS in-scope)
  const dx = target.r.x - ship.r.x, dy = target.r.y - ship.r.y;
  const dist = Math.hypot(dx, dy);
  const dvx = target.v.x - ship.v.x, dvy = target.v.y - ship.v.y;
  const relv = Math.hypot(dvx, dvy);

  // Future predictions (ballistic)
  const shipFuture = predictTrajectory(ship, FUTURE_STEPS, FUTURE_DT);
  const targFuture = predictTrajectory(target, FUTURE_STEPS, FUTURE_DT);

  // Trails
  R.drawTrailFuture(ctx, targFuture, ship, cam, [255, 207, 122], 0.40);
  R.drawTrailFuture(ctx, shipFuture, ship, cam, [124, 214, 255], 0.34);
  R.drawTrailPast(ctx, target.trail, ship, cam, [255, 207, 122], 0.55);
  R.drawTrailPast(ctx, ship.trail, ship, cam, [124, 214, 255], 0.45);

  // On-screen positions
  const shipScreen = R.worldToScreen(ship.r, ship, cam);
  const targScreen = R.worldToScreen(target.r, ship, cam);

  // Target ring + icons
  R.drawDockingRing(ctx, targScreen, cam);
  R.drawTargetIcon(ctx, targScreen);
  R.drawShipTriangle(ctx, shipScreen, shipAngle, cam);

  // Frames/labels
  R.drawFrameWithLabels(
    ctx,
    targScreen,
    "TARGET",
    R.formatSI_m(dist),
    TARG_MARKER_PHYS * cam.pxPerMeter,
    "rgba(255,207,122,0.90)"
  );
  R.drawFrameWithLabels(
    ctx,
    shipScreen,
    "SHIP",
    "",
    SHIP_MARKER_PHYS * cam.pxPerMeter,
    "rgba(124,214,255,0.85)"
  );

  // Relative velocity & distance HUDs + offscreen arrow
  R.drawRelativeVelocityHUD(ship, target, cam);
  R.drawRelativeDistanceHUD(ship, target, cam);

  R.drawOffscreenArrow(ctx, cam, ship, target.r, dist);

  // HUD DOM
  renderHUD(dist, relv);

  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
