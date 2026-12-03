/* Syntetiske tak med kjent fasit. Kjør: node test/synthetic.test.js */
'use strict';
const RE = require('../js/roof-engine.js');

// deterministisk RNG
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
function gauss(r) { const u = Math.max(1e-12, r()), v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

/* Lager et syntetisk scenario.
 * roofFn(u, v) -> høyde over takfot (m) i bygningens lokale koordinater (u langs, v på tvers, origo i senter),
 *   eller null hvis utenfor taket.
 */
function makeScene({ size = 44, res = 0.25, rot = 0, eave = 3.0, roofFn, density = 4, noise = 0.03, seed = 1, extras = [] }) {
  const r = rng(seed);
  const E0 = 300000, N0 = 6650000; // senter
  const ground = (x, y) => 50 + 0.03 * (x - E0) + 0.015 * (y - N0); // skrånende terreng
  const g0 = ground(E0, N0);
  const cr = Math.cos(rot), sr = Math.sin(rot);
  const surface = (x, y) => {
    const dx = x - E0, dy = y - N0;
    const u = dx * cr + dy * sr, v = -dx * sr + dy * cr;
    let zz = ground(x, y);
    const rf = roofFn(u, v);
    if (rf !== null) zz = Math.max(zz, g0 + eave + rf);
    for (const ex of extras) { const e = ex(u, v, x, y); if (e !== null) zz = Math.max(zz, g0 + e); }
    return zz;
  };
  // punktsky
  const pts = [];
  const nPts = Math.round(size * size * density);
  for (let k = 0; k < nPts; k++) {
    const x = E0 - size / 2 + r() * size, y = N0 - size / 2 + r() * size;
    pts.push([x, y, surface(x, y) + gauss(r) * noise]);
  }
  // rutenett-hash
  const cell = 1.0, buckets = new Map();
  const key = (i, j) => i + ',' + j;
  for (const p of pts) { const k = key(Math.floor(p[0] / cell), Math.floor(p[1] / cell)); if (!buckets.has(k)) buckets.set(k, []); buckets.get(k).push(p); }
  const w = Math.round(size / res), h = w;
  const x0 = E0 - size / 2, y0 = N0 + size / 2;
  const z = new Float32Array(w * h);
  for (let rr = 0; rr < h; rr++) for (let cc = 0; cc < w; cc++) {
    const x = x0 + (cc + 0.5) * res, y = y0 - (rr + 0.5) * res;
    const bi = Math.floor(x / cell), bj = Math.floor(y / cell);
    const near = [];
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) { const b = buckets.get(key(bi + di, bj + dj)); if (b) near.push(...b); }
    near.sort((a, b) => (a[0] - x) ** 2 + (a[1] - y) ** 2 - ((b[0] - x) ** 2 + (b[1] - y) ** 2));
    const k4 = near.slice(0, 4);
    let sw = 0, sz = 0;
    for (const p of k4) { const d2 = (p[0] - x) ** 2 + (p[1] - y) ** 2 + 1e-4; const wt = 1 / d2; sw += wt; sz += wt * p[2]; }
    z[rr * w + cc] = sz / sw;
  }
  // DTM 1 m
  const dw = Math.round(size), dh = dw;
  const dz = new Float32Array(dw * dh);
  for (let rr = 0; rr < dh; rr++) for (let cc = 0; cc < dw; cc++) dz[rr * dw + cc] = ground(x0 + cc + 0.5, y0 - rr - 0.5);
  const toWorld = (u, v) => [E0 + u * cr - v * sr, N0 + u * sr + v * cr];
  return { dom: { z, w, h, x0, y0, res }, dtm: { z: dz, w: dw, h: dh, x0, y0, res: 1 }, toWorld, E0, N0 };
}

const D = Math.PI / 180;
function rectRing(toWorld, L, W) { return [[-L / 2, -W / 2], [L / 2, -W / 2], [L / 2, W / 2], [-L / 2, W / 2]].map(([u, v]) => toWorld(u, v)); }

const cases = [];

