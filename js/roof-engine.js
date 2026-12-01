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
      propBuffer: 1.0, // m utenfor eiendomsgrensen som tas med (unøyaktige grenser, takutstikk)
      maxRadius: 35, // m rundt punktet når verken eiendom eller omriss finnes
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
    //  Med eiendomsgrense (teig): alt innenfor eiendommen (+ propBuffer) analyseres, slik at garasje/uthus
    //  på samme tomt også blir funnet. Uten teig: bygningsomriss + buffer, eller en radius rundt punktet.
    const property = input.property || null;
    const inside = new Uint8Array(N); // innenfor bygningsomriss
    const nearIn = new Uint8Array(N); // innenfor omriss + keepBuffer
    const inProp = new Uint8Array(N); // innenfor eiendommen (eksakt)
    const zone = new Uint8Array(N);
    const otherMask = new Uint8Array(N);
    const othersNear = others.filter(Boolean);
    for (let i = 0; i < N; i++) {
      const x = cx(i), y = cy(i);
      let insFp = false, dFp = Infinity;
      if (footprint) {
        insFp = inRings(x, y, footprint);
        dFp = insFp ? 0 : distToRings(x, y, footprint);
        if (insFp) inside[i] = 1;
        if (dFp <= P.keepBuffer) nearIn[i] = 1;
      }
      if (property) {
        const ip = inRings(x, y, property);
        if (ip) inProp[i] = 1;
        if (ip || distToRings(x, y, property) <= P.propBuffer) zone[i] = 1;
      } else if (footprint) {
        if (dFp <= P.buffer) zone[i] = 1;
        if (!insFp && zone[i]) for (const o of othersNear) if (inRings(x, y, o)) { otherMask[i] = 1; zone[i] = 0; break; }
      } else {
        zone[i] = !seed || Math.hypot(x - seed[0], y - seed[1]) <= P.maxRadius ? 1 : 0;
      }
    }
    if (footprint && !property) {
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
    // Utvalg: celler i omrisset, ellers nær punktet. Trær gir høy lokal residual; en lav persentil
    // representerer de plane takflatene.
    let insideCand = 0;
    if (footprint) for (let i = 0; i < N; i++) if (cand[i] && inside[i]) insideCand++;
    const useInside = footprint && insideCand > 200;
    const nearSeed = (i) => !seed || Math.hypot(cx(i) - seed[0], cy(i) - seed[1]) <= 12;
    for (let i = 0; i < N; i++) {
      if (!cand[i]) continue;
      if (useInside ? !inside[i] : !nearSeed(i)) continue;
      if (isFinite(lres[i])) resVals.push(lres[i]);
      if (isFinite(lresL[i])) resValsL.push(lresL[i]);
    }
    if (resVals.length < 20) for (let i = 0; i < N; i++) if (cand[i] && isFinite(lres[i])) { resVals.push(lres[i]); if (isFinite(lresL[i])) resValsL.push(lresL[i]); }
    if (resVals.length < 20) return { ok: false, error: 'For få laserpunkter på taket til å beregne.' };
    const sigma = Math.max(0.01, percentile(resVals, 0.2));
    const sigmaL = Math.max(0.01, percentile(resValsL.length ? resValsL : resVals, 0.2));
    const seedTol = Math.min(0.12, Math.max(0.02, 1.5 * sigma));
    const seedTolL = Math.min(0.15, Math.max(0.025, 1.5 * sigmaL));
    const distTol = Math.min(res <= 0.5 ? 0.22 : 0.3, Math.max(0.08, 4 * sigma));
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

    // --- 6. bygningsdeler
    //  Flater som møtes i møne/grat/kilrenne (planene skjærer hverandre langs grensen) hører til samme
    //  del. Sprang i høyde (vegg mellom nivåer) skiller deler: hovedtak, tilbygg, terrasse, garasje.
    const gap = Math.max(1, Math.round(0.6 / res));
    const rmsMax = Math.max(0.12, 3 * sigma);
    const candReg = regions.map((r) => !!(r.plane && r.members.length >= minCells && r.plane.rms <= rmsMax));
    const slopeOf = (k) => Math.hypot(regions[k].plane.a, regions[k].plane.b);
    const pairs = new Map(); // "A:B" -> { near: antall, mis: [plan-avvik ved grensen] }
    for (let i = 0; i < N; i++) {
      const L = label[i];
      if (L < 0 || !candReg[L]) continue;
      const r0 = Math.floor(i / w), c0 = i % w;
      for (let dr = 0; dr <= gap; dr++) for (let dc = -gap; dc <= gap; dc++) {
        if (dr === 0 && dc <= 0) continue;
        const r = r0 + dr, c = c0 + dc;
        if (r >= h || c < 0 || c >= w) continue;
        const j = r * w + c, M = label[j];
        if (M < 0 || M === L || !candReg[M]) continue;
        const key = L < M ? L + ':' + M : M + ':' + L;
        let o = pairs.get(key);
        if (!o) { o = { near: 0, mis: [], misGap: [] }; pairs.set(key, o); }
        const pA = regions[L].plane, pB = regions[M].plane;
        const mis = Math.abs((planeZ(pA, i) + planeZ(pA, j)) / 2 - (planeZ(pB, i) + planeZ(pB, j)) / 2);
        if (Math.abs(dr) <= 1 && Math.abs(dc) <= 1) { o.near++; if (o.mis.length < 600) o.mis.push(mis); }
        else if (o.misGap.length < 600) o.misGap.push(mis);
      }
    }
    const parent = regions.map((_, k) => k);
    const find = (k) => (parent[k] === k ? k : (parent[k] = find(parent[k])));
    const touchPairs = [];
    const regC = regions.map((r) => { let sx = 0, sy = 0; for (const m of r.members) { sx += cx(m); sy += cy(m); } return [sx / Math.max(1, r.members.length), sy / Math.max(1, r.members.length)]; });
    const flatReg = (k) => slopeOf(k) <= Math.tan(6 / DEG);
    const pitchedReg = (k) => slopeOf(k) >= Math.tan(10 / DEG);
    for (const [key, o] of pairs) {
      const [A, B] = key.split(':').map(Number);
      const tanSum = slopeOf(A) + slopeOf(B);
      let continuous;
      if (o.mis.length >= 3) continuous = percentile(o.mis, 0.5) < Math.max(0.4, res * tanSum);
      else continuous = o.misGap.length >= 3 && percentile(o.misGap, 0.5) < Math.max(0.4, 0.7 * tanSum);
      // Et skrått tak som drenerer ned mot en flat flate (terrasse, veranda, carport) er et sprang, ikke en kilrenne.
      if (continuous && ((flatReg(A) && pitchedReg(B)) || (flatReg(B) && pitchedReg(A)))) {
        const fl = flatReg(A) ? A : B, pt = fl === A ? B : A;
        const pl = regions[pt].plane, sl = slopeOf(pt);
        const down = [-pl.a / sl, -pl.b / sl];
        if ((regC[fl][0] - regC[pt][0]) * down[0] + (regC[fl][1] - regC[pt][1]) * down[1] > 0) continuous = false;
      }
      if (continuous) parent[find(A)] = find(B);
      else if (o.near >= Math.max(4, Math.round(1.0 / res))) touchPairs.push([A, B]); // minst ~1 m felles grense
    }
    const partOfRegion = regions.map((_, k) => (candReg[k] ? find(k) : -1));
    const partIds = Array.from(new Set(partOfRegion.filter((v) => v >= 0)));
    const partInfo = new Map(partIds.map((pid) => [pid, { pid, regions: [], cells: 0, inProp: 0, inFp: 0, hs: [], slopeW: 0, rmsW: 0, sx: 0, sy: 0 }]));
    regions.forEach((reg, k) => {
      const pid = partOfRegion[k];
      if (pid < 0) return;
      const P2 = partInfo.get(pid);
      P2.regions.push(k);
      for (const m of reg.members) {
        P2.cells++;
        if (inProp[m]) P2.inProp++;
        if (nearIn[m]) P2.inFp++;
        if (P2.hs.length < 4000) P2.hs.push(hgt[m]);
        P2.sx += cx(m); P2.sy += cy(m);
      }
      P2.slopeW += slopeOf(k) * reg.members.length;
      P2.rmsW += reg.plane.rms * reg.members.length;
    });
    // hoveddel
    let mainPid = -1;
    if (footprint) {
      let best = 0;
      for (const P2 of partInfo.values()) if (P2.inFp > best) { best = P2.inFp; mainPid = P2.pid; }
    }
    if (mainPid < 0 && seed) {
      let bd = Infinity;
      regions.forEach((reg, k) => {
        if (partOfRegion[k] < 0) return;
        for (const m of reg.members) { const d = Math.hypot(cx(m) - seed[0], cy(m) - seed[1]); if (d < bd) { bd = d; mainPid = partOfRegion[k]; } }
      });
      if (bd > 8) mainPid = -1;
    }
    if (mainPid < 0) return { ok: false, error: 'Fant ikke noe tak der du søkte eller klikket. Klikk midt på taket i kartet.' };
    const mainInfo = partInfo.get(mainPid);
    const mainCx = mainInfo.sx / mainInfo.cells, mainCy = mainInfo.sy / mainInfo.cells;
    const touchesPart = new Map();
    for (const [A, B] of touchPairs) {
      const pa = find(A), pb = find(B);
      if (pa === pb) continue;
      if (!touchesPart.has(pa)) touchesPart.set(pa, new Set());
      if (!touchesPart.has(pb)) touchesPart.set(pb, new Set());
      touchesPart.get(pa).add(pb); touchesPart.get(pb).add(pa);
    }
    // hvilke deler som tas med i analysen (av- og påkrysning skjer i appen)
    const selected = new Uint8Array(regions.length);
    const keptParts = new Set();
    for (const P2 of partInfo.values()) {
      const area = P2.cells * res * res;
      const attached = (touchesPart.get(P2.pid) || new Set()).has(mainPid);
      let keep = P2.pid === mainPid;
      if (!keep) {
        const insideOk = !property || P2.inProp / P2.cells >= 0.5;
        const nearOk = property || footprint ? true : Math.hypot(P2.sx / P2.cells - mainCx, P2.sy / P2.cells - mainCy) <= 25;
        const planarOk = attached || P2.rmsW / P2.cells <= Math.max(0.08, 2.5 * sigma);
        keep = insideOk && nearOk && planarOk && area >= (attached ? 2 : 8);
      }
      if (!keep) continue;
      keptParts.add(P2.pid);
      for (const k of P2.regions) selected[k] = 1;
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
      const touchLab = new Map();
      for (let qi = 0; qi < cells.length; qi++) {
        const j = cells[qi];
        if (inside[j]) innside++;
        const r0 = Math.floor(j / w), c0 = j % w;
        for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const r = r0 + dr, c = c0 + dc;
          if (r < 0 || r >= h || c < 0 || c >= w) { touchOut++; continue; }
          const k = r * w + c;
          if (roof[k] === 1) { touchRoof++; touchLab.set(label[k], (touchLab.get(label[k]) || 0) + 1); }
          else if (free(k)) { if (comp[k] < 0) { comp[k] = compId; cells.push(k); } }
          else touchOut++;
        }
      }
      // Gjenstander på taket (pipe, lufting, tre over taket) ligger på eller over takplanet.
      // Lavere ting inntil huset (terrasse, rekkverk, hagemøbler) er ikke tak.
      let onTop = false;
      if (touchRoof > 0) {
        let bestL = -1, bc = 0;
        for (const [L, n] of touchLab) if (n > bc) { bc = n; bestL = L; }
        const pl = regions[bestL].plane;
        const diffs = [];
        for (const j of cells) diffs.push(z[j] - planeZ(pl, j));
        onTop = percentile(diffs, 0.5) >= -0.35;
      }
      let keep;
      const ratio = touchRoof / (touchRoof + touchOut);
      if (footprint) keep = touchRoof > 0 && onTop && (innside / cells.length >= 0.5 || ratio >= 0.6);
      else keep = touchRoof > 0 && onTop && ratio >= 0.6;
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
    // Deler som krysser eiendomsgrensen vesentlig (f.eks. tomannsbolig med felles tak) kuttes ved grensen.
    const clippedParts = new Set();
    if (property) {
      const outCnt = new Map(), allCnt = new Map();
      for (let i = 0; i < N; i++) {
        if (!roof[i]) continue;
        const pid = partOfRegion[own[i]];
        allCnt.set(pid, (allCnt.get(pid) || 0) + 1);
        if (!inProp[i]) outCnt.set(pid, (outCnt.get(pid) || 0) + 1);
      }
      for (const [pid, n] of outCnt) if (n * res * res > 3 && n / allCnt.get(pid) > 0.08) clippedParts.add(pid);
      if (clippedParts.size) for (let i = 0; i < N; i++) if (roof[i] && !inProp[i] && clippedParts.has(partOfRegion[own[i]])) { roof[i] = 0; own[i] = -1; }
    }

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
        id, part: partOfRegion[id], nCells: n, planarCells: nPlanar,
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
      const fEaveH = [];
      const otherPart = (k) => !roof[k] || partOfRegion[own[k]] !== f.part;
      for (let i = 0; i < N; i++) {
        if (!roof[i] || own[i] !== f.id) continue;
        const x = cx(i), y = cy(i);
        let isB = false;
        for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const r = Math.floor(i / w) + dr, c = (i % w) + dc;
          if (r < 0 || r >= h || c < 0 || c >= w || otherPart(r * w + c)) { isB = true; break; }
        }
        if (!isB) continue;
        allBnd++;
        if (flat) { flatBnd++; continue; }
        const out = (ux, uy) => { const k = cellAt(x + ux * step, y + uy * step); return k < 0 || otherPart(k); };
        if (out(dx, dy)) { eaveS.push(x * sx + y * sy); if (isFinite(hp[i])) { eaveHeights.push(hp[i]); fEaveH.push(hp[i]); } }
        else if (out(-dx, -dy)) topS.push(x * sx + y * sy);
        else if (out(sx, sy)) gabP.push(x * dx + y * dy);
        else if (out(-sx, -sy)) gabM.push(x * dx + y * dy);
      }
      f.eaveHs = fEaveH;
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
          if (partOfRegion[M] !== partOfRegion[L]) continue; // sprang mellom deler er ikke møne/kilrenne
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

    // --- 12. deler: høyder, areal og standardvalg
    const facetsOfPart = new Map();
    for (const f of facets) { if (!facetsOfPart.has(f.part)) facetsOfPart.set(f.part, []); facetsOfPart.get(f.part).push(f); }
    const partCells = new Map();
    for (let i = 0; i < N; i++) {
      if (!roof[i]) continue;
      const pid = partOfRegion[own[i]];
      let o = partCells.get(pid);
      if (!o) { o = { g: [], d: [], p: [], hs: [], inProp: 0, n: 0 }; partCells.set(pid, o); }
      o.n++;
      if (inProp[i]) o.inProp++;
      if (isFinite(ground[i]) && o.g.length < 6000) o.g.push(ground[i]);
      if (o.d.length < 12000) o.d.push(z[i]);
      if (roof[i] === 1 && o.p.length < 12000) o.p.push(z[i]);
      if (isFinite(hgt[i]) && o.hs.length < 6000) o.hs.push(hgt[i]);
    }
    const partsRaw = [];
    for (const [pid, fs] of facetsOfPart) {
      const o = partCells.get(pid);
      if (!o || !fs.length) continue;
      const g = percentile(o.g, 0.5);
      const eh = [].concat(...fs.map((f) => f.eaveHs || []));
      const area = fs.reduce((t, f) => t + f.area, 0);
      if (pid !== mainPid && area < 2) continue;
      const pitchW = fs.reduce((t, f) => t + f.pitch * f.area, 0) / Math.max(1e-9, area);
      partsRaw.push({
        pid, facetNos: fs.map((f) => f.no).sort((p, q) => p - q), area, projArea: fs.reduce((t, f) => t + f.projArea, 0),
        groundLevel: g, eaveHeight: eh.length ? percentile(eh, 0.5) : percentile(o.hs, 0.05),
        ridgeHeight: (o.p.length ? percentile(o.p, 0.99) : percentile(o.d, 0.99)) - g, maxHeight: percentile(o.d, 0.998) - g,
        medHeight: percentile(o.hs, 0.5), pitch: pitchW, flat: pitchW <= 8,
        insideProperty: property ? o.inProp / o.n : 1, clipped: clippedParts.has(pid), isMain: pid === mainPid,
        cx: fs.reduce((t, f) => t + f.cx * f.area, 0) / area, cy: fs.reduce((t, f) => t + f.cy * f.area, 0) / area,
      });
    }
    const mainPart = partsRaw.find((p2) => p2.isMain);
    // Tilknyttet hoveddelen: direkte, eller via andre tilknyttede deler som selv er tak (ikke via lave,
    // flate deler som terrasser eller hekker – ellers kan nabohus kobles på).
    const mainEave = mainPart ? mainPart.eaveHeight : 3;
    // Lav del inntil huset: flat (≤ 8°) under takfothøyden, eller lav helning (≤ 12°) minst 1 m under takfoten.
    const lowFlat = (p2) => (mainPart && !mainPart.flat)
      ? (p2.flat && p2.medHeight < mainEave + 0.3) || (p2.pitch <= 12 && p2.medHeight < mainEave - 1.0)
      : p2.pitch <= 12 && p2.medHeight < Math.max(1.5, mainEave - 0.8);
    const rawById = new Map(partsRaw.map((p2) => [p2.pid, p2]));
    const attachedSet = new Set([mainPid]);
    const qq = [mainPid];
    while (qq.length) {
      const pid = qq.pop();
      for (const o of touchesPart.get(pid) || []) {
        if (attachedSet.has(o) || !rawById.has(o)) continue;
        attachedSet.add(o);
        if (!lowFlat(rawById.get(o))) qq.push(o);
      }
    }
    const parts = partsRaw.map((p2) => {
      let kind, label, on;
      if (p2.isMain) { kind = 'main'; label = 'Hovedtak'; on = true; }
      else if (attachedSet.has(p2.pid)) {
        if (lowFlat(p2)) { kind = 'terrace'; label = p2.flat ? 'Flat del lavere enn takfoten (terrasse, veranda, carport eller flatt tilbygg)' : 'Lav del inntil huset (terrasse, carport eller tilbygg med lavt tak)'; on = false; }
        else { kind = 'annex'; label = p2.flat ? 'Tilbygg med flatt tak' : 'Tilbygg, ark eller lavere takdel'; on = true; }
      } else if (p2.area < 60) { kind = 'outbuilding'; label = property ? 'Garasje / uthus' : 'Garasje / uthus (kan høre til naboen)'; on = false; }
      else { kind = 'building'; label = property ? 'Annen bygning på tomta' : 'Annen bygning i nærheten'; on = false; }
      return Object.assign(p2, { kind, label, on });
    }).sort((p2, q2) => (q2.isMain - p2.isMain) || (q2.area - p2.area));
    parts.forEach((p2, k) => { p2.no = k + 1; });
    for (const f of facets) { const p2 = parts.find((x) => x.pid === f.part); f.partNo = p2 ? p2.no : 0; }

    objectCells = 0;
    for (let i = 0; i < N; i++) if (roof[i] === 2) objectCells++;
    const planarShare = roofCells ? (roofCells - objectCells) / roofCells : 1;
    if (planarShare < 0.85) warnings.push(`${Math.round((1 - planarShare) * 100)} % av takflaten passer ikke på et plan (pipe, takterrasse, vegetasjon over taket e.l.). Arealet er tatt med, men kontroller i 3D-visningen.`);
    if (touchesBorder) warnings.push('Taket når kanten av datautsnittet – bygget kan være større enn analysert.');
    if (mainPart && mainPart.clipped) warnings.push('Bygget deler tak med naboeiendommen. Bare delen innenfor eiendomsgrensen er målt.');
    const meanRms = facets.length ? facets.reduce((t, f) => t + f.rms * f.nCells, 0) / facets.reduce((t, f) => t + f.nCells, 0) : NaN;
    if (meanRms > 0.15) warnings.push('Takflatene er ujevne i laserdata (høy planavvik). Helningen kan være mindre presis.');

    const base = {
      ok: true,
      res, T, sigma, distTol, edgeSigma: P.edgeSigma,
      allFacets: facets, allEdges: edges, allLines: lines, parts,
      outline: loops,
      planarShare, meanRms, touchesBorder,
      hasProperty: !!property,
      warnings,
      grid: { w, h, x0, y0, res, z, own, roof, ground },
    };
    return Object.assign(base, summarize(base, parts.filter((p2) => p2.on).map((p2) => p2.no)));
  }

  /** Samlet resultat for valgte deler (partNos = delenumre som er krysset av) */
  function summarize(base, partNos) {
    const on = new Set(partNos);
    const parts = base.parts.filter((p2) => on.has(p2.no));
    const facets = base.allFacets.filter((f) => on.has(f.partNo));
    const nos = new Set(facets.map((f) => f.no));
    const edges = base.allEdges.filter((e) => e.facet != null && nos.has(e.facet));
    const lines = base.allLines.filter((l) => nos.has(l.facets[0]) && nos.has(l.facets[1]));
    const sum = (arr, k) => arr.reduce((t, x) => t + (x[k] || 0), 0);
    const totalArea = sum(facets, 'area');
    const projArea = sum(facets, 'projArea');
    const mainFacets = facets.filter((f) => f.area >= Math.max(4, totalArea * 0.08));
    const byDir = {};
    for (const d of DIRS.concat(['flatt'])) byDir[d] = 0;
    for (const f of facets) byDir[f.dir] += f.area;
    const sortedMain = mainFacets.slice().sort((p2, q2) => p2.pitch - q2.pitch);
    let acc = 0, mainPitch = sortedMain.length ? sortedMain[0].pitch : 0;
    const mainTot = sum(sortedMain, 'area');
    for (const f of sortedMain) { acc += f.area; if (acc >= mainTot / 2) { mainPitch = f.pitch; break; } }
    const maxPitch = mainFacets.reduce((m, f) => Math.max(m, f.pitch), 0);
    const perimeter = sum(edges, 'length');
    let sigPitchTerm = 0;
    for (const f of facets) sigPitchTerm += Math.pow(f.area * Math.tan(f.pitch / DEG) * (f.sigPitch / DEG), 2);
    const sigEdge = perimeter * (base.edgeSigma || 0.05);
    const lineSum = (t) => lines.filter((l) => l.type === t).reduce((s2, l) => s2 + l.length, 0);
    const ref = parts.find((p2) => p2.isMain) || parts[0] || base.parts[0];
    return {
      selectedParts: parts.map((p2) => p2.no),
      totalArea, projArea, sigArea: Math.sqrt(sigEdge * sigEdge + sigPitchTerm),
      mainPitch, maxPitch, roofType: facets.length ? classify(mainFacets, lines, facets) : 'Ingen deler valgt',
      facets, mainCount: mainFacets.length, byDir, edges, lines, perimeter,
      eaveLength: sum(facets, 'eaveLength'), gableLength: sum(facets, 'gableLength'), topLength: sum(facets, 'topLength'),
      flatEdgeLength: edges.filter((e) => e.type === 'flat').reduce((t, e) => t + e.length, 0),
      ridgeLength: lineSum('møne'), hipLength: lineSum('grat'), valleyLength: lineSum('kilrenne'),
      groundLevel: ref ? ref.groundLevel : NaN,
      eaveHeight: ref ? ref.eaveHeight : NaN,
      ridgeHeight: parts.length ? Math.max(...parts.map((p2) => p2.ridgeHeight + p2.groundLevel)) - (ref ? ref.groundLevel : 0) : NaN,
      maxHeight: parts.length ? Math.max(...parts.map((p2) => p2.maxHeight + p2.groundLevel)) - (ref ? ref.groundLevel : 0) : NaN,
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

  const RoofEngine = { analyzeRoof, summarize, classify, contours, simplifyRing, polyArea, pointInPoly, inRings, compass, DIR_NAMES, PlaneAcc };
  if (typeof module !== 'undefined' && module.exports) module.exports = RoofEngine;
  else root.RoofEngine = RoofEngine;
})(this);
