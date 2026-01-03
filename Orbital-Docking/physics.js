// physics.js
export const R_E = 6371e3;                 // m
export const MU  = 3.986004418e14;         // m^3/s^2

export const DOCK_DIST = 100.0;            // m
export const DOCK_DV   = 100.0;            // m/s

export function makeBody() {
  return { r:{x:0,y:0}, v:{x:0,y:0}, trail:[] };
}

export function gravAccel(r) {
  const rx = r.x, ry = r.y;
  const r2 = rx*rx + ry*ry;
  const rmag = Math.sqrt(r2);
  const fac = -MU / (r2 * rmag); // -mu/r^3
  return { x: fac*rx, y: fac*ry };
}

// Velocity-Verlet with optional extra acceleration (e.g. thrust)
export function stepVerlet(body, dt, extraA /* {x,y} or null */) {
  const a0g = gravAccel(body.r);
  const a0 = extraA ? { x: a0g.x + extraA.x, y: a0g.y + extraA.y } : a0g;

  body.r.x += body.v.x * dt + 0.5 * a0.x * dt*dt;
  body.r.y += body.v.y * dt + 0.5 * a0.y * dt*dt;

  const a1g = gravAccel(body.r);
  const a1 = extraA ? { x: a1g.x + extraA.x, y: a1g.y + extraA.y } : a1g;

  body.v.x += 0.5 * (a0.x + a1.x) * dt;
  body.v.y += 0.5 * (a0.y + a1.y) * dt;
}

// Ballistic prediction (gravity only) for future dashed trajectories
export function predictTrajectory(body, steps, dt) {
  let rx = body.r.x, ry = body.r.y;
  let vx = body.v.x, vy = body.v.y;
  const out = new Array(steps);

  for (let i=0;i<steps;i++) {
    const r2 = rx*rx + ry*ry;
    const rmag = Math.sqrt(r2);
    const fac0 = -MU / (r2 * rmag);
    const ax0 = fac0*rx, ay0 = fac0*ry;

    rx += vx*dt + 0.5*ax0*dt*dt;
    ry += vy*dt + 0.5*ay0*dt*dt;

    const r2n = rx*rx + ry*ry;
    const rmagN = Math.sqrt(r2n);
    const fac1 = -MU / (r2n * rmagN);
    const ax1 = fac1*rx, ay1 = fac1*ry;

    vx += 0.5*(ax0 + ax1)*dt;
    vy += 0.5*(ay0 + ay1)*dt;

    out[i] = { x: rx, y: ry };
  }
  return out;
}

export function orbitalElements2D(r, v) {
  const rx = r.x, ry = r.y, vx = v.x, vy = v.y;
  const rmag = Math.hypot(rx, ry);
  const vmag = Math.hypot(vx, vy);

  const h = rx*vy - ry*vx;
  const eps = 0.5*vmag*vmag - MU/rmag;
  const a = -MU/(2*eps);

  // e = (v×h)/mu - r/|r|
  const ex = (h * (-vy))/MU - rx/rmag;
  const ey = (h * ( vx))/MU - ry/rmag;
  const e = Math.hypot(ex, ey);

  let rp = NaN, ra = NaN, T = NaN;
  if (e < 1 && a > 0) {
    rp = a*(1-e);
    ra = a*(1+e);
    T = 2*Math.PI*Math.sqrt(a*a*a / MU);
  }
  return { a, e, h, eps, rp, ra, T };
}