// 1. Saltak 12 x 9 m (vegger), 30°, utstikk 0.5 m, rotert 23°
cases.push((() => {
  const L = 12, W = 9, o = 0.5, th = 30 * D;
  const roofFn = (u, v) => (Math.abs(u) <= L / 2 + o && Math.abs(v) <= W / 2 + o) ? (W / 2 - Math.abs(v)) * Math.tan(th) : null;
  const projA = (L + 2 * o) * (W + 2 * o);
  return { name: 'Saltak 30° rotert 23°', rot: 23 * D, roofFn, L, W, truth: { area: projA / Math.cos(th), proj: projA, pitch: 30, eave: (L + 2 * o) * 2, ridge: L + 2 * o, type: 'Saltak' } };
})());

// 2. Valmtak 14 x 10, 22°, utstikk 0.6, rotert 41°
cases.push((() => {
  const L = 14, W = 10, o = 0.6, th = 22 * D;
  const Lo = L / 2 + o, Wo = W / 2 + o;
  const roofFn = (u, v) => (Math.abs(u) <= Lo && Math.abs(v) <= Wo) ? Math.min(Wo - Math.abs(v), Lo - Math.abs(u)) * Math.tan(th) - o * Math.tan(th) : null;
  const projA = (2 * Lo) * (2 * Wo);
  return { name: 'Valmtak 22° rotert 41°', rot: 41 * D, roofFn, L, W, truth: { area: projA / Math.cos(th), proj: projA, pitch: 22, eave: 2 * (2 * Lo + 2 * Wo), type: 'Valmtak' } };
})());

// 3. Pulttak 10 x 7, 12°, rotert 7°
cases.push((() => {
  const L = 10, W = 7, o = 0.4, th = 12 * D;
  const roofFn = (u, v) => (Math.abs(u) <= L / 2 + o && Math.abs(v) <= W / 2 + o) ? (v + W / 2 + o) * Math.tan(th) : null;
  const projA = (L + 2 * o) * (W + 2 * o);
  return { name: 'Pulttak 12° rotert 7°', rot: 7 * D, roofFn, L, W, truth: { area: projA / Math.cos(th), proj: projA, pitch: 12, eave: L + 2 * o, type: 'Pulttak' } };
})());

// 4. Flatt tak 16 x 11, 2° fall
cases.push((() => {
  const L = 16, W = 11, th = 2 * D;
  const roofFn = (u, v) => (Math.abs(u) <= L / 2 && Math.abs(v) <= W / 2) ? 3 + (u + L / 2) * Math.tan(th) : null;
  const projA = L * W;
  return { name: 'Flatt tak 2° rotert 15°', rot: 15 * D, roofFn, L, W, eave: 4, truth: { area: projA / Math.cos(th), proj: projA, pitch: 2, type: 'Flatt' } };
})());

// 5. Vinkelhus (L-form, to saltak 35°) med kilrenner
cases.push((() => {
  const th = 35 * D, t = Math.tan(th);
  // fløy A: u i [-8,8], v i [-4.5,4.5], møne langs u
  // fløy B: u i [2.5,11.5]?? -> la B gå i v-retning: u i [0,9] (bredde 9), v i [0,14], møne langs v ved u=4.5
  const A = (u, v) => (Math.abs(u) <= 8 && Math.abs(v) <= 4.5) ? (4.5 - Math.abs(v)) * t : -Infinity;
  const B = (u, v) => (u >= 0 && u <= 9 && v >= 0 && v <= 14) ? (4.5 - Math.abs(u - 4.5)) * t : -Infinity;
  const roofFn = (u, v) => { const m = Math.max(A(u, v), B(u, v)); return m === -Infinity ? null : m; };
  // fasit: numerisk integrasjon av skråareal = projisert / cos(35) (alle flater har samme helning)
  let cnt = 0; const st = 0.02;
  for (let u = -9; u <= 10; u += st) for (let v = -5; v <= 15; v += st) if (roofFn(u, v) !== null) cnt++;
  const projA = cnt * st * st;
  return { name: 'Vinkelhus 35° (kilrenner)', rot: 12 * D, roofFn, L: 20, W: 20, truth: { area: projA / Math.cos(th), proj: projA, pitch: 35, type: 'Vinkeltak' } };
})());

