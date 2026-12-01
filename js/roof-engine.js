/* Takanalyse fra laserdata (DOM/DTM).
 *
 * Fremgangsmåte
 *  1. nDSM = overflatemodell (DOM) – terrengmodell (DTM)  -> høyde over bakken per celle.
 *  2. Kandidatceller: > 1,2 m over bakken, innenfor analyseområdet.
 *  3. Lokalt plan (minste kvadraters metode) i et ~1,25 x 1,25 m vindu rundt hver celle.
 *  4. Regionvekst: celler med lik normalvektor og liten avstand til regionens plan
 *     blir én takflate. Regionplanet tilpasses fortløpende. Små regioner forkastes.
 *  5. Sammenslåing av nesten koplanare naboflater, re-tilordning av celler langs møner/grater.
 *  6. Utvalg av flater som hører til bygget (bygningsomriss eller sammenheng fra klikkpunkt).
 *  7. Takkant: konturlinje (marching squares, subpiksel) ved halv takfothøyde.
 *  8. Per flate: helning, retning, projisert og faktisk (skrått) areal, usikkerhet.
 *  9. Kanter: takfot (takrenne), gavl/vindski, toppkant; linjer: møne, grat, kilrenne.
 */
(function (root) {
  'use strict';

  const DEG = 180 / Math.PI;

  // ---------- geometri ----------
  function pointInPoly(x, y, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function inRings(x, y, rings) {
    // rings[0] = ytre, resten = hull
    if (!pointInPoly(x, y, rings[0])) return false;
    for (let k = 1; k < rings.length; k++) if (pointInPoly(x, y, rings[k])) return false;
    return true;
  }
  function distToSeg(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const L2 = dx * dx + dy * dy;
    let t = L2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
    t = Math.max(0, Math.min(1, t));
    const qx = ax + t * dx - px, qy = ay + t * dy - py;
    return Math.sqrt(qx * qx + qy * qy);
  }
  function distToRings(x, y, rings) {
    let d = Infinity;
    for (const ring of rings)
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
        d = Math.min(d, distToSeg(x, y, ring[j][0], ring[j][1], ring[i][0], ring[i][1]));
    return d;
  }
  function polyArea(p) {
    let s = 0;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) s += (p[j][0] + p[i][0]) * (p[j][1] - p[i][1]);
    return s / 2; // positiv = mot klokka (CCW) i et y-opp-system
  }
  function polyLength(p, closed) {
    let s = 0;
    const m = closed ? p.length : p.length - 1;
    for (let i = 0; i < m; i++) {
      const a = p[i], b = p[(i + 1) % p.length];
      s += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    return s;
  }
  // Douglas–Peucker for lukket ring
  function simplifyRing(ring, tol) {
    if (ring.length < 5) return ring.slice();
    // start i punktet lengst fra punkt 0 for stabilitet
    let far = 0, fd = -1;
    for (let i = 1; i < ring.length; i++) {
      const d = Math.hypot(ring[i][0] - ring[0][0], ring[i][1] - ring[0][1]);
      if (d > fd) { fd = d; far = i; }
    }
    const a = dp(ring.slice(0, far + 1), tol);
    const b = dp(ring.slice(far).concat([ring[0]]), tol);
    const out = a.slice(0, -1).concat(b.slice(0, -1));
    return out.length >= 3 ? out : ring.slice();
  }
  function dp(pts, tol) {
    if (pts.length <= 2) return pts.slice();
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [s, e] = stack.pop();
      let md = -1, mi = -1;
      for (let i = s + 1; i < e; i++) {
        const d = distToSeg(pts[i][0], pts[i][1], pts[s][0], pts[s][1], pts[e][0], pts[e][1]);
        if (d > md) { md = d; mi = i; }
      }
      if (md > tol) { keep[mi] = 1; stack.push([s, mi], [mi, e]); }
    }
    return pts.filter((_, i) => keep[i]);
  }

  // ---------- statistikk ----------
  function percentile(arr, p) {
    if (!arr.length) return NaN;
    const a = Float64Array.from(arr).sort();
    const idx = Math.min(a.length - 1, Math.max(0, (a.length - 1) * p));
    const lo = Math.floor(idx), hi = Math.ceil(idx);
    return a[lo] + (a[hi] - a[lo]) * (idx - lo);
  }

  // Inkrementelle summer for planet z = a*x + b*y + c (lokale koordinater)
  function PlaneAcc() { this.n = 0; this.sx = 0; this.sy = 0; this.sz = 0; this.sxx = 0; this.sxy = 0; this.syy = 0; this.sxz = 0; this.syz = 0; this.szz = 0; }
  PlaneAcc.prototype.add = function (x, y, z) {
    this.n++; this.sx += x; this.sy += y; this.sz += z;
    this.sxx += x * x; this.sxy += x * y; this.syy += y * y;
    this.sxz += x * z; this.syz += y * z; this.szz += z * z;
  };
  PlaneAcc.prototype.merge = function (o) {
    for (const k of ['n', 'sx', 'sy', 'sz', 'sxx', 'sxy', 'syy', 'sxz', 'syz', 'szz']) this[k] += o[k];
  };
  // Løser normallikningene. Returnerer {a,b,c,rms,cov} eller null
  PlaneAcc.prototype.solve = function () {
    const n = this.n;
    if (n < 3) return null;
    const mx = this.sx / n, my = this.sy / n, mz = this.sz / n;
    const Sxx = this.sxx - n * mx * mx, Sxy = this.sxy - n * mx * my, Syy = this.syy - n * my * my;
    const Sxz = this.sxz - n * mx * mz, Syz = this.syz - n * my * mz, Szz = this.szz - n * mz * mz;
    const det = Sxx * Syy - Sxy * Sxy;
    if (Math.abs(det) < 1e-12) return null;
    const a = (Sxz * Syy - Syz * Sxy) / det;
    const b = (Syz * Sxx - Sxz * Sxy) / det;
    const c = mz - a * mx - b * my;
    const sse = Math.max(0, Szz - a * Sxz - b * Syz);
    const rms = Math.sqrt(sse / n);
    const s2 = n > 3 ? sse / (n - 3) : sse;
    // kovarians for (a,b)
    const varA = (s2 * Syy) / det, varB = (s2 * Sxx) / det, covAB = (-s2 * Sxy) / det;
    return { a, b, c, rms, varA, varB, covAB, n, mx, my, mz };
  };

  function normalOf(a, b) {
    const L = Math.sqrt(a * a + b * b + 1);
    return [-a / L, -b / L, 1 / L];
  }
  function angleBetween(n1, n2) {
    const d = Math.min(1, Math.abs(n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2]));
    return Math.acos(d) * DEG;
  }

  // ---------- konturer (marching squares) ----------
  // inside(i) -> bool for celle i; frac(iIn, iOut) -> andel [0..1] fra innsidesentrum mot utsidesentrum
  // Returnerer { loops: [[ [x,y], ... ]], area } i kartkoordinater.
  function contours(w, h, x0, y0, res, inside, frac) {
    const cx = (c) => x0 + (c + 0.5) * res;
    const cy = (r) => y0 - (r + 0.5) * res;
    const segs = [];
    let area = 0;
    const ins = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) ins[i] = inside(i) ? 1 : 0;
    const interp = (i1, i2, x1, y1, x2, y2) => {
      // punkt mellom senter i1 og i2 der grensen går
      let t;
      if (ins[i1]) t = frac(i1, i2); else t = 1 - frac(i2, i1);
      return [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t];
    };
    for (let r = 0; r < h - 1; r++) {
      for (let c = 0; c < w - 1; c++) {
        const iTL = r * w + c, iTR = iTL + 1, iBL = iTL + w, iBR = iBL + 1;
        const tl = ins[iTL], tr = ins[iTR], br = ins[iBR], bl = ins[iBL];
        const code = (tl << 3) | (tr << 2) | (br << 1) | bl;
        if (code === 0) continue;
        const xL = cx(c), xR = cx(c + 1), yT = cy(r), yB = cy(r + 1);
        if (code === 15) { area += res * res; continue; }
        const pTL = [xL, yT], pTR = [xR, yT], pBR = [xR, yB], pBL = [xL, yB];
        const eT = () => interp(iTL, iTR, xL, yT, xR, yT);
        const eR = () => interp(iTR, iBR, xR, yT, xR, yB);
        const eB = () => interp(iBR, iBL, xR, yB, xL, yB);
        const eL = () => interp(iBL, iTL, xL, yB, xL, yT);
        // Polygon av innside: gå rundt TL->TR->BR->BL
        const corners = [[tl, pTL, eT], [tr, pTR, eR], [br, pBR, eB], [bl, pBL, eL]];
        const saddle = code === 5 || code === 10;
        if (!saddle) {
          const poly = [];
          for (let k = 0; k < 4; k++) {
            const [inK, p, edge] = corners[k];
            const inN = corners[(k + 1) % 4][0];
            if (inK) poly.push(p);
            if (inK !== inN) poly.push(edge());
          }
          area += Math.abs(polyArea(poly));
        } else {
          // separerte hjørner (konservativt)
          for (let k = 0; k < 4; k++) {
            if (!corners[k][0]) continue;
            const prev = corners[(k + 3) % 4];
            const tri = [corners[k][1], corners[k][2](), prev[2]()];
            area += Math.abs(polyArea(tri));
          }
        }
        // Segmenter (konsekvent orientert: innsiden til høyre, dvs. med klokka rundt innsiden)
        const E = { T: eT, R: eR, B: eB, L: eL };
        const table = {
          1: [['L', 'B']], 2: [['B', 'R']], 3: [['L', 'R']], 4: [['R', 'T']],
          5: [['L', 'B'], ['R', 'T']], 6: [['B', 'T']], 7: [['L', 'T']], 8: [['T', 'L']],
          9: [['T', 'B']], 10: [['T', 'L'], ['B', 'R']], 11: [['T', 'R']], 12: [['R', 'L']],
          13: [['R', 'B']], 14: [['B', 'L']],
        };
        for (const [s, e] of table[code]) segs.push([E[s](), E[e]()]);
      }
    }
    return { loops: linkSegments(segs), area };
  }

  function linkSegments(segs) {
    const key = (p) => Math.round(p[0] * 1000) + ',' + Math.round(p[1] * 1000);
    const byStart = new Map();
    segs.forEach((s, i) => {
      const k = key(s[0]);
      if (!byStart.has(k)) byStart.set(k, []);
      byStart.get(k).push(i);
    });
    const used = new Uint8Array(segs.length);
    const loops = [];
    for (let i = 0; i < segs.length; i++) {
      if (used[i]) continue;
      const loop = [segs[i][0]];
      let cur = i;
      used[cur] = 1;
      let guard = 0;
      while (guard++ < segs.length + 5) {
        const end = segs[cur][1];
        const cand = byStart.get(key(end)) || [];
        let next = -1;
        for (const j of cand) if (!used[j]) { next = j; break; }
        if (next < 0) break;
        loop.push(segs[next][0]);
        used[next] = 1;
        cur = next;
      }
      if (loop.length >= 3) loops.push(loop);
    }
    return loops;
  }

  // ---------- kompassretning ----------
  const DIRS = ['N', 'NØ', 'Ø', 'SØ', 'S', 'SV', 'V', 'NV'];
  const DIR_NAMES = { N: 'nord', 'NØ': 'nordøst', 'Ø': 'øst', 'SØ': 'sørøst', S: 'sør', SV: 'sørvest', V: 'vest', NV: 'nordvest' };
  function compass(az) { return DIRS[Math.round((((az % 360) + 360) % 360) / 45) % 8]; }

  // =================================================================
  function analyzeRoof(input) {
    const { dom, dtm } = input;
    const footprint = input.footprint || null; // [ring, hole...] i UTM
    const others = input.others || []; // andre bygg [[ring...]...]
    const seed = input.seed || null; // [x,y]
    const conv = input.convergence || 0; // grader
    const P = Object.assign({
      minHeight: 1.2, // m over bakken for kandidat
      buffer: 3.0, // m rundt omriss som analyseres
      keepBuffer: 0.75, // m rundt omriss for "innenfor"
      pointDensity: 2.0, // pkt/m² i laserskanningen (konservativ verdi for usikkerhet)
      edgeSigma: 0.05, // m: usikkerhet i takkantens posisjon (systematisk)
    }, input.params || {});

    const { w, h, x0, y0, res } = dom;
    const N = w * h;
    const z = dom.z;
    const cx = (i) => x0 + ((i % w) + 0.5) * res;
    const cy = (i) => y0 - (Math.floor(i / w) + 0.5) * res;
    const warnings = [];

    // --- 1. terreng og nDSM
    const ground = new Float32Array(N);
    const sampleDTM = (x, y) => {
      const fc = (x - dtm.x0) / dtm.res - 0.5, fr = (dtm.y0 - y) / dtm.res - 0.5;
      let c0 = Math.floor(fc), r0 = Math.floor(fr);
      c0 = Math.max(0, Math.min(dtm.w - 2, c0)); r0 = Math.max(0, Math.min(dtm.h - 2, r0));
      const tx = Math.max(0, Math.min(1, fc - c0)), ty = Math.max(0, Math.min(1, fr - r0));
      const g = (r, c) => dtm.z[r * dtm.w + c];
      let v00 = g(r0, c0), v01 = g(r0, c0 + 1), v10 = g(r0 + 1, c0), v11 = g(r0 + 1, c0 + 1);
      const vals = [v00, v01, v10, v11].filter(isFinite);
      if (!vals.length) return NaN;
      const m = vals.reduce((s, v) => s + v, 0) / vals.length;
      if (!isFinite(v00)) v00 = m; if (!isFinite(v01)) v01 = m; if (!isFinite(v10)) v10 = m; if (!isFinite(v11)) v11 = m;
      return (v00 * (1 - tx) + v01 * tx) * (1 - ty) + (v10 * (1 - tx) + v11 * tx) * ty;
    };
    const hgt = new Float32Array(N);
    let nanCount = 0;
    for (let i = 0; i < N; i++) {
      ground[i] = sampleDTM(cx(i), cy(i));
      hgt[i] = z[i] - ground[i];
      if (!isFinite(hgt[i])) { hgt[i] = NaN; nanCount++; }
    }
    if (nanCount > N * 0.3) warnings.push('Mangler laserdata for deler av området.');

    // --- 2. analyseområde
    const inside = new Uint8Array(N); // innenfor omriss
    const nearIn = new Uint8Array(N); // innenfor omriss + keepBuffer
    const zone = new Uint8Array(N);
    const otherMask = new Uint8Array(N);
    const othersNear = others.filter(Boolean);
    for (let i = 0; i < N; i++) {
      const x = cx(i), y = cy(i);
      if (footprint) {
        const ins = inRings(x, y, footprint);
        let d = 0;
        if (!ins) d = distToRings(x, y, footprint);
        if (ins) inside[i] = 1;
        if (ins || d <= P.keepBuffer) nearIn[i] = 1;
        if (ins || d <= P.buffer) zone[i] = 1;
        if (!ins && zone[i]) {
          for (const o of othersNear) if (inRings(x, y, o)) { otherMask[i] = 1; zone[i] = 0; break; }
        }
      } else {
        zone[i] = 1;
      }
    }
    if (footprint) {
      let fpCells = 0, fpHigh = 0;
      for (let i = 0; i < N; i++) if (inside[i]) { fpCells++; if (hgt[i] > P.minHeight) fpHigh++; }
      if (fpCells > 0 && fpHigh / fpCells < 0.3) {
        return { ok: false, error: 'Laserdata viser ikke noe bygg innenfor omrisset. Bygget kan være nyere enn laserskanningen, eller omrisset er feil plassert. Prøv å klikke rett på taket i kartet.' };
      }
    }

    const cand = new Uint8Array(N);
    for (let i = 0; i < N; i++) if (zone[i] && hgt[i] > P.minHeight) cand[i] = 1;

    // --- 3. lokale plan i to skalaer:
    //  liten (≈1,25 m) for kantceller, stor (≈2,25 m) for stabile normaler og valg av startceller
    //  (avrundede møner/grater ved lav punkttetthet ser plane ut i lite vindu, men ikke i stort).
    function localPlanes(R) {
      const A = new Float32Array(N), B = new Float32Array(N), S = new Float32Array(N).fill(Infinity);
      const minN = Math.max(5, (2 * R + 1) * (2 * R + 1) * 0.5);
      for (let i = 0; i < N; i++) {
        if (!cand[i]) continue;
        const r0 = Math.floor(i / w), c0 = i % w;
        const acc = new PlaneAcc();
        for (let dr = -R; dr <= R; dr++) {
          const r = r0 + dr;
          if (r < 0 || r >= h) continue;
          for (let dc = -R; dc <= R; dc++) {
            const c = c0 + dc;
            if (c < 0 || c >= w) continue;
            const j = r * w + c;
            if (!cand[j]) continue;
            acc.add(dc * res, -dr * res, z[j] - z[i]);
          }
        }
        if (acc.n < minN) continue;
        const s = acc.solve();
        if (!s) continue;
        A[i] = s.a; B[i] = s.b; S[i] = s.rms;
      }
      return { A, B, S };
    }
    const R = Math.max(1, Math.round(0.6 / res));
    const RL = Math.max(R + 1, Math.round(1.1 / res));
    const small = localPlanes(R), large = localPlanes(RL);
    const la = small.A, lb = small.B, lres = small.S;
    const laL = large.A, lbL = large.B, lresL = large.S;

    // støynivå fra lokal residual
    const resVals = [], resValsL = [];
    // Støynivå estimeres fra cellene på selve bygget når omriss finnes (trær rundt gir ellers for høy verdi)
    let insideCand = 0;
    if (footprint) for (let i = 0; i < N; i++) if (cand[i] && inside[i]) insideCand++;
    const useInside = footprint && insideCand > 200;
    for (let i = 0; i < N; i++) {
      if (!cand[i] || (useInside && !inside[i])) continue;
      if (isFinite(lres[i])) resVals.push(lres[i]);
      if (isFinite(lresL[i])) resValsL.push(lresL[i]);
    }
    if (resVals.length < 20) return { ok: false, error: 'For få laserpunkter på taket til å beregne.' };
    const sigma = Math.max(0.01, percentile(resVals, 0.3));
    const sigmaL = Math.max(0.01, percentile(resValsL.length ? resValsL : resVals, 0.3));
    const seedTol = Math.min(0.15, Math.max(0.02, 1.5 * sigma));
    const seedTolL = Math.min(0.2, Math.max(0.025, 1.5 * sigmaL));
    const distTol = Math.min(0.3, Math.max(0.08, 4 * sigma));
    const angTol = res <= 0.5 ? 8 : 12;
    const minCells = Math.max(8, Math.round((res <= 0.5 ? 1.0 : 3.0) / (res * res)));

    // --- 4. regionvekst
    const label = new Int32Array(N).fill(-1);
    const order = [];
    for (let i = 0; i < N; i++) if (cand[i] && lresL[i] <= seedTolL && lres[i] <= 2 * seedTol) order.push(i);
    order.sort((p, q) => lresL[p] - lresL[q]);
    const regions = []; // {acc, plane}
    const ox = x0, oy = y0; // lokal origo
    const lx = (i) => cx(i) - ox, ly = (i) => cy(i) - oy;
    const nb8 = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
    const tried = new Uint8Array(N);
    for (const s0 of order) {
      if (label[s0] !== -1 || tried[s0]) continue;
      tried[s0] = 1;
      const id = regions.length;
      const acc = new PlaneAcc();
      // startplan fra lokalt plan (stort vindu)
      let pa = laL[s0], pb = lbL[s0], pc = z[s0] - pa * lx(s0) - pb * ly(s0);
      let pn = normalOf(pa, pb);
      const members = [s0];
      label[s0] = id;
      acc.add(lx(s0), ly(s0), z[s0]);
      const queue = [s0];
      let qi = 0, sinceRefit = 0;
      while (qi < queue.length) {
        const i = queue[qi++];
        const r0 = Math.floor(i / w), c0 = i % w;
        for (const [dr, dc] of nb8) {
          const r = r0 + dr, c = c0 + dc;
          if (r < 0 || r >= h || c < 0 || c >= w) continue;
          const j = r * w + c;
          if (!cand[j] || label[j] !== -1) continue;
          const d = Math.abs(z[j] - (pa * lx(j) + pb * ly(j) + pc));
          if (d > distTol) continue;
          // Celler svært nær planet godtas uansett lokal normal (møne/grat-celler har
          // "gjennomsnittsnormal"); ellers kreves lik normal.
          const smoothL = lresL[j] <= 2 * seedTolL && isFinite(lresL[j]);
          const smoothS = lres[j] <= 2.5 * seedTol && isFinite(lres[j]);
          if (smoothL) {
            // stabil normal: må stemme med regionens plan
            if (angleBetween(normalOf(laL[j], lbL[j]), pn) > angTol) continue;
          } else if (smoothS) {
            // nær kant/møne: liten-vindu-normal, eller svært nær planet
            if (d > 0.5 * distTol && angleBetween(normalOf(la[j], lb[j]), pn) > angTol) continue;
          } else if (d > 0.8 * distTol) continue; // kantcelle: kun avstand
          label[j] = id;
          members.push(j);
          acc.add(lx(j), ly(j), z[j]);
          queue.push(j);
          if (++sinceRefit >= Math.max(10, members.length * 0.25)) {
            const s = acc.solve();
            if (s) { pa = s.a; pb = s.b; pc = s.c; pn = normalOf(pa, pb); }
            sinceRefit = 0;
          }
        }
      }
      if (members.length < minCells) {
        for (const m of members) label[m] = -1;
        continue;
      }
      regions.push({ id, acc, members });
    }
    const solveRegion = (reg) => {
      const acc = new PlaneAcc();
      for (const m of reg.members) acc.add(lx(m), ly(m), z[m]);
      reg.acc = acc;
      reg.plane = acc.solve();
    };
    // re-indekser
    const relabel = () => {
      label.fill(-1);
      const keep = regions.filter((r) => r && r.members.length);
      keep.forEach((r, k) => { r.id = k; for (const m of r.members) label[m] = k; });
      regions.length = 0;
      keep.forEach((r) => regions.push(r));
    };
    relabel();
    regions.forEach(solveRegion);

    // --- 5. forbedring: re-tilordning, oppløsning av "mellomflater", sammenslåing (iterativt)
    const planeZ = (pl, i) => pl.a * lx(i) + pl.b * ly(i) + pl.c;
    const rebuild = () => {
      regions.forEach((r) => (r.members = []));
      for (let i = 0; i < N; i++) if (label[i] >= 0) regions[label[i]].members.push(i);
      relabel();
      regions.forEach(solveRegion);
    };
    // 5a. celler langs grenser flyttes til naboflaten som passer best
    const reassign = (passes) => {
      for (let pass = 0; pass < passes; pass++) {
        let moved = 0;
        for (let i = 0; i < N; i++) {
          const L = label[i];
          if (L < 0 || !regions[L].plane) continue;
          const r0 = Math.floor(i / w), c0 = i % w;
          let best = L, bd = Math.abs(z[i] - planeZ(regions[L].plane, i));
          for (const [dr, dc] of nb8) {
            const r = r0 + dr, c = c0 + dc;
            if (r < 0 || r >= h || c < 0 || c >= w) continue;
            const M = label[r * w + c];
            if (M < 0 || M === best || !regions[M].plane) continue;
            const d = Math.abs(z[i] - planeZ(regions[M].plane, i));
            if (d < bd - 0.01) { bd = d; best = M; }
          }
          if (best !== L) { label[i] = best; moved++; }
        }
        if (!moved) break;
        rebuild();
      }
    };
    const adjacencyList = () => {
      const adj = new Map();
      for (let i = 0; i < N; i++) {
        const L = label[i];
        if (L < 0) continue;
        const r0 = Math.floor(i / w), c0 = i % w;
        for (const [dr, dc] of nb8) {
          const r = r0 + dr, c = c0 + dc;
          if (r < 0 || r >= h || c < 0 || c >= w) continue;
          const M = label[r * w + c];
          if (M < 0 || M === L) continue;
          if (!adj.has(L)) adj.set(L, new Set());
          adj.get(L).add(M);
        }
      }
      return adj;
    };
    // 5b. flater som (nesten) helt kan forklares av naboflatene oppløses
    const dissolve = () => {
      const adj = adjacencyList();
      const largest = regions.reduce((m, r) => Math.max(m, r.members.length), 0);
      const order2 = regions.map((r, k) => k).sort((p, q) => regions[p].members.length - regions[q].members.length);
      let changed = false;
      const dissolved = new Uint8Array(regions.length);
      for (const k of order2) {
        const reg = regions[k];
        const n = reg.members.length;
        const tiny = n < Math.max(6 / (res * res), largest * 0.1);
        const mid = n < largest * 0.3;
        if (!tiny && !mid) continue;
        const tol = tiny ? 1.5 * distTol : 1.0 * distTol;
        const need = tiny ? 0.8 : 0.85;
        const nbs = Array.from(adj.get(k) || []).filter((m) => !dissolved[m] && regions[m].members.length > n && regions[m].plane);
        if (!nbs.length) continue;
        let fit = 0;
        const best = [];
        for (const i of reg.members) {
          let bd = Infinity, bm = -1;
          for (const m of nbs) { const d = Math.abs(z[i] - planeZ(regions[m].plane, i)); if (d < bd) { bd = d; bm = m; } }
          if (bd < tol) fit++;
          best.push([i, bm, bd]);
        }
        if (fit / n >= need) {
          for (const [i, m, d] of best) {
            if (d < 2 * distTol) { regions[m].members.push(i); label[i] = m; } else label[i] = -1;
          }
          reg.members = [];
          dissolved[k] = 1;
          changed = true;
        }
      }
      if (changed) { relabel(); regions.forEach(solveRegion); }
      return changed;
    };
    // 5c. naboflater med nesten lik normal og liten høydeforskjell langs felles grense slås sammen
    const merge = () => {
      let any = false;
      for (let iter = 0; iter < 30; iter++) {
        const bnd = new Map();
        for (let i = 0; i < N; i++) {
          const L = label[i];
          if (L < 0) continue;
          const r0 = Math.floor(i / w), c0 = i % w;
          for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
            const r = r0 + dr, c = c0 + dc;
            if (r < 0 || r >= h || c < 0 || c >= w) continue;
            const M = label[r * w + c];
            if (M < 0 || M === L) continue;
            const k = L < M ? L + ':' + M : M + ':' + L;
            if (!bnd.has(k)) bnd.set(k, []);
            bnd.get(k).push(i);
          }
        }
        let bestPair = null, bestScore = Infinity;
        for (const [k, cells] of bnd) {
          const [A, B] = k.split(':').map(Number);
          const pA = regions[A].plane, pB = regions[B].plane;
          if (!pA || !pB) continue;
          const ang = angleBetween(normalOf(pA.a, pA.b), normalOf(pB.a, pB.b));
          if (ang > 5) continue;
          let off = 0;
          for (const i of cells) off += Math.abs(planeZ(pA, i) - planeZ(pB, i));
          off /= cells.length;
          if (off < 0.5 * distTol) { const sc = ang + off * 10; if (sc < bestScore) { bestScore = sc; bestPair = [A, B]; } }
        }
        if (!bestPair) break;
        const [A, B] = bestPair;
        for (const m of regions[B].members) label[m] = A;
        regions[A].members = regions[A].members.concat(regions[B].members);
        regions[B].members = [];
        relabel();
        regions.forEach(solveRegion);
        any = true;
      }
      return any;
    };
    // 5d. uplasserte celler i møner/kilrenner (utglattet i laserdata) legges til nærmeste naboplan
    const absorb = () => {
      let q = [];
      for (let i = 0; i < N; i++) if (label[i] >= 0) q.push(i);
      let added = 0;
      for (let round = 0; round < 6 && q.length; round++) {
        const next = [];
        const cand2 = new Map();
        for (const i of q) {
          const r0 = Math.floor(i / w), c0 = i % w;
          for (const [dr, dc] of nb8) {
            const r = r0 + dr, c = c0 + dc;
            if (r < 0 || r >= h || c < 0 || c >= w) continue;
            const k = r * w + c;
            if (!cand[k] || label[k] >= 0) continue;
            const L = label[i];
            const d = Math.abs(z[k] - planeZ(regions[L].plane, k));
            const cur = cand2.get(k);
            if (d < 1.5 * distTol && (!cur || d < cur[1])) cand2.set(k, [L, d]);
          }
        }
        for (const [k, [L]] of cand2) { label[k] = L; next.push(k); added++; }
        q = next;
      }
      if (added) rebuild();
    };
    for (let it = 0; it < 4; it++) {
      reassign(2);
      const a = dissolve();
      const b = merge();
      if (!a && !b) break;
    }
    absorb();
    reassign(2);
    if (!regions.length) return { ok: false, error: 'Fant ingen plane takflater. Taket kan være dekket av vegetasjon, eller bygget mangler i laserdata.' };

    // --- 6. velg flater som tilhører bygget
    const selected = new Uint8Array(regions.length);
    if (footprint) {
      regions.forEach((r, k) => {
        let inn = 0;
        for (const m of r.members) if (nearIn[m]) inn++;
        r.insideFrac = inn / r.members.length;
        if (r.insideFrac >= 0.5) selected[k] = 1;
      });
    } else {
      // fra klikkpunkt: nærmeste flate, deretter naboer via små gap
      let sx = seed ? seed[0] : x0 + (w * res) / 2, sy = seed ? seed[1] : y0 - (h * res) / 2;
      let bestK = -1, bd = Infinity;
      regions.forEach((r, k) => {
        for (const m of r.members) {
          const d = Math.hypot(cx(m) - sx, cy(m) - sy);
          if (d < bd) { bd = d; bestK = k; }
        }
      });
      if (bestK < 0 || bd > 8) return { ok: false, error: 'Fant ikke noe tak der du klikket. Klikk midt på taket.' };
      // naboskap med gap opptil ~0,6 m
      const gap = Math.max(1, Math.round(0.6 / res));
      const near = new Map();
      for (let i = 0; i < N; i++) {
        const L = label[i];
        if (L < 0) continue;
        const r0 = Math.floor(i / w), c0 = i % w;
        for (let dr = -gap; dr <= gap; dr++) for (let dc = -gap; dc <= gap; dc++) {
          const r = r0 + dr, c = c0 + dc;
          if (r < 0 || r >= h || c < 0 || c >= w) continue;
          const M = label[r * w + c];
          if (M < 0 || M === L) continue;
          if (!near.has(L)) near.set(L, new Set());
          near.get(L).add(M);
        }
      }
      const q = [bestK];
      selected[bestK] = 1;
      while (q.length) {
        const k = q.pop();
        for (const m of near.get(k) || []) if (!selected[m]) { selected[m] = 1; q.push(m); }
      }
      // Små flater som bare så vidt berører taket (typisk trekrone inntil hjørnet) tas ut:
      // krever at minst 20 % av flatens kantceller ligger inntil andre valgte flater.
      const largestSel = regions.reduce((m, r, k) => (selected[k] ? Math.max(m, r.members.length) : m), 0);
      regions.forEach((reg, k) => {
        if (!selected[k] || k === bestK || reg.members.length >= largestSel * 0.15) return;
        let bnd = 0, contact = 0;
        for (const i of reg.members) {
          const r0 = Math.floor(i / w), c0 = i % w;
          let isB = false;
          for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
            const r = r0 + dr, c = c0 + dc;
            if (r < 0 || r >= h || c < 0 || c >= w || label[r * w + c] !== k) { isB = true; break; }
          }
          if (!isB) continue;
          bnd++;
          let touch = false;
          for (let dr = -gap; dr <= gap && !touch; dr++) for (let dc = -gap; dc <= gap; dc++) {
            const r = r0 + dr, c = c0 + dc;
            if (r < 0 || r >= h || c < 0 || c >= w) continue;
            const M = label[r * w + c];
            if (M >= 0 && M !== k && selected[M]) { touch = true; break; }
          }
          if (touch) contact++;
        }
        const rms = reg.plane ? reg.plane.rms : 1;
        if (bnd && (contact / bnd < 0.2 || rms > Math.max(0.12, 3 * sigma))) selected[k] = 0;
      });
    }

    // --- 7. endelig takmaske
    const roof = new Uint8Array(N);
    for (let i = 0; i < N; i++) if (label[i] >= 0 && selected[label[i]]) roof[i] = 1;
    // Uplane kandidatceller (label < 0): pipe, vegetasjon over tak, takterrasse, små detaljer.
    // Sammenhengende grupper beholdes hvis de ligger på bygget.
    const free = (i) => cand[i] && label[i] < 0;
    const comp = new Int32Array(N).fill(-1);
    const keepComp = [];
    let compId = 0;
    for (let i = 0; i < N; i++) {
      if (!free(i) || comp[i] >= 0) continue;
      const cells = [i];
      comp[i] = compId;
      let touchRoof = 0, touchOut = 0, innside = 0;
      for (let qi = 0; qi < cells.length; qi++) {
        const j = cells[qi];
        if (inside[j]) innside++;
        const r0 = Math.floor(j / w), c0 = j % w;
        for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const r = r0 + dr, c = c0 + dc;
          if (r < 0 || r >= h || c < 0 || c >= w) { touchOut++; continue; }
          const k = r * w + c;
          if (roof[k] === 1) touchRoof++;
          else if (free(k)) { if (comp[k] < 0) { comp[k] = compId; cells.push(k); } }
          else touchOut++;
        }
      }
      let keep;
      if (footprint) keep = innside / cells.length >= 0.5 && touchRoof > 0;
      else keep = touchRoof > 0 && touchRoof / (touchRoof + touchOut) >= 0.6;
      keepComp[compId] = keep;
      compId++;
    }
    let objectCells = 0;
    for (let i = 0; i < N; i++) if (comp[i] >= 0 && keepComp[comp[i]]) { roof[i] = 2; objectCells++; }
    // Kantbånd: overgangen takkant -> bakke i laserdata (fallende høyde, opptil ~1 m ut).
    // Tas med slik at takkanten kan plasseres med subpiksel-interpolasjon på reelle høyder.
    {
      const maxSteps = Math.max(1, Math.round(1.0 / res));
      const dist = new Int16Array(N).fill(-1);
      const q = [];
      for (let i = 0; i < N; i++) if (roof[i] === 1) { dist[i] = 0; q.push(i); }
      for (let qi = 0; qi < q.length; qi++) {
        const i = q[qi];
        if (dist[i] >= maxSteps) continue;
        const r0 = Math.floor(i / w), c0 = i % w;
        for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const r = r0 + dr, c = c0 + dc;
          if (r < 0 || r >= h || c < 0 || c >= w) continue;
          const k = r * w + c;
          if (roof[k] || dist[k] >= 0 || !cand[k] || otherMask[k]) continue;
          if (label[k] >= 0) continue; // plan som ikke hører til bygget
          if (z[k] > z[i] + 0.05) continue; // stigende = tre/annet, ikke takkant
          dist[k] = dist[i] + 1;
          roof[k] = 3;
          q.push(k);
        }
      }
    }

    // takfothøyde og endelig terskel for takkant
    const selCells = [];
    for (let i = 0; i < N; i++) if (roof[i] === 1) selCells.push(hgt[i]);
    if (selCells.length < minCells) return { ok: false, error: 'Taket er for lite eller utydelig i laserdata.' };
    const eaveGuess = percentile(selCells, 0.05);
    const T = Math.max(1.0, Math.min(2.5, 0.5 * eaveGuess)); // global referanse (rapporteres)
    // Lokal takkant-terskel: halv høyde av takplanet i cellen (eier = nærmeste plane flate)
    const hp = new Float32Array(N).fill(NaN);
    {
      const own0 = new Int32Array(N).fill(-1);
      const q0 = [];
      for (let i = 0; i < N; i++) if (roof[i] === 1) { own0[i] = label[i]; q0.push(i); }
      for (let qi = 0; qi < q0.length; qi++) {
        const i = q0[qi];
        const r0 = Math.floor(i / w), c0 = i % w;
        for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const r = r0 + dr, c = c0 + dc;
          if (r < 0 || r >= h || c < 0 || c >= w) continue;
          const k = r * w + c;
          if (roof[k] && own0[k] < 0) { own0[k] = own0[i]; q0.push(k); }
        }
      }
      for (let i = 0; i < N; i++) {
        if (!roof[i] || own0[i] < 0) continue;
        hp[i] = planeZ(regions[own0[i]].plane, i) - ground[i];
        if (!(hgt[i] > Math.max(1.0, 0.5 * hp[i]))) roof[i] = 0;
      }
    }
    // fjern løse biter: behold sammenhengende komponenter som inneholder valgte flater
    {
      const seen = new Uint8Array(N);
      let bestSize = 0;
      const compsList = [];
      for (let i = 0; i < N; i++) {
        if (!roof[i] || seen[i]) continue;
        const cells = [i]; seen[i] = 1;
        for (let qi = 0; qi < cells.length; qi++) {
          const j = cells[qi];
          const r0 = Math.floor(j / w), c0 = j % w;
          for (const [dr, dc] of nb8) {
            const r = r0 + dr, c = c0 + dc;
            if (r < 0 || r >= h || c < 0 || c >= w) continue;
            const k = r * w + c;
            if (roof[k] && !seen[k]) { seen[k] = 1; cells.push(k); }
          }
        }
        compsList.push(cells);
        bestSize = Math.max(bestSize, cells.length);
      }
      for (const cells of compsList) {
        if (cells.length < Math.max(minCells, bestSize * 0.03)) for (const j of cells) roof[j] = 0;
      }
    }
    let touchesBorder = false;
    for (let i = 0; i < N; i++) {
      if (!roof[i]) continue;
      const r = Math.floor(i / w), c = i % w;
      if (r < 2 || c < 2 || r > h - 3 || c > w - 3) { touchesBorder = true; break; }
    }

    // tilordne uplane celler (pipe/vegetasjon) til nærmeste flate (multi-kilde BFS)
    const own = new Int32Array(N).fill(-1);
    const bq = [];
    for (let i = 0; i < N; i++) if (roof[i] === 1 && label[i] >= 0) { own[i] = label[i]; bq.push(i); }
    for (let qi = 0; qi < bq.length; qi++) {
      const i = bq[qi];
      const r0 = Math.floor(i / w), c0 = i % w;
      for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const r = r0 + dr, c = c0 + dc;
        if (r < 0 || r >= h || c < 0 || c >= w) continue;
        const k = r * w + c;
        if (roof[k] && own[k] < 0) { own[k] = own[i]; bq.push(k); }
      }
    }
    for (let i = 0; i < N; i++) if (roof[i] && own[i] < 0) roof[i] = 0;

    // --- 8. presist projisert areal (subpiksel takkant)
    const isRoof = (i) => roof[i] > 0;
    const edgeFrac = (iIn, iOut) => {
      const Tl = isFinite(hp[iIn]) ? Math.max(1.0, 0.5 * hp[iIn]) : T;
      const hi = hgt[iIn], ho = hgt[iOut];
      // utenfor-celle høyere enn terskelen = tre/annet bygg/ikke valgt flate: midtpunkt
      if (!isFinite(ho) || ho >= Tl) return 0.5;
      const t = (hi - Tl) / (hi - ho);
      return isFinite(t) ? Math.max(0.02, Math.min(0.98, t)) : 0.5;
    };
    const outline = contours(w, h, x0, y0, res, isRoof, edgeFrac);
    const projArea = outline.area;
    let roofCells = 0;
    for (let i = 0; i < N; i++) if (roof[i]) roofCells++;

    // --- 8b. endelig plantilpasning: kun indre celler (unngår utglatting ved møne og takfot),
    //          én runde med fjerning av avvikere (> 3 sigma)
    {
      const er = Math.max(1, Math.round(0.5 / res));
      for (const reg of regions) {
        if (!reg.members.length) continue;
        const id = reg.id;
        const interior = [];
        for (const i of reg.members) {
          if (roof[i] !== 1) continue;
          const r0 = Math.floor(i / w), c0 = i % w;
          let ok = true;
          for (let dr = -er; dr <= er && ok; dr++) for (let dc = -er; dc <= er; dc++) {
            const r = r0 + dr, c = c0 + dc;
            if (r < 0 || r >= h || c < 0 || c >= w) { ok = false; break; }
            const k = r * w + c;
            if (!(roof[k] === 1 && label[k] === id)) { ok = false; break; }
          }
          if (ok) interior.push(i);
        }
        const use = interior.length >= Math.max(30, reg.members.length * 0.3) ? interior : reg.members.filter((i) => roof[i] === 1);
        if (use.length < 10) continue;
        let acc = new PlaneAcc();
        for (const i of use) acc.add(lx(i), ly(i), z[i]);
        let pl = acc.solve();
        if (!pl) continue;
        const lim = 3 * Math.max(pl.rms, 0.01);
        acc = new PlaneAcc();
        for (const i of use) if (Math.abs(z[i] - planeZ(pl, i)) <= lim) acc.add(lx(i), ly(i), z[i]);
        const pl2 = acc.solve();
        if (pl2) reg.plane = pl2;
      }
    }

    // --- 9. flater
    const usedIds = Array.from(new Set(Array.from(own).filter((v) => v >= 0)));
    const facets = [];
    const bndCount = new Map();
    let bndTotal = 0;
    for (let i = 0; i < N; i++) {
      if (!roof[i]) continue;
      const r0 = Math.floor(i / w), c0 = i % w;
      let edge = false;
      for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const r = r0 + dr, c = c0 + dc;
        if (r < 0 || r >= h || c < 0 || c >= w || !roof[r * w + c]) { edge = true; break; }
      }
      if (edge) { bndCount.set(own[i], (bndCount.get(own[i]) || 0) + 1); bndTotal++; }
    }
    const dA = projArea - roofCells * res * res;
    for (const id of usedIds) {
      const reg = regions[id];
      const pl = reg.plane;
      let n = 0, nPlanar = 0, sumX = 0, sumY = 0;
      const zs = [];
      for (let i = 0; i < N; i++) {
        if (own[i] !== id) continue;
        n++;
        if (roof[i] === 1 && label[i] === id) { nPlanar++; zs.push(planeZ(pl, i)); }
        sumX += cx(i); sumY += cy(i);
      }
      if (!n) continue;
      const slope = Math.sqrt(pl.a * pl.a + pl.b * pl.b);
      const pitch = Math.atan(slope) * DEG;
      // nedoverbakke-retning i grid (a,b er stigning i x/y)
      const azGrid = slope > 1e-6 ? (Math.atan2(-pl.a, -pl.b) * DEG + 360) % 360 : 0;
      const az = (azGrid + conv + 360) % 360;
      const proj = n * res * res + (bndTotal > 0 ? (dA * (bndCount.get(id) || 0)) / bndTotal : 0);
      const cosT = 1 / Math.sqrt(1 + slope * slope);
      const area = proj / cosT;
      // usikkerhet i helning med effektivt antall uavhengige punkter
      const nEff = Math.max(4, Math.min(reg.plane.n, proj * P.pointDensity));
      const infl = Math.sqrt(reg.plane.n / nEff);
      let sigSlope = 0;
      if (slope > 1e-6) sigSlope = Math.sqrt(pl.a * pl.a * pl.varA + pl.b * pl.b * pl.varB + 2 * pl.a * pl.b * pl.covAB) / slope;
      else sigSlope = Math.sqrt((pl.varA + pl.varB) / 2);
      sigSlope *= infl;
      const sigPitch = (sigSlope / (1 + slope * slope)) * DEG;
      facets.push({
        id, nCells: n, planarCells: nPlanar,
        pitch, sigPitch, aspect: az, dir: slope > Math.tan(6 / DEG) ? compass(az) : 'flatt',
        projArea: proj, area, rms: pl.rms,
        cx: sumX / n, cy: sumY / n,
        zMin: zs.length ? percentile(zs, 0.02) : NaN, zMax: zs.length ? percentile(zs, 0.98) : NaN,
        plane: { a: pl.a, b: pl.b, c: pl.c },
      });
    }
    facets.sort((p, q) => q.area - p.area);
    facets.forEach((f, k) => (f.no = k + 1));
    const idToFacet = new Map(facets.map((f) => [f.id, f]));

    // polygon per flate (for kart)
    for (const f of facets) {
      const c = contours(w, h, x0, y0, res, (i) => own[i] === f.id, () => 0.5);
      f.rings = c.loops.map((l) => simplifyRing(l, Math.max(0.12, res * 0.6))).filter((l) => l.length >= 3);
    }

    // --- 10. takkanter
    const cellAt = (x, y) => {
      const c = Math.floor((x - x0) / res), r = Math.floor((y0 - y) / res);
      if (c < 0 || c >= w || r < 0 || r >= h) return -1;
      return r * w + c;
    };
    // 10a. Lengder per flate fra kantceller (robust mot "sagtakket" kontur):
    //  takfot = flatens kantceller med ikke-tak nedover; lengde = utstrekning langs flatens strøkretning.
    const clusteredExtent = (vals) => {
      if (!vals.length) return 0;
      vals.sort((p, q) => p - q);
      let sum = 0, start = vals[0], prev = vals[0];
      for (let k = 1; k < vals.length; k++) {
        if (vals[k] - prev > 1.0) { sum += prev - start + res; start = vals[k]; }
        prev = vals[k];
      }
      return sum + prev - start + res;
    };
    let eaveLength = 0, gableLength = 0, topLength = 0, flatBnd = 0, allBnd = 0;
    const eaveHeights = [];
    const step = 1.5 * res;
    for (const f of facets) {
      const sl = Math.hypot(f.plane.a, f.plane.b);
      const flat = f.pitch <= 6 || sl < 1e-6;
      const dx = flat ? 0 : -f.plane.a / sl, dy = flat ? 0 : -f.plane.b / sl;
      const sx = -dy, sy = dx;
      const eaveS = [], topS = [], gabP = [], gabM = [];
      for (let i = 0; i < N; i++) {
        if (!roof[i] || own[i] !== f.id) continue;
        const x = cx(i), y = cy(i);
        let isB = false;
        for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const r = Math.floor(i / w) + dr, c = (i % w) + dc;
          if (r < 0 || r >= h || c < 0 || c >= w || !roof[r * w + c]) { isB = true; break; }
        }
        if (!isB) continue;
        allBnd++;
        if (flat) { flatBnd++; continue; }
        const out = (ux, uy) => { const k = cellAt(x + ux * step, y + uy * step); return k < 0 || !roof[k]; };
        if (out(dx, dy)) { eaveS.push(x * sx + y * sy); if (isFinite(hp[i])) eaveHeights.push(hp[i]); }
        else if (out(-dx, -dy)) topS.push(x * sx + y * sy);
        else if (out(sx, sy)) gabP.push(x * dx + y * dy);
        else if (out(-sx, -sy)) gabM.push(x * dx + y * dy);
      }
      f.eaveLength = clusteredExtent(eaveS);
      f.topLength = clusteredExtent(topS);
      f.gableLength = flat ? 0 : (clusteredExtent(gabP) + clusteredExtent(gabM)) * Math.sqrt(1 + sl * sl);
      eaveLength += f.eaveLength; topLength += f.topLength; gableLength += f.gableLength;
    }

    // 10b. Kontur for visning: glattet og forenklet, segmenter klassifisert
    const smoothRing = (ring, k) => {
      if (ring.length < 2 * k + 3) return ring;
      return ring.map((_, i) => {
        let sx = 0, sy = 0;
        for (let j = -k; j <= k; j++) { const p = ring[(i + j + ring.length) % ring.length]; sx += p[0]; sy += p[1]; }
        return [sx / (2 * k + 1), sy / (2 * k + 1)];
      });
    };
    const simpTol = Math.max(0.25, res * 1.0);
    const loops = outline.loops
      .map((l) => simplifyRing(smoothRing(l, res <= 0.5 ? 1 : 0), simpTol))
      .filter((l) => l.length >= 3 && Math.abs(polyArea(l)) > 1);
    const edges = [];
    let perimeter = 0;
    const probe = Math.max(0.45, 0.8 * res);
    for (const loop of loops) {
      perimeter += polyLength(loop, true);
      for (let k = 0; k < loop.length; k++) {
        const A = loop[k], B = loop[(k + 1) % loop.length];
        const L = Math.hypot(B[0] - A[0], B[1] - A[1]);
        if (L < 0.05) continue;
        const ex = (B[0] - A[0]) / L, ey = (B[1] - A[1]) / L;
        let nx = -ey, ny = ex; // kandidat for innsiden
        const midx = (A[0] + B[0]) / 2, midy = (A[1] + B[1]) / 2;
        const hit = (sgn) => { for (const d of [probe, probe * 1.6, probe * 2.4]) { const c = cellAt(midx + sgn * nx * d, midy + sgn * ny * d); if (c >= 0 && roof[c]) return true; } return false; };
        if (!hit(1) && hit(-1)) { nx = -nx; ny = -ny; }
        const votes = new Map();
        const K = Math.max(2, Math.round(L / 0.3));
        for (let s = 0; s < K; s++) {
          const t = (s + 0.5) / K;
          for (const d of [probe, probe * 1.6, probe * 2.4]) {
            const ci = cellAt(A[0] + (B[0] - A[0]) * t + nx * d, A[1] + (B[1] - A[1]) * t + ny * d);
            if (ci >= 0 && roof[ci] && own[ci] >= 0) { votes.set(own[ci], (votes.get(own[ci]) || 0) + 1); break; }
          }
        }
        let fid = -1, bv = 0;
        for (const [id, v] of votes) if (v > bv) { bv = v; fid = id; }
        const f = idToFacet.get(fid);
        let type = 'ukjent';
        if (f) {
          if (f.pitch <= 6) type = 'flat';
          else {
            const sl = Math.hypot(f.plane.a, f.plane.b);
            const cosv = (-f.plane.a / sl) * -nx + (-f.plane.b / sl) * -ny;
            type = cosv > 0.6 ? 'takfot' : cosv < -0.6 ? 'topp' : 'gavl';
          }
        }
        edges.push({ a: A, b: B, length: L, type, facet: f ? f.no : null });
      }
    }
    const flatEdgeLength = allBnd ? perimeter * (flatBnd / allBnd) : 0;

    // --- 11. møne / grat / kilrenne
    const lines = [];
    {
      const pairs = new Map();
      for (let i = 0; i < N; i++) {
        if (!roof[i] || roof[i] !== 1) continue;
        const L = own[i];
        const r0 = Math.floor(i / w), c0 = i % w;
        for (const [dr, dc] of [[0, 1], [1, 0]]) {
          const r = r0 + dr, c = c0 + dc;
          if (r >= h || c >= w) continue;
          const j = r * w + c;
          if (roof[j] !== 1) continue;
          const M = own[j];
          if (M === L || M < 0 || L < 0) continue;
          const k = L < M ? L + ':' + M : M + ':' + L;
          if (!pairs.has(k)) pairs.set(k, []);
          pairs.get(k).push([(cx(i) + cx(j)) / 2, (cy(i) + cy(j)) / 2]);
        }
      }
      const minPts = Math.max(4, Math.round(0.8 / res));
      for (const [k, pts] of pairs) {
        if (pts.length < minPts) continue;
        const [A, B] = k.split(':').map(Number);
        const fA = idToFacet.get(A), fB = idToFacet.get(B);
        if (!fA || !fB) continue;
        const nA = normalOf(fA.plane.a, fA.plane.b), nB = normalOf(fB.plane.a, fB.plane.b);
        const ang = angleBetween(nA, nB);
        if (ang < 6) continue;
        // skjæringslinjens retning
        let vx = nA[1] * nB[2] - nA[2] * nB[1], vy = nA[2] * nB[0] - nA[0] * nB[2], vz = nA[0] * nB[1] - nA[1] * nB[0];
        const vh = Math.hypot(vx, vy);
        if (vh < 1e-6) continue;
        const ux = vx / vh, uy = vy / vh;
        let mn = Infinity, mx = -Infinity, mxs = 0, mys = 0;
        for (const p of pts) {
          const s = p[0] * ux + p[1] * uy;
          if (s < mn) mn = s; if (s > mx) mx = s;
          mxs += p[0]; mys += p[1];
        }
        mxs /= pts.length; mys /= pts.length;
        const Lh = mx - mn + res;
        const grade = Math.abs(vz) / vh;
        const L3 = Lh * Math.sqrt(1 + grade * grade);
        // konveks eller konkav: sammenlign planene et stykke inn mot flate A
        let px = fA.cx - mxs, py = fA.cy - mys;
        const along = px * ux + py * uy;
        px -= along * ux; py -= along * uy;
        const pl = Math.hypot(px, py) || 1;
        const qx = mxs + (px / pl) * 1.0 - ox, qy = mys + (py / pl) * 1.0 - oy;
        const zA = fA.plane.a * qx + fA.plane.b * qy + fA.plane.c;
        const zB = fB.plane.a * qx + fB.plane.b * qy + fB.plane.c;
        // Møne/grat = nedre omhylling av planene (B ligger over A på A-siden); kilrenne = øvre.
        const convex = zB > zA;
        let type;
        if (!convex) type = 'kilrenne';
        else if (Math.atan(grade) * DEG < 5) type = 'møne';
        else type = 'grat';
        // linjeendepunkter (horisontalt)
        const p1 = [mxs + (mn - (mxs * ux + mys * uy)) * ux, mys + (mn - (mxs * ux + mys * uy)) * uy];
        const p2 = [mxs + (mx - (mxs * ux + mys * uy)) * ux, mys + (mx - (mxs * ux + mys * uy)) * uy];
        lines.push({ type, length: L3, a: p1, b: p2, facets: [fA.no, fB.no], angle: ang });
      }
    }
    const lineSum = (t) => lines.filter((l) => l.type === t).reduce((s, l) => s + l.length, 0);

    // --- 12. høyder
    const groundVals = [], domVals = [], planeVals = [];
    for (let i = 0; i < N; i++) {
      if (!roof[i]) continue;
      if (isFinite(ground[i])) groundVals.push(ground[i]);
      domVals.push(z[i]);
      if (roof[i] === 1) planeVals.push(z[i]);
    }
    const groundLevel = percentile(groundVals, 0.5);
    const eaveHeight = eaveHeights.length ? percentile(eaveHeights, 0.5) : percentile(selCells, 0.05);
    const ridgeHeight = percentile(planeVals, 0.99) - groundLevel;
    const maxHeight = percentile(domVals, 0.998) - groundLevel;

    // --- 13. oppsummering
    const totalArea = facets.reduce((s, f) => s + f.area, 0);
    const mainFacets = facets.filter((f) => f.area >= Math.max(4, totalArea * 0.08));
    const byDir = {};
    for (const d of DIRS.concat(['flatt'])) byDir[d] = 0;
    for (const f of facets) byDir[f.dir] += f.area;
    // arealvektet hovedvinkel (median)
    const sortedMain = mainFacets.slice().sort((p, q) => p.pitch - q.pitch);
    let acc = 0, mainPitch = sortedMain.length ? sortedMain[0].pitch : 0;
    const mainTot = sortedMain.reduce((s, f) => s + f.area, 0);
    for (const f of sortedMain) { acc += f.area; if (acc >= mainTot / 2) { mainPitch = f.pitch; break; } }
    const maxPitch = mainFacets.reduce((m, f) => Math.max(m, f.pitch), 0);

    const roofType = classify(mainFacets, lines, facets);

    // usikkerhet
    const sigEdge = perimeter * P.edgeSigma;
    let sigPitchTerm = 0;
    for (const f of facets) {
      const t = Math.tan(f.pitch / DEG);
      sigPitchTerm += Math.pow(f.area * t * (f.sigPitch / DEG), 2);
    }
    const sigArea = Math.sqrt(sigEdge * sigEdge + sigPitchTerm);

    objectCells = 0;
    for (let i = 0; i < N; i++) if (roof[i] === 2) objectCells++;
    const planarShare = roofCells ? (roofCells - objectCells) / roofCells : 1;
    if (planarShare < 0.85) warnings.push(`${Math.round((1 - planarShare) * 100)} % av takflaten passer ikke på et plan (pipe, takterrasse, vegetasjon over taket e.l.). Arealet er tatt med, men kontroller i 3D-visningen.`);
    if (touchesBorder) warnings.push('Taket når kanten av datautsnittet – bygget kan være større enn analysert.');
    const meanRms = facets.length ? facets.reduce((s, f) => s + f.rms * f.nCells, 0) / facets.reduce((s, f) => s + f.nCells, 0) : NaN;
    if (meanRms > 0.15) warnings.push('Takflatene er ujevne i laserdata (høy planavvik). Helningen kan være mindre presis.');

    return {
      ok: true,
      res, T, sigma, distTol,
      totalArea, sigArea, projArea,
      mainPitch, maxPitch,
      roofType,
      facets, mainCount: mainFacets.length,
      byDir,
      edges, perimeter,
      eaveLength, gableLength, topLength, flatEdgeLength,
      lines, ridgeLength: lineSum('møne'), hipLength: lineSum('grat'), valleyLength: lineSum('kilrenne'),
      groundLevel, eaveHeight, ridgeHeight, maxHeight,
      outline: loops,
      planarShare, meanRms, touchesBorder,
      warnings,
      grid: { w, h, x0, y0, res, z, own, roof, ground },
    };
  }

  function classify(mainIn, lines, all) {
    const tot = all.reduce((s, f) => s + f.area, 0);
    // "Hovedflater" for typebestemmelse: minst 35 % av den største flaten (og minst 4 m²)
    const maxA = all.reduce((m, f) => Math.max(m, f.area), 0);
    const main = all.filter((f) => f.area >= Math.max(4, 0.35 * maxA));
    const n = main.length;
    if (!n) return 'Ukjent';
    const others = all.filter((f) => !main.includes(f));
    const valleys = lines.filter((l) => l.type === 'kilrenne' && l.length > 1.5).length;
    const hips = lines.filter((l) => l.type === 'grat' && l.length > 1.5).length;
    const angDiff = (p, q) => { const d = Math.abs(p - q) % 360; return d > 180 ? 360 - d : d; };
    const dormers = others.filter((f) => f.area >= 1.5 && f.pitch > 6).length;
    const extra = others.length ? ` + ${others.length} småflate${others.length > 1 ? 'r' : ''}` : '';
    if (main.every((f) => f.pitch <= 6)) return (n === 1 ? 'Flatt tak' : 'Flatt tak, flere nivåer') + extra;
    // mansard: to store flater med samme retning, der den bratteste ligger nederst
    for (const lo of main) for (const hi of main) {
      if (lo === hi) continue;
      if (angDiff(lo.aspect, hi.aspect) < 20 && lo.pitch - hi.pitch > 20 && lo.zMax <= hi.zMin + 0.5) return 'Mansardtak' + extra;
    }
    if (n === 1) return 'Pulttak' + extra;
    if (n === 2) {
      if (angDiff(main[0].aspect, main[1].aspect) > 150) return (dormers ? 'Saltak med ark/kvist' : 'Saltak') + extra;
      return 'Sammensatt tak' + extra;
    }
    if (valleys > 0) return 'Vinkeltak / sammensatt (med kilrenner)' + extra;
    if (hips >= 2 && n === 4) return 'Valmtak' + extra;
    if (hips >= 1 && n === 3) return 'Halvvalmet / valmtak' + extra;
    if (n <= 4 && hips === 0) return 'Saltak med tilbygg' + extra;
    return (n >= 8 ? 'Stort sammensatt tak' : 'Sammensatt tak') + extra;
  }

  const RoofEngine = { analyzeRoof, contours, simplifyRing, polyArea, pointInPoly, inRings, compass, DIR_NAMES, PlaneAcc };
  if (typeof module !== 'undefined' && module.exports) module.exports = RoofEngine;
  else root.RoofEngine = RoofEngine;
})(this);
