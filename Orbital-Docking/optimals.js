// optimals.js
// Heuristics for "ideal" transfer usage.

export function calculateHohmann(rStart, rEnd, mu) {
    // 1) semi-major axis of transfer orbit
    const at = (rStart + rEnd) / 2;

    // 2) Velocity at start orbit (assumed circular)
    const v1_circ = Math.sqrt(mu / rStart);

    // 3) Velocity at transfer periapsis (at rStart)
    // Vis-viva: v^2 = mu * (2/r - 1/a)
    const v_trans_peri = Math.sqrt(mu * (2 / rStart - 1 / at));

    // 4) First burn (delta-v 1)
    const dv1 = Math.abs(v_trans_peri - v1_circ);

    // 5) Velocity at transfer apoapsis (at rEnd)
    const v_trans_apo = Math.sqrt(mu * (2 / rEnd - 1 / at));

    // 6) Velocity at target orbit (assumed circular at rEnd to match energy)
    const v2_circ = Math.sqrt(mu / rEnd);

    // 7) Second burn (delta-v 2)
    const dv2 = Math.abs(v2_circ - v_trans_apo);

    // 8) Total Delta-V
    const totalDv = dv1 + dv2;

    // 9) Time of flight (half period of transfer orbit)
    // T = 2*pi * sqrt(a^3 / mu)
    const period = 2 * Math.PI * Math.sqrt(Math.pow(at, 3) / mu);
    const time = period / 2;

    return { totalDv, time };
}