// 6. Saltak 38° med pipe og tre inntil hjørnet, utstikk 0.5
cases.push((() => {
  const L = 11, W = 8, o = 0.5, th = 38 * D, t = Math.tan(th);
  const roofFn = (u, v) => (Math.abs(u) <= L / 2 + o && Math.abs(v) <= W / 2 + o) ? (W / 2 - Math.abs(v)) * t : null;
  const chimney = (u, v) => (Math.abs(u - 2) < 0.4 && Math.abs(v - 0.8) < 0.4) ? 3 + (W / 2 - 0.8) * t + 1.0 : null;
  // trekrone: ru overflate (greiner/løv gir høy lokal variasjon i laserdata)
  const tree = (u, v) => { const d = Math.hypot(u - (L / 2 + 2.5), v - (W / 2 + 2.0)); if (d >= 2.6) return null; const hsh = Math.sin(u * 12.9898 + v * 78.233) * 43758.5453; return 8 - d * 1.2 + 0.9 * (hsh - Math.floor(hsh) - 0.5) + 0.5 * Math.sin(u * 7) * Math.cos(v * 5); };
  const projA = (L + 2 * o) * (W + 2 * o);
  return { name: 'Saltak 38° + pipe + tre', rot: -18 * D, roofFn, extras: [chimney, tree], L, W, truth: { area: projA / Math.cos(th), proj: projA, pitch: 38, type: 'Saltak' } };
})());

// 7. Samme saltak 30° men med 1 m data (reserveløsning)
cases.push(Object.assign({}, cases[0], { name: 'Saltak 30° – 1 m-data', res: 1.0, density: 2 }));

// 8. Saltak 35° med ark (pulttak 10°) – fasit integrert numerisk = 156,4 m²
cases.push((() => {
  const L = 12, W = 9, o = 0.5, t = Math.tan(35 * D);
  const roofFn = (u, v) => {
    if (!(Math.abs(u) <= L / 2 + o && Math.abs(v) <= W / 2 + o)) return null;
    let zz = (W / 2 - Math.abs(v)) * t;
    if (u > -2.5 && u < 1.5 && v < -0.5 && v > -3.5) zz = Math.max(zz, 2.6 + (v + 0.5) * Math.tan(10 * D));
    return zz;
  };
  return { name: 'Saltak 35° med ark', rot: 31 * D, roofFn, L, W, truth: { area: 156.4, proj: (L + 2 * o) * (W + 2 * o), pitch: 35, type: 'Saltak' } };
})());

// 9. Valmtak ved lav punkttetthet (2 pkt/m², 5 cm støy)
cases.push(Object.assign({}, cases[1], { name: 'Valmtak 22° lav tetthet', density: 2, noise: 0.05 }));

// ---------- Scenarier fra brukertest: terrasse, garasje, tomannsbolig, nabohus ----------
function rect(toWorld, u0, v0, u1, v1) { return [[u0, v0], [u1, v0], [u1, v1], [u0, v1], [u0, v0]].map(([u, v]) => toWorld(u, v)); }
const gable = (L, W, o, th, du = 0, dv = 0) => (u, v) => (Math.abs(u - du) <= L / 2 + o && Math.abs(v - dv) <= W / 2 + o) ? (W / 2 - Math.abs(v - dv)) * Math.tan(th) : null;
const GABLE_TRUTH = (12 + 1) * (9 + 1) / Math.cos(30 * D);
const scenarios = [
  {
    name: 'Saltak + hevet terrasse m/rekkverk',
    roofFn: gable(12, 9, 0.5, 30 * D),
    // terrasse 2,4 m over bakken (lavere enn takfot 2,7 m), sørsiden, 4 m dyp, rekkverk og møbler
    extras: [(u, v) => {
      if (u < -5 || u > 5 || v > -4.5 || v < -8.5) return null;
      const rail = (v < -8.35 || u < -4.85 || u > 4.85) ? 1.0 : 0;
      const furn = (Math.hypot(u - 1, v + 6.5) < 0.6) ? 0.75 : 0;
      return 2.4 + rail + furn;
    }],
    eave: 3.0, propRect: [-15, -14, 15, 12], truth: GABLE_TRUTH, expectParts: ['main', 'terrace'],
  },
  {
    name: 'Saltak + frittstående garasje',
    roofFn: gable(12, 9, 0.5, 30 * D),
    extras: [(u, v) => (u > 10 && u < 16 && v > -2 && v < 2) ? 2.7 : null],
    eave: 3.0, propRect: [-15, -14, 19, 12], truth: GABLE_TRUTH, expectParts: ['main', 'outbuilding'],
  },
  {
    name: 'Tomannsbolig, eiendomsgrense midt i',
    roofFn: gable(20, 9, 0.5, 30 * D),
    eave: 3.0, propRect: [-16, -12, 0, 12], seedUV: [-5, 0], truth: (10 + 0.5) * (9 + 1) / Math.cos(30 * D), expectParts: ['main'],
  },
  {
    name: 'To nabohus 3 m fra hverandre, hekk imellom (uten eiendom)',
    roofFn: (u, v) => { const a = gable(12, 9, 0.5, 30 * D)(u, v); if (a !== null) return a; return gable(12, 9, 0.5, 30 * D, 16, 0)(u, v); },
    extras: [(u, v) => (u > 6.6 && u < 9.4 && Math.abs(v) < 6) ? 1.8 + 0.35 * Math.sin(u * 9) * Math.cos(v * 7) : null],
    eave: 3.0, propRect: null, truth: GABLE_TRUTH, expectParts: ['main'],
  },
];

// ---------- Tak over tak (to møner / sprang) og tomannsboliger ----------
// Fasit integreres numerisk: synlig flate per komponent / cos(helning) + skjult stripe under overliggende utstikk.
function composite(comps) {
  return (u, v) => { let best = null; for (const c of comps) { const zz = c.z(u, v); if (zz !== null && (best === null || zz > best)) best = zz; } return best; };
}
function visibleArea(comps, u0, u1, v0, v1, st = 0.02) {
  let A = 0;
  for (let u = u0 + st / 2; u < u1; u += st) for (let v = v0 + st / 2; v < v1; v += st) {
    let best = -Infinity, th = 0;
    for (const c of comps) { const zz = c.z(u, v); if (zz !== null && zz > best) { best = zz; th = c.th; } }
    if (best > -Infinity) A += st * st / Math.cos(th);
  }
  return A;
}
const t30 = Math.tan(30 * D), t35 = Math.tan(35 * D), t15 = Math.tan(15 * D);
// S1: forskjøvet saltak – høy fløy A og lav fløy B langs samme mønelinje; A sitt gavlutstikk (0,5 m) går over B
const S1 = [
  { th: 30 * D, z: (u, v) => (u >= -8.5 && u <= 0.5 && Math.abs(v) <= 5) ? (4.5 - Math.abs(v)) * t30 : null },
  { th: 30 * D, z: (u, v) => (u >= 0 && u <= 7.5 && Math.abs(v) <= 4.5) ? -1.2 + (4.0 - Math.abs(v)) * t30 : null },
];
// S2: parallelle saltak – høyt hovedtak A, lavere saltak B på nordsiden; A sin takfot (0,5 m utstikk) går over B
const S2 = [
  { th: 35 * D, z: (u, v) => (Math.abs(u) <= 6.5 && Math.abs(v) <= 5) ? (4.5 - Math.abs(v)) * t35 : null },
  { th: 30 * D, z: (u, v) => (Math.abs(u) <= 6.5 && v >= 4.5 && v <= 11.5) ? -1.6 + (3.25 - Math.abs(v - 7.75)) * t30 : null },
];
// S3: pulttak i to nivåer – A stiger mot nord, B stiger mot sør og er lavere; A sin høye kant går 0,5 m over B
const S3 = [
  { th: 15 * D, z: (u, v) => (Math.abs(u) <= 6 && v >= -5.5 && v <= 0.5) ? (v + 5.5) * t15 : null },
  { th: 15 * D, z: (u, v) => (Math.abs(u) <= 6 && v >= 0 && v <= 5.5) ? (5.5 - v) * t15 - 0.9 : null },
];
// S4: saltak med sprang i sørflaten – øvre del går 0,5 m ut over nedre del (samme helning, 0,9 m lavere)
const S4 = [
  { th: 30 * D, z: (u, v) => (Math.abs(u) <= 6.5 && v >= -2.5 && v <= 5) ? (4.5 - Math.abs(v)) * t30 : null },
  { th: 30 * D, z: (u, v) => (Math.abs(u) <= 6.5 && v >= -5 && v <= -2.0) ? (4.5 - Math.abs(v)) * t30 - 0.9 : null },
];
scenarios.push(
  { name: 'To møner: forskjøvet saltak (lav fløy under gavlutstikk)', roofFn: composite(S1), eave: 3.0, propRect: [-15, -14, 15, 14], truth: visibleArea(S1, -9, 8, -6, 6) + 0.5 * 9 / Math.cos(30 * D), hidden: 0.5 * 9 / Math.cos(30 * D), expectParts: ['main', 'annex'] },
  { name: 'To møner: parallelle saltak, øvre takfot over nedre tak', roofFn: composite(S2), eave: 3.0, propRect: [-15, -14, 15, 16], truth: visibleArea(S2, -7, 7, -6, 12) + 0.5 * 13 / Math.cos(30 * D), hidden: 0.5 * 13 / Math.cos(30 * D), expectParts: ['main', 'annex'] },
  { name: 'Pulttak i to nivåer (høy kant over lavt tak)', roofFn: composite(S3), eave: 3.0, propRect: [-15, -14, 15, 14], truth: visibleArea(S3, -7, 7, -6, 6) + 0.5 * 12 / Math.cos(15 * D), hidden: 0.5 * 12 / Math.cos(15 * D), expectParts: ['main', 'annex'] },
  { name: 'Saltak med sprang i takflaten (øvre del over nedre)', roofFn: composite(S4), eave: 3.0, propRect: [-15, -14, 15, 14], truth: visibleArea(S4, -7, 7, -6, 6) + 0.5 * 13 / Math.cos(30 * D), hidden: 0.5 * 13 / Math.cos(30 * D), expectParts: ['main', 'annex'] },
);
// Tomannsboliger: fasit = egen halvdel (deling midt i bygget, u = 0), med mindre annet er oppgitt
const HALF = (10 + 0.5) * (9 + 1) / Math.cos(30 * D);
const WHOLE20 = (20 + 1) * (9 + 1) / Math.cos(30 * D);
const twoHalves = (u, v) => {
  if (!(Math.abs(u) <= 10.5 && Math.abs(v) <= 5)) return null;
  return u < 0 ? (4.5 - Math.abs(v)) * t30 : 0.12 + (4.5 - Math.abs(v)) * Math.tan(31 * D); // høyre bolig litt høyere/brattere
};
scenarios.push(
  { name: 'Tomannsbolig, skjev grense 1 m fra midten (gjennomgående tak)', roofFn: gable(20, 9, 0.5, 30 * D), eave: 3.0, propPoly: [[-16, -12], [0.3, -12], [1.8, 12], [-16, 12]], seedUV: [-5, 0], truth: HALF, expectParts: ['main', 'neighbor'] },
  { name: 'Tomannsbolig, to halvdeler med hver sine flater (skjev grense)', roofFn: twoHalves, eave: 3.0, propPoly: [[-16, -12], [-1.2, -12], [2.5, 12], [-16, 12]], seedUV: [-5, 0], truth: HALF, expectParts: ['main', 'neighbor'] },
  { name: 'Enebolig, takutstikk 0,8 m over eiendomsgrensen', roofFn: gable(12, 9, 0.5, 30 * D), eave: 3.0, propRect: [-15, -14, 15, 4.2], truth: GABLE_TRUTH, expectParts: ['main'] },
  { name: 'Tomannsbolig på samme eiendom (to adresser)', roofFn: gable(20, 9, 0.5, 30 * D), eave: 3.0, propRect: [-16, -12, 16, 12], seedUV: [-5, 0], units: [[5, 0, true]], truth: WHOLE20, expectParts: ['main', 'neighbor'], neighborOn: true },
  { name: 'Tomannsbolig uten eiendomsdata, naboadresse på taket', roofFn: gable(20, 9, 0.5, 30 * D), eave: 3.0, propRect: null, seedUV: [-5, 0], units: [[5, 0, false]], truth: HALF, expectParts: ['main', 'neighbor'] },
);

// Trær inntil taket: trekrone over takfoten, og busk/tre med «plan» flekk inntil takkanten
const treeCrown = (cu, cv, rad, top) => (u, v) => {
  const d = Math.hypot(u - cu, v - cv);
  if (d >= rad) return null;
  const hsh = Math.sin(u * 12.9898 + v * 78.233) * 43758.5453;
  return top - d * 0.9 + 0.8 * (hsh - Math.floor(hsh) - 0.5) + 0.4 * Math.sin(u * 7) * Math.cos(v * 5);
};
// busk/tre inntil gavlen: avrundet krone som skrår jevnt ned mot kantene, ru overflate, ujevnt omriss
const bush = (u, v) => {
  const du = u - 8.6, dv = v + 0.3;
  const ang = Math.atan2(dv, du);
  const rad = 2.3 + 0.35 * Math.sin(3 * ang + 1) + 0.2 * Math.cos(5 * ang);
  const d = Math.hypot(du, dv);
  if (d >= rad) return null;
  const hsh = Math.sin(u * 12.9898 + v * 78.233) * 43758.5453;
  return 3.4 - 1.6 * (d / rad) * (d / rad) + 0.18 * (hsh - Math.floor(hsh) - 0.5) + 0.1 * Math.sin(u * 9) * Math.cos(v * 7);
};
scenarios.push(
  { name: 'Saltak, trekrone over takfoten (3 m av takrennen dekket)', roofFn: gable(12, 9, 0.5, 30 * D), extras: [treeCrown(1, -6.5, 3.2, 8.5)], eave: 3.0, propRect: [-15, -14, 15, 14], truth: GABLE_TRUTH, expectParts: ['main'], straightEave: true },
  { name: 'Saltak, busk inntil gavlen (skal ikke telle som tak)', roofFn: gable(12, 9, 0.5, 30 * D), extras: [bush], eave: 3.0, propRect: [-15, -14, 15, 14], truth: GABLE_TRUTH, expectParts: ['main'] },
);

module.exports = { makeScene, cases, scenarios, rect, rectRing, D };
if (require.main === module) {
let fails = 0;
for (const sc0 of scenarios) {
  const sc = makeScene({ res: 0.25, rot: 17 * D, roofFn: sc0.roofFn, extras: sc0.extras || [], eave: sc0.eave, density: 4, noise: 0.03, seed: 11, size: 48 });
  const seed = sc0.seedUV ? sc.toWorld(sc0.seedUV[0], sc0.seedUV[1]) : [sc.E0, sc.N0];
  const property = sc0.propPoly ? [sc0.propPoly.concat([sc0.propPoly[0]]).map(([u, v]) => sc.toWorld(u, v))] : sc0.propRect ? [rect(sc.toWorld, ...sc0.propRect)] : null;
  const units = (sc0.units || []).map(([u, v, same]) => { const [E, N] = sc.toWorld(u, v); return { E, N, label: 'Nabo', sameProperty: same }; });
  const r = RE.analyzeRoof({ dom: sc.dom, dtm: sc.dtm, footprint: null, property, seed, units });
  if (!r.ok) { console.log('FEIL', sc0.name, r.error); fails++; continue; }
  const kinds = r.parts.map((p) => p.kind + (p.on ? '✓' : '✗') + ' ' + p.area.toFixed(0) + 'm²');
  const okArea = Math.abs(r.totalArea - sc0.truth) <= 2 * r.sigArea;
  const okParts = sc0.expectParts.every((k) => r.parts.some((p) => p.kind === k)) && r.parts.filter((p) => p.on).every((p) => p.kind === 'main' || p.kind === 'annex' || (p.kind === 'neighbor' && sc0.neighborOn));
  // avkrysning: alle deler på skal gi summen av delene
  const all = RE.summarize(r, r.parts.map((p) => p.no));
  const partSum = r.parts.reduce((t, p) => t + p.area, 0);
  if (Math.abs(all.totalArea - partSum) > 0.5) { console.log('      AVVIK avkrysning: alle deler', all.totalArea.toFixed(1), 'vs sum', partSum.toFixed(1)); fails++; }
  if (!(okArea && okParts)) fails++;
  console.log(`${okArea && okParts ? 'OK  ' : 'AVVIK'} ${sc0.name.padEnd(52)} valgt areal ${r.totalArea.toFixed(1)} (fasit ${sc0.truth.toFixed(1)}, ${((r.totalArea / sc0.truth - 1) * 100).toFixed(2)} %) ±${(2 * r.sigArea).toFixed(1)} | deler: ${kinds.join(', ')}${r.warnings.length ? ' | ' + r.warnings.join(' / ') : ''}`);
}

for (const tc of cases) {
  const sc = makeScene({ res: tc.res || 0.25, rot: tc.rot, roofFn: tc.roofFn, extras: tc.extras || [], eave: tc.eave || 3.0, density: tc.density || 4, noise: tc.noise || 0.03, seed: 7 });
  const fp = [rectRing(sc.toWorld, tc.L, tc.W)];
  const t0 = Date.now();
  // med omriss (vegglinjer)
  const r1 = RE.analyzeRoof({ dom: sc.dom, dtm: sc.dtm, footprint: tc.name.startsWith('Vinkel') ? null : fp, seed: [sc.E0, sc.N0] });
  const ms = Date.now() - t0;
  if (!r1.ok) { console.log('FEIL', tc.name, r1.error); fails++; continue; }
  const eA = (r1.totalArea / tc.truth.area - 1) * 100;
  const eP = (r1.projArea / tc.truth.proj - 1) * 100;
  const mainPitch = r1.mainPitch;
  // Krav: fasit innenfor rapportert 95 %-usikkerhet (±2σ), og vinkel innen ±1°
  const ok = Math.abs(r1.totalArea - tc.truth.area) <= 2 * r1.sigArea && Math.abs(mainPitch - tc.truth.pitch) < 1.0;
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'AVVIK'} ${tc.name.padEnd(30)} areal ${r1.totalArea.toFixed(1)} (fasit ${tc.truth.area.toFixed(1)}, ${eA >= 0 ? '+' : ''}${eA.toFixed(2)} %) ±${(2 * r1.sigArea).toFixed(1)} | proj ${eP >= 0 ? '+' : ''}${eP.toFixed(2)} % | vinkel ${mainPitch.toFixed(2)}° (fasit ${tc.truth.pitch}) | ${r1.roofType} | flater ${r1.facets.length} | takfot ${r1.eaveLength.toFixed(1)}${tc.truth.eave ? ' (fasit ' + tc.truth.eave.toFixed(1) + ')' : ''} | møne ${r1.ridgeLength.toFixed(1)} grat ${r1.hipLength.toFixed(1)} kil ${r1.valleyLength.toFixed(1)} | takfoth ${r1.eaveHeight.toFixed(2)} | ${ms} ms`);
  if (r1.warnings.length) console.log('      advarsler:', r1.warnings.join(' / '));

  // uten omriss (kun klikkpunkt) – skal gi samme resultat
  if (!tc.name.startsWith('Vinkel')) {
    const r2 = RE.analyzeRoof({ dom: sc.dom, dtm: sc.dtm, footprint: null, seed: [sc.E0, sc.N0] });
    if (!r2.ok) { console.log('      klikkmodus FEIL:', r2.error); fails++; }
    else {
      const e2 = (r2.totalArea / tc.truth.area - 1) * 100;
      const ok2 = Math.abs(r2.totalArea - tc.truth.area) <= 2 * r2.sigArea;
      if (!ok2) fails++;
      console.log(`      ${ok2 ? 'ok' : 'AVVIK'} klikkmodus: areal ${r2.totalArea.toFixed(1)} (${e2 >= 0 ? '+' : ''}${e2.toFixed(2)} %), vinkel ${r2.mainPitch.toFixed(2)}°, ${r2.roofType}`);
    }
  }
}
console.log(fails ? `\n${fails} avvik` : '\nAlle tester bestått');
process.exit(fails ? 1 : 0);
}
