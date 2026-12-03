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
 * 10. Kartvisning: flatekartet gjøres om til polygoner med rette kanter. Grenser mellom flater i samme
 *     takdel følger skjæringslinjen mellom planene; takkant og sprang tilpasses rette linjer rettet inn
 *     etter flatens strøk/fall. Naboflater deler kanter og hjørner, så fargen fyller helt ut til linjene.
 *     Takfot-, gavl- og mønelengder måles på disse rette kantene.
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

  // ---------- rette takflater (vektorisering av flatekartet) ----------
  // Gjør flatekartet (én flateetikett per celle) om til polygoner med rette kanter, der naboflater deler
  // nøyaktig de samme kantene og hjørnene (ingen glipper eller overlapp):
  //  - grensen mellom to flater i samme takdel følger skjæringslinjen mellom planene (møne, grat, kilrenne)
  //  - takkant og sprang tilpasses rette linjer (minste kvadraters), rettet inn etter flatens strøk/fall
  //    eller byggets hovedretning når avviket er lite
  //  - hjørner der flere kanter møtes = minste kvadraters skjæringspunkt for linjene
  function shoelace(p) {
    let s = 0;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) s += p[j][0] * p[i][1] - p[i][0] * p[j][1];
    return s / 2; // positiv = mot klokka (y opp)
  }
  function dpIdx(pts, tol) {
    // Douglas–Peucker på åpen kjede, returnerer indekser som beholdes
    const n = pts.length;
    if (n <= 2) return n === 2 ? [0, 1] : [0];
    const keep = new Uint8Array(n);
    keep[0] = keep[n - 1] = 1;
    const stack = [[0, n - 1]];
    while (stack.length) {
      const [s, e] = stack.pop();
      let md = -1, mi = -1;
      for (let i = s + 1; i < e; i++) {
        const d = distToSeg(pts[i][0], pts[i][1], pts[s][0], pts[s][1], pts[e][0], pts[e][1]);
        if (d > md) { md = d; mi = i; }
      }
      if (md > tol) { keep[mi] = 1; stack.push([s, mi], [mi, e]); }
    }
    const out = [];
    for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
    return out;
  }
  const PI = Math.PI;
  const angDiff180 = (a, b) => { let d = Math.abs(a - b) % PI; return d > PI / 2 ? PI - d : d; };

  // Rydder flatekartet før vektorisering: tetter små hull, flytter små løsrevne biter og enkeltceller
  // til naboflaten (gir færre, renere kanter).
  function cleanLabels(lab, w, h, res) {
    const N = w * h;
    const minCells = Math.max(3, Math.round(1.0 / (res * res)));
    const comp = new Int32Array(N).fill(-1);
    const comps = [];
    const bestOf = new Map();
    for (let i = 0; i < N; i++) {
      if (comp[i] >= 0) continue;
      const L0 = lab[i], id = comps.length;
      const cells = [i];
      comp[i] = id;
      let border = false;
      for (let q = 0; q < cells.length; q++) {
        const j = cells[q], r = (j / w) | 0, c = j % w;
        if (r === 0 || c === 0 || r === h - 1 || c === w - 1) border = true;
        if (c > 0 && comp[j - 1] < 0 && lab[j - 1] === L0) { comp[j - 1] = id; cells.push(j - 1); }
        if (c < w - 1 && comp[j + 1] < 0 && lab[j + 1] === L0) { comp[j + 1] = id; cells.push(j + 1); }
        if (r > 0 && comp[j - w] < 0 && lab[j - w] === L0) { comp[j - w] = id; cells.push(j - w); }
        if (r < h - 1 && comp[j + w] < 0 && lab[j + w] === L0) { comp[j + w] = id; cells.push(j + w); }
      }
      comps.push({ L: L0, cells, border });
      if (L0 >= 0 && (!bestOf.has(L0) || comps[bestOf.get(L0)].cells.length < cells.length)) bestOf.set(L0, id);
    }
    for (let id = 0; id < comps.length; id++) {
      const cp = comps[id];
      if (cp.cells.length >= minCells) continue;
      if (cp.L < 0 ? cp.border : bestOf.get(cp.L) === id) continue;
      const votes = new Map();
      for (const j of cp.cells) {
        const r = (j / w) | 0, c = j % w;
        for (const k of [c > 0 ? j - 1 : -1, c < w - 1 ? j + 1 : -1, r > 0 ? j - w : -1, r < h - 1 ? j + w : -1]) {
          if (k < 0 || comp[k] === id) continue;
          votes.set(lab[k], (votes.get(lab[k]) || 0) + 1);
        }
      }
      let best = cp.L, bv = 0;
      for (const [L1, v] of votes) if (v > bv && (cp.L >= 0 || L1 >= 0)) { bv = v; best = L1; }
      for (const j of cp.cells) lab[j] = best;
    }
    // enkeltceller omgitt av en annen flate på tre sider
    const src = lab.slice();
    for (let r = 1; r < h - 1; r++) for (let c = 1; c < w - 1; c++) {
      const i = r * w + c;
      if (src[i] < 0) continue;
      const nb = [src[i - 1], src[i + 1], src[i - w], src[i + w]];
      for (const M of nb) {
        if (M < 0 || M === src[i]) continue;
        if (nb.filter((v) => v === M).length >= 3) { lab[i] = M; break; }
      }
    }
  }

  function vectorizeFacets(o) {
    const { w, h, x0, y0, res, planes, partOf, frac } = o;
    const occ = o.occ || (() => false); // utenfor-cellen er høyere enn takkanten (tre/annet over kanten)
    const lab = o.lab;
    const F = planes.length;
    const W1 = w + 1;
    const Lb = (r, c) => (r < 0 || r >= h || c < 0 || c >= w) ? -1 : lab[r * w + c];
    const X = (c) => x0 + c * res, Y = (r) => y0 - r * res;
    const hEdge = (r, c) => c >= 0 && c < w && r >= 0 && r <= h && Lb(r - 1, c) !== Lb(r, c);
    const vEdge = (r, c) => r >= 0 && r < h && c >= 0 && c <= w && Lb(r, c - 1) !== Lb(r, c);
    const degree = (r, c) => (hEdge(r, c - 1) ? 1 : 0) + (hEdge(r, c) ? 1 : 0) + (vEdge(r - 1, c) ? 1 : 0) + (vEdge(r, c) ? 1 : 0);
    const isNode = (r, c) => degree(r, c) >= 3;
    const visH = new Uint8Array((h + 1) * w), visV = new Uint8Array(h * W1);
    const DR = [0, 1, 0, -1], DC = [1, 0, -1, 0]; // øst, sør, vest, nord
    // kant ut fra hjørne (r,c) i retning d, med celle til venstre (l) og høyre (q) for gangretningen
    function edgeOf(r, c, d) {
      switch (d) {
        case 0: return { ok: hEdge(r, c), vis: visH, vi: r * w + c, lr: r - 1, lc: c, qr: r, qc: c };
        case 1: return { ok: vEdge(r, c), vis: visV, vi: r * W1 + c, lr: r, lc: c, qr: r, qc: c - 1 };
        case 2: return { ok: hEdge(r, c - 1), vis: visH, vi: r * w + c - 1, lr: r, lc: c - 1, qr: r - 1, qc: c - 1 };
        default: return { ok: vEdge(r - 1, c), vis: visV, vi: (r - 1) * W1 + c, lr: r - 1, lc: c - 1, qr: r - 1, qc: c };
      }
    }
    const inGrid = (r, c) => r >= 0 && r < h && c >= 0 && c < w;
    function sample(e, r, c, d) {
      let px = (X(c) + X(c + DC[d])) / 2, py = (Y(r) + Y(r + DR[d])) / 2;
      let hid = 0;
      const la = Lb(e.lr, e.lc), lq = Lb(e.qr, e.qc);
      if ((la < 0) !== (lq < 0)) {
        // takkant: subpiksel posisjon (samme terskel som arealberegningen)
        const inL = la >= 0;
        const ir = inL ? e.lr : e.qr, ic = inL ? e.lc : e.qc, orr = inL ? e.qr : e.lr, oc = inL ? e.qc : e.lc;
        if (inGrid(orr, oc) && inGrid(ir, ic)) {
          const t = frac(ir * w + ic, orr * w + oc);
          const ix = x0 + (ic + 0.5) * res, iy = y0 - (ir + 0.5) * res;
          px = ix + (oc - ic) * res * t; py = iy - (orr - ir) * res * t;
          if (occ(ir * w + ic, orr * w + oc)) hid = 1;
        }
      }
      return [px, py, hid];
    }
    // --- 1. kjeder mellom knutepunkter
    const chains = [];
    function walk(r, c, d, loop) {
      const sr = r, sc = c;
      const e0 = edgeOf(r, c, d);
      const left = Lb(e0.lr, e0.lc), right = Lb(e0.qr, e0.qc);
      const pts = [];
      let n = 0;
      for (let guard = 0; guard < 4 * (w + 1) * (h + 1); guard++) {
        const e = edgeOf(r, c, d);
        e.vis[e.vi] = 1;
        pts.push(sample(e, r, c, d));
        r += DR[d]; c += DC[d]; n++;
        if (loop ? (r === sr && c === sc) : isNode(r, c)) break;
        const back = (d + 2) % 4;
        let nd = -1;
        for (let k = 0; k < 4; k++) { if (k === back) continue; const e2 = edgeOf(r, c, k); if (e2.ok && !e2.vis[e2.vi]) { nd = k; break; } }
        if (nd < 0) break;
        d = nd;
      }
      chains.push({ a: sr * W1 + sc, b: r * W1 + c, left, right, pts, n, loop, closedOk: loop && r === sr && c === sc });
    }
    for (let r = 0; r <= h; r++) for (let c = 0; c <= w; c++) {
      if (!isNode(r, c)) continue;
      for (let d = 0; d < 4; d++) { const e = edgeOf(r, c, d); if (e.ok && !e.vis[e.vi]) walk(r, c, d, false); }
    }
    for (let r = 0; r <= h; r++) for (let c = 0; c < w; c++) if (hEdge(r, c) && !visH[r * w + c]) walk(r, c, 0, true);
    for (let r = 0; r < h; r++) for (let c = 0; c <= w; c++) if (vEdge(r, c) && !visV[r * W1 + c]) walk(r, c, 1, true);
    for (const ch of chains) if (ch.loop && !ch.closedOk) return null;

    const cornerXY = (id) => [X(id % W1), Y(Math.floor(id / W1))];

    // --- 2. slå sammen knutepunkter forbundet med svært korte kjeder (f.eks. der fire flater møtes)
    const mergeLen = Math.max(0.6, 2.5 * res), maxGroup = Math.max(1.0, 4 * res);
    const par = new Map(), gbox = new Map();
    const find = (x) => { let r0 = x; while (par.has(r0) && par.get(r0) !== r0) r0 = par.get(r0); let y = x; while (par.has(y) && par.get(y) !== r0) { const nx = par.get(y); par.set(y, r0); y = nx; } return r0; };
    const boxOf = (g) => { if (!gbox.has(g)) { const p = cornerXY(g); gbox.set(g, [p[0], p[1], p[0], p[1]]); } return gbox.get(g); };
    const shortCh = chains.filter((ch) => !ch.loop && ch.n * res < mergeLen).sort((p, q) => p.n - q.n);
    for (const ch of shortCh) {
      const ga = find(ch.a), gb = find(ch.b);
      if (ga === gb) continue;
      const A = boxOf(ga), B = boxOf(gb);
      const U = [Math.min(A[0], B[0]), Math.min(A[1], B[1]), Math.max(A[2], B[2]), Math.max(A[3], B[3])];
      if (Math.hypot(U[2] - U[0], U[3] - U[1]) > maxGroup) continue;
      par.set(ga, ga); par.set(gb, ga); gbox.set(ga, U);
    }
    for (const ch of chains) { ch.ga = ch.loop ? -1 : find(ch.a); ch.gb = ch.loop ? -1 : find(ch.b); }
    const kept = chains.filter((ch) => ch.loop || !(ch.ga === ch.gb && ch.n * res < mergeLen));

    // --- 3. linjetilpasning per kjede
    const tol = Math.max(0.3, 1.3 * res);
    const minSeg = Math.max(0.5, 2 * res);
    const planeLineCache = new Map();
    function planeLine(A, B) {
      const key = A < B ? A + ':' + B : B + ':' + A;
      if (planeLineCache.has(key)) return planeLineCache.get(key);
      const p = planes[A], q = planes[B];
      const n1 = [-p.a, -p.b, 1], n2 = [-q.a, -q.b, 1];
      const l1 = Math.hypot(...n1), l2 = Math.hypot(...n2);
      const cosv = (n1[0] * n2[0] + n1[1] * n2[1] + 1) / (l1 * l2);
      let out = null;
      const gx = p.a - q.a, gy = p.b - q.b, s = Math.hypot(gx, gy);
      if (Math.acos(Math.min(1, cosv)) * DEG >= 6 && s > 1e-6) {
        const nx = gx / s, ny = gy / s;
        out = { nx, ny, d: nx * x0 + ny * y0 - (p.c - q.c) / s, plane: true };
      }
      planeLineCache.set(key, out);
      return out;
    }
    const resid = (ln, p) => ln.nx * p[0] + ln.ny * p[1] - ln.d;
    function fitsLine(ln, pts) {
      if (!ln || !pts.length) return false;
      const r = pts.map((p) => Math.abs(resid(ln, p))).sort((a, b) => a - b);
      const mean = r.reduce((s, v) => s + v, 0) / r.length;
      return mean <= Math.max(0.22, 1.0 * res) && r[Math.floor(0.85 * (r.length - 1))] <= Math.max(0.45, 2 * res);
    }
    // retninger å rette inn mot (vinkel mod pi): strøk og fall for skrå flater, og takdelens hovedretning
    const facetDirs = planes.map((p) => {
      const s = Math.hypot(p.a, p.b);
      if (Math.atan(s) * DEG <= 6) return [];
      const strike = Math.atan2(p.a, -p.b);
      return [((strike % PI) + PI) % PI, ((strike + PI / 2) % PI + PI) % PI];
    });
    const partDir = new Map();
    {
      const acc = new Map();
      const add = (pid, ang, wt) => { const a = acc.get(pid) || [0, 0, 0]; a[0] += wt * Math.cos(4 * ang); a[1] += wt * Math.sin(4 * ang); a[2] += wt; acc.set(pid, a); };
      // fra skrå flater (arealvektet via antall celler)
      const cnt = new Float64Array(F);
      for (let i = 0; i < lab.length; i++) if (lab[i] >= 0) cnt[lab[i]]++;
      for (let k = 0; k < F; k++) if (facetDirs[k].length) add(partOf[k], facetDirs[k][0], cnt[k]);
      // fra takkant (råsegmenter) for deler uten skrå flater
      for (const ch of kept) {
        const f = ch.left >= 0 ? ch.left : ch.right;
        if (f < 0 || (ch.left >= 0 && ch.right >= 0)) continue;
        const ix = dpIdx(ch.pts, tol);
        for (let k = 1; k < ix.length; k++) {
          const A = ch.pts[ix[k - 1]], B = ch.pts[ix[k]];
          const Lh = Math.hypot(B[0] - A[0], B[1] - A[1]);
          if (Lh > 1) add('edge:' + partOf[f], Math.atan2(B[1] - A[1], B[0] - A[0]), Lh * Lh);
        }
      }
      // samlet retning fra alle skrå flater (bygg på samme tomt står som regel parallelt)
      let gx = 0, gy = 0;
      for (let k = 0; k < F; k++) if (facetDirs[k].length) { gx += cnt[k] * Math.cos(4 * facetDirs[k][0]); gy += cnt[k] * Math.sin(4 * facetDirs[k][0]); }
      const thG = gx || gy ? ((Math.atan2(gy, gx) / 4) % (PI / 2) + PI / 2) % (PI / 2) : null;
      const pids = new Set(partOf);
      for (const pid of pids) {
        let a = acc.get(pid);
        const fromPlanes = !!(a && a[2] > 0);
        if (!fromPlanes) a = acc.get('edge:' + pid);
        if (!a || a[2] <= 0) { if (thG !== null) partDir.set(pid, [thG, thG + PI / 2]); continue; }
        const R = Math.hypot(a[0], a[1]) / a[2];
        let th = ((Math.atan2(a[1], a[0]) / 4) % (PI / 2) + PI / 2) % (PI / 2);
        if (!fromPlanes && thG !== null) {
          const d = Math.abs(th - thG) % (PI / 2);
          if (Math.min(d, PI / 2 - d) < 12 / DEG || R < 0.25) th = thG;
        } else if (R < 0.25) continue;
        partDir.set(pid, [th, th + PI / 2]);
      }
    }
    function fitLine(pts, cand, segLen) {
      const n = pts.length;
      if (n < 2) return null;
      let mx = 0, my = 0;
      for (const p of pts) { mx += p[0]; my += p[1]; }
      mx /= n; my /= n;
      let sxx = 0, syy = 0, sxy = 0;
      for (const p of pts) { const dx = p[0] - mx, dy = p[1] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
      let phi = 0.5 * Math.atan2(2 * sxy, sxx - syy);
      phi = ((phi % PI) + PI) % PI;
      const lim = (segLen >= 3 ? 12 : segLen >= 1.5 ? 18 : 25) / DEG;
      let best = null, bd = lim;
      for (const a of cand) { const dd = angDiff180(phi, a); if (dd < bd) { bd = dd; best = a; } }
      if (best !== null) phi = best;
      const nx = -Math.sin(phi), ny = Math.cos(phi);
      return { nx, ny, d: nx * mx + ny * my, phi, snapped: best !== null, plane: false };
    }
    const lineAngle = (ln) => ((Math.atan2(ln.nx, -ln.ny) % PI) + PI) % PI;
    function segPts(pts, i0, i1, closedN) {
      // punkter mellom bruddpunktene, uten de nærmeste ved hjørnene (avrundede hjørner)
      const idx = [];
      if (closedN) { for (let i = i0; ; i = (i + 1) % closedN) { idx.push(i); if (i === i1) break; } }
      else for (let i = i0; i <= i1; i++) idx.push(i);
      const k = Math.round(Math.min(0.45, 0.2 * idx.length * res) / res);
      const core = idx.length - 2 * k >= 3 ? idx.slice(k, idx.length - k) : idx;
      return core.map((i) => pts[i]);
    }
    const plen = (A, B) => Math.hypot(B[0] - A[0], B[1] - A[1]);

    // linje med gitt retning: trimmet middel av avstandene (robust mot hakk i takkanten)
    function fixedLine(P, phi, snapped) {
      const nx = -Math.sin(phi), ny = Math.cos(phi);
      const o = P.map((p) => nx * p[0] + ny * p[1]).sort((a, b) => a - b);
      const k = Math.floor(o.length * 0.15);
      const core = o.length - 2 * k >= 3 ? o.slice(k, o.length - k) : o;
      return { nx, ny, d: core.reduce((t, v) => t + v, 0) / core.length, phi, snapped, plane: false };
    }
    function robustFit(P, cand, len) {
      let ln = fitLine(P, cand, len);
      if (!ln || P.length < 6) return ln;
      const r = P.map((p) => Math.abs(resid(ln, p)));
      const med = r.slice().sort((a, b) => a - b)[Math.floor(r.length / 2)];
      const keep = P.filter((_, i) => r[i] <= Math.max(2.5 * med, 0.08));
      return keep.length >= 3 ? fitLine(keep, cand, len) : ln;
    }
    const tlsAngle = (P) => {
      let mx = 0, my = 0;
      for (const p of P) { mx += p[0]; my += p[1]; }
      mx /= P.length; my /= P.length;
      let sxx = 0, syy = 0, sxy = 0;
      for (const p of P) { const dx = p[0] - mx, dy = p[1] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
      return ((0.5 * Math.atan2(2 * sxy, sxx - syy)) % PI + PI) % PI;
    };
    const minRun = Math.max(0.9, 3.5 * res);
    // Deler kjeden i strekk med samme retningsklasse (strøk, fall, hovedretning, planskjæring eller fri),
    // og tilpasser én rett linje per strekk.
    function runSegs(pts, closed, cand, light) {
      const N = pts.length;
      if (N < 3) return null;
      const s = new Float64Array(N);
      for (let k = 1; k < N; k++) s[k] = s[k - 1] + plen(pts[k - 1], pts[k]);
      const total = closed ? s[N - 1] + plen(pts[N - 1], pts[0]) : s[N - 1];
      if (closed && total < 4 * minRun) return null;
      const ad = (a, b) => { const d = Math.abs(s[a] - s[b]); return closed ? Math.min(d, total - d) : d; };
      const win = (k, R) => {
        const idx = [k];
        for (let g = 1; g < N; g++) { let j = k - g; if (j < 0) { if (!closed) break; j += N; } if (ad(j, k) > R) break; idx.push(j); }
        for (let g = 1; g < N; g++) { let j = k + g; if (j >= N) { if (!closed) break; j -= N; } if (ad(j, k) > R) break; idx.push(j); }
        return idx;
      };
      const Wt = Math.max(0.9, 3 * res), lim = 25 / DEG;
      const cls = new Int32Array(N);
      const hidden = (k) => pts[k][2] === 1;
      let nHid = 0;
      for (let k = 0; k < N; k++) if (hidden(k)) nHid++;
      const useHid = nHid > 0 && nHid < 0.85 * N;
      for (let k = 0; k < N; k++) {
        let wi = win(k, Wt);
        if (useHid) { const cl0 = wi.filter((j) => !hidden(j)); if (cl0.length >= 3) wi = cl0; }
        const phi = tlsAngle(wi.map((j) => pts[j]));
        let best = -1, bd = lim;
        cand.forEach((cd, ci) => { const dd = angDiff180(phi, cd.ang); if (dd < bd) { bd = dd; best = ci; } });
        cls[k] = best;
      }
      // Strekk der et tre (eller annet høyere) dekker takkanten: takkanten fortsetter rett gjennom.
      // Klassen hentes fra de synlige strekkene på hver side (samme klasse: gjennomgående; ulik: hjørne midt i).
      if (useHid) {
        const isH = (k) => hidden(k);
        const visited = new Uint8Array(N);
        for (let k = 0; k < N; k++) {
          if (!isH(k) || visited[k]) continue;
          let a = k, b = k;
          if (closed) { while (isH((a - 1 + N) % N) && ((a - 1 + N) % N) !== k) a = (a - 1 + N) % N; }
          else while (a > 0 && isH(a - 1)) a--;
          const run = [];
          for (let j = a, g = 0; g < N; g++) { if (!isH(j)) break; run.push(j); visited[j] = 1; b = j; j = closed ? (j + 1) % N : j + 1; if (!closed && j >= N) break; }
          const prev = closed ? (a - 1 + N) % N : a - 1, next = closed ? (b + 1) % N : b + 1;
          const L = prev >= 0 && prev < N && !isH(prev) ? cls[prev] : null;
          const R = next >= 0 && next < N && !isH(next) ? cls[next] : null;
          run.forEach((j, t) => {
            if (L !== null && R !== null) cls[j] = L === R ? L : (t < run.length / 2 ? L : R);
            else if (L !== null) cls[j] = L;
            else if (R !== null) cls[j] = R;
          });
        }
      }
      const cl = new Int32Array(N);
      for (let k = 0; k < N; k++) {
        const cnt = new Map();
        for (const j of win(k, Math.max(0.5, 2 * res))) cnt.set(cls[j], (cnt.get(cls[j]) || 0) + 1);
        let b = cls[k], bv = 0;
        for (const [c, v] of cnt) if (v > bv) { bv = v; b = c; }
        cl[k] = b;
      }
      let start = 0;
      if (closed) {
        start = -1;
        for (let k = 0; k < N; k++) if (cl[k] !== cl[(k + N - 1) % N]) { start = k; break; }
        if (start < 0) return null;
      }
      const idxAt = (q) => (((start + q) % N) + N) % N;
      const sq = new Float64Array(N);
      for (let q = 1; q < N; q++) sq[q] = sq[q - 1] + plen(pts[idxAt(q - 1)], pts[idxAt(q)]);
      const sU = (q) => { const m = ((q % N) + N) % N; return sq[m] + Math.floor(q / N) * total; };
      let runs = [];
      for (let q = 0; q < N; q++) {
        const c = cl[idxAt(q)];
        if (runs.length && runs[runs.length - 1].c === c) runs[runs.length - 1].q1 = q;
        else runs.push({ c, q0: q, q1: q });
      }
      const rlen = (r) => sU(r.q1) - sU(r.q0) + res;
      const mergeSame = () => {
        for (let k = 0; k + 1 < runs.length; k++) if (runs[k].c === runs[k + 1].c) { runs[k].q1 = runs[k + 1].q1; runs.splice(k + 1, 1); k--; }
        if (closed && runs.length > 1 && runs[0].c === runs[runs.length - 1].c) { runs[runs.length - 1].q1 = runs[0].q1 + N; runs.shift(); }
      };
      mergeSame();
      for (let guard = 0; guard < 4 * N; guard++) {
        if (runs.length <= (closed ? 3 : 1)) break;
        let mi = -1, ml = minRun;
        runs.forEach((r, k) => { const L0 = rlen(r); if (L0 < ml) { ml = L0; mi = k; } });
        if (mi < 0) break;
        const r = runs[mi];
        const prev = mi > 0 ? mi - 1 : (closed ? runs.length - 1 : -1);
        const next = mi < runs.length - 1 ? mi + 1 : (closed ? 0 : -1);
        const mid = Math.floor((r.q0 + r.q1) / 2);
        if (prev < 0) runs[next].q0 = r.q0;
        else if (next < 0) runs[prev].q1 = r.q1;
        else {
          runs[prev].q1 = mi === 0 ? mid + N : mid;
          runs[next].q0 = mi === runs.length - 1 ? mid + 1 - N : mid + 1;
        }
        runs.splice(mi, 1);
        mergeSame();
      }
      // korte frie strekk (avrundede hjørner, tre over takkanten) mellom to rettede strekk: la naboene møtes
      for (let guard = 0; guard < 4 * N; guard++) {
        let did = false;
        for (let k = 0; k < runs.length; k++) {
          const r = runs[k];
          if (r.c !== -1 || rlen(r) > 2.5 || runs.length <= (closed ? 3 : 1)) continue;
          const kp = k > 0 ? k - 1 : (closed ? runs.length - 1 : -1);
          const kn = k < runs.length - 1 ? k + 1 : (closed ? 0 : -1);
          if (kp === kn) continue;
          const mid = Math.floor((r.q0 + r.q1) / 2);
          if (kp < 0) { if (runs[kn].c < 0) continue; runs[kn].q0 = r.q0; }
          else if (kn < 0) { if (runs[kp].c < 0) continue; runs[kp].q1 = r.q1; }
          else {
            if (runs[kp].c < 0 || runs[kn].c < 0) continue;
            if (angDiff180(cand[runs[kp].c].ang, cand[runs[kn].c].ang) < 30 / DEG) continue;
            runs[kp].q1 = k === 0 ? mid + N : mid;
            runs[kn].q0 = k === runs.length - 1 ? mid + 1 - N : mid + 1;
          }
          runs.splice(k, 1); did = true; break;
        }
        if (!did) break;
        mergeSame();
      }
      if (closed && runs.length < 3) return null;
      // frie strekk kan inneholde hjørner: del med Douglas–Peucker
      const out = [];
      for (const r of runs) {
        if (r.c >= 0 || rlen(r) < 2 * minRun) { out.push(r); continue; }
        const P = [];
        for (let q = r.q0; q <= r.q1; q++) P.push(pts[idxAt(q)]);
        const ix = dpIdx(P, tol);
        for (let k = 1; k < ix.length; k++) out.push({ c: -1, q0: r.q0 + (k === 1 ? 0 : ix[k - 1] + 1), q1: r.q0 + ix[k] });
      }
      const fitRun = (r) => {
        const L0 = rlen(r);
        const trim = Math.round(Math.min(0.35, 0.2 * L0) / res);
        let P = [];
        for (let q = r.q0 + trim; q <= r.q1 - trim; q++) P.push(pts[idxAt(q)]);
        if (P.length < 3) { P = []; for (let q = r.q0; q <= r.q1; q++) P.push(pts[idxAt(q)]); }
        // bare synlige kantpunkter (ikke der et tre dekker kanten), når det er nok av dem
        const vis = P.filter((p) => p[2] !== 1);
        if (vis.length < P.length && vis.length >= Math.max(4, 0.3 * P.length)) P = vis;
        let line;
        const cd = r.c >= 0 ? cand[r.c] : null;
        if (cd && cd.plane) line = fitsLine(cd.plane, P) ? cd.plane : fixedLine(P, cd.ang, true);
        // takfot/toppkant er vannrett: følger alltid flatens strøk. Andre retninger kan avvike.
        else if (cd && !cd.strike && L0 > 3 && angDiff180(tlsAngle(P), cd.ang) > 10 / DEG) line = robustFit(P, cand.map((c) => c.ang), L0);
        else if (cd) line = fixedLine(P, cd.ang, true);
        else line = robustFit(P, cand.map((c) => c.ang), L0);
        return { i0: idxAt(r.q0), i1: idxAt(r.q1), q0: r.q0, q1: r.q1, c: r.c, line, len: L0 };
      };
      let segs = out.map(fitRun);
      // trapp: flere korte stykker etter hverandre som egentlig er én skrå, rett kant -> én linje
      {
        const ptsOfR = (sg) => { const P = []; for (let q = sg.q0; q <= sg.q1; q++) P.push(pts[idxAt(q)]); return P; };
        const angs = cand.map((c) => c.ang);
        const tryMerge = (k, j) => {
          let P = [];
          for (let t = k; t <= j; t++) P = P.concat(ptsOfR(segs[t]));
          const L0 = segs.slice(k, j + 1).reduce((t, sg) => t + sg.len, 0);
          const ln = robustFit(P, angs, L0);
          if (!ln) return null;
          if (ln.snapped || L0 < 4 || j - k < 3 || angs.some((a) => angDiff180(a, lineAngle(ln)) < 15 / DEG)) return null; // bare ekte skrå kanter
          const cnt = new Map();
          for (const sg of segs.slice(k, j + 1)) cnt.set(sg.c, (cnt.get(sg.c) || 0) + 1);
          if (cnt.size < 2 || [...cnt.values()].filter((v) => v >= 2).length < 2) return null; // vekslende retninger
          const r = P.map((p) => Math.abs(resid(ln, p))).sort((a, b) => a - b);
          return r[Math.floor(0.9 * (r.length - 1))] <= 0.4 && r.reduce((t, v) => t + v, 0) / r.length <= 0.2 ? { ln, L0 } : null;
        };
        // en kul i en ellers rett kant (like, kolineære naboer på begge sider) er ikke en trapp
        const bump = (k, j) => {
          const A = segs[k - 1], B = segs[j + 1];
          if (!A || !B || !A.line || !B.line || A.line.plane || B.line.plane) return false;
          if (angDiff180(lineAngle(A.line), lineAngle(B.line)) > 8 / DEG) return false;
          const p = pts[B.i0], r = resid(B.line, p);
          return Math.abs(resid(A.line, [p[0] - r * B.line.nx, p[1] - r * B.line.ny])) <= 0.6;
        };
        const shortS = (sg) => sg.len <= 3 && !(sg.line && sg.line.plane);
        for (let k = 0; k < segs.length; k++) {
          if (!shortS(segs[k])) continue;
          let best = null, bj = -1;
          for (let j = k + 3; j < segs.length && shortS(segs[j]) && shortS(segs[k + 1]) && shortS(segs[k + 2]); j++) { const m = bump(k, j) ? null : tryMerge(k, j); if (m) { best = m; bj = j; } else if (j - k >= 6) break; }
          if (best) {
            const first = segs[k], last = segs[bj];
            segs.splice(k, bj - k + 1, { i0: first.i0, i1: last.i1, q0: first.q0, q1: last.q1, c: -1, line: best.ln, len: best.L0 });
          }
        }
      }
      // nesten parallelle naboer med lite sprang: slå sammen (unngår små trappetrinn i rette kanter)
      for (let guard = 0; guard < 4 * N; guard++) {
        let did = false;
        for (let k = 0; k < segs.length && segs.length > (closed ? 3 : 1); k++) {
          const k2 = k + 1 < segs.length ? k + 1 : (closed ? 0 : -1);
          if (k2 < 0 || k2 === k) continue;
          const a = segs[k], b = segs[k2];
          if (!a.line || !b.line || a.line.plane || b.line.plane) continue;
          if (angDiff180(lineAngle(a.line), lineAngle(b.line)) > 8 / DEG) continue;
          const bp = pts[b.i0];
          const pb = [bp[0] - resid(b.line, bp) * b.line.nx, bp[1] - resid(b.line, bp) * b.line.ny];
          if (Math.abs(resid(a.line, pb)) > 0.5) continue;
          const r = { c: a.len >= b.len ? a.c : b.c, q0: a.q0, q1: k2 === 0 ? b.q1 + N : b.q1 };
          const m = fitRun(r);
          segs.splice(k, 1, m);
          segs.splice(k2 > k ? k + 1 : 0, 1);
          did = true; break;
        }
        if (!did) break;
      }
      // Små hakk, tenner og sikksakk (hull i laserdata, rekkverk, tre over takkanten): fjern det korte stykket
      // som endrer omrisset minst, så lenge endringen er under 1,5 m² og stykket er kortere enn 2,5 m.
      const parL = (x, y) => x && y && x.line && y.line && !x.line.plane && !y.line.plane && angDiff180(lineAngle(x.line), lineAngle(y.line)) < 8 / DEG;
      const ptsOf = (sg) => { const P = []; let q1 = sg.q1; while (q1 < sg.q0) q1 += N; for (let q = sg.q0; q <= q1; q++) P.push(pts[idxAt(q)]); return P; };
      const unwrap = (x, y) => { let q1 = y.q1; while (q1 < x.q0) q1 += N; return q1; };
      const isect = (l1, l2) => { const det = l1.nx * l2.ny - l1.ny * l2.nx; if (Math.abs(det) < Math.sin(20 / DEG)) return null; return [(l1.d * l2.ny - l2.d * l1.ny) / det, (l1.nx * l2.d - l2.nx * l1.d) / det]; };
      const proj = (ln, p) => { const r = resid(ln, p); return [p[0] - r * ln.nx, p[1] - r * ln.ny]; };
      for (let guard = 0; guard < (light ? 0 : 400); guard++) {
        const n = segs.length;
        if (n <= (closed ? 3 : 1)) break;
        const g = (j) => closed ? segs[((j % n) + n) % n] : (j >= 0 && j < n ? segs[j] : null);
        const J = (x, y) => joinVerts(x.line, y.line, pts[y.i0]);
        let best = null;
        for (let k = 0; k < n; k++) {
          const S = g(k);
          if (!S.line || S.line.plane) continue;
          const A = g(k - 1), B = g(k + 1);
          const jA = A ? J(A, S) : [pts[0]], jB = B ? J(S, B) : [pts[N - 1]];
          const p1 = jA[jA.length - 1], p2 = jB[0];
          const chordS = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
          if (chordS > 6) continue;
          let cost, apply;
          if (A && B) {
            const sA = g(k - 2) ? J(g(k - 2), A) : [pts[0]], eB = g(k + 2) ? J(B, g(k + 2)) : [pts[N - 1]];
            const a0 = sA[sA.length - 1], b1 = eB[0];
            const oldP = [a0].concat(jA, jB, [b1]);
            if (parL(A, B) && !(A.line.plane || B.line.plane)) {
              const base = A.len >= B.len ? A : B;
              const ln = fixedLine(ptsOf(A).concat(ptsOf(B)), lineAngle(base.line), base.line.snapped);
              cost = Math.abs(shoelace(oldP.concat([proj(ln, b1), proj(ln, a0)])));
              apply = () => ({ rm: [k - 1, k, k + 1], seg: { i0: A.i0, i1: B.i1, q0: A.q0, q1: unwrap(A, B), c: base.c, line: ln, len: A.len + S.len + B.len } });
            } else {
              const X = isect(A.line, B.line);
              if (!X || Math.hypot(X[0] - (p1[0] + p2[0]) / 2, X[1] - (p1[1] + p2[1]) / 2) > 3) continue;
              cost = Math.abs(shoelace([a0].concat(jA, jB, [b1], [X])));
              apply = () => {
                const mid = S.q0 + Math.floor((unwrap(S, S) - S.q0) / 2);
                return { rm: [k], extendA: [k - 1, mid], extendB: [k + 1, mid + 1] };
              };
            }
          } else {
            // endestykke i åpen kjede: naboen tar over, knutepunktet får hjørnet
            const nb = A || B;
            if (!nb || !nb.line) continue;
            void proj;
            // ny kant går rett fra knutepunktet til nabostykkets andre ende
            const endP = A ? pts[N - 1] : pts[0], jp = A ? p1 : p2;
            let far;
            if (A) { const z = g(k - 2) ? J(g(k - 2), A) : [pts[0]]; far = z[z.length - 1]; }
            else { const z = g(k + 2) ? J(B, g(k + 2)) : [pts[N - 1]]; far = z[0]; }
            cost = Math.abs(shoelace([endP, jp, far]));
            apply = () => (A ? { rm: [k], extendA: [k - 1, S.q1] } : { rm: [k], extendB: [k + 1, S.q0] });
          }
          // små hakk (< 1,5 m², stykke < 2,5 m), eller smale spisser (gjennomsnittlig bredde < 0,7 m)
          const okRm = (chordS <= 2.5 && cost <= 1.5) || cost <= 0.35 * chordS;
          if (okRm && (!best || cost < best.cost)) best = { cost, apply };
        }
        if (!best) break;
        const op = best.apply();
        const at = (j) => ((j % n) + n) % n;
        if (op.extendA) { const x = segs[at(op.extendA[0])]; x.q1 = op.extendA[1] < x.q0 ? op.extendA[1] + N : op.extendA[1]; x.i1 = idxAt(x.q1); x.len = sU(x.q1) - sU(x.q0) + res; }
        if (op.extendB) { const x = segs[at(op.extendB[0])]; x.q0 = op.extendB[1]; x.i0 = idxAt(x.q0); if (x.q1 < x.q0) x.q1 += N; x.len = sU(x.q1) - sU(x.q0) + res; }
        if (op.seg) {
          const first = at(op.rm[0]);
          if (closed) { segs = segs.slice(first).concat(segs.slice(0, first)); segs.splice(0, 3, op.seg); }
          else segs.splice(first, 3, op.seg);
        } else segs.splice(at(op.rm[0]), 1);
      }
      // korte, ikke-rettede stubber inntil knutepunkt (avrundet hjørne): fjernes, hjørnet bestemmes av linjene
      if (!closed && !light) {
        // lengde målt på den tegnede kanten: fra knutepunktet til skjæringen med nabostykket
        const geo = (sg, nb, first) => { const J0 = joinVerts(first ? sg.line : nb.line, first ? nb.line : sg.line, pts[first ? nb.i0 : sg.i0]); const p = first ? J0[0] : J0[J0.length - 1]; const e = first ? pts[0] : pts[N - 1]; return Math.hypot(p[0] - e[0], p[1] - e[1]); };
        const chamfer = (sg, nb) => { const a = angDiff180(lineAngle(sg.line), lineAngle(nb.line)); return a > 15 / DEG && a < 75 / DEG; };
        const stub = (sg, nb, first) => sg.line && nb.line && !sg.line.plane && ((d) => d <= 0.8 || (d <= 3.0 && !sg.line.snapped && chamfer(sg, nb)))(geo(sg, nb, first));
        while (segs.length > 1 && stub(segs[0], segs[1], true)) { segs[1].q0 = 0; segs[1].i0 = 0; segs[1].len = sU(segs[1].q1) + res; segs.shift(); }
        while (segs.length > 1 && stub(segs[segs.length - 1], segs[segs.length - 2], false)) { const x = segs[segs.length - 2]; x.q1 = N - 1; x.i1 = N - 1; x.len = sU(N - 1) - sU(x.q0) + res; segs.pop(); }
      }
      return segs;
    }

    for (const ch of kept) {
      const A = ch.left, B = ch.right;
      const internal = A >= 0 && B >= 0 && partOf[A] === partOf[B] ? planeLine(A, B) : null;
      ch.kind = A < 0 || B < 0 ? 'outline' : internal ? 'internal' : (partOf[A] === partOf[B] ? 'same' : 'step');
      const cand = [];
      const addC = (ang, plane, strike) => {
        const ex = cand.find((c) => angDiff180(c.ang, ang) < 3 / DEG && !c.plane === !plane);
        if (ex) { if (strike) ex.strike = true; return; }
        cand.push({ ang, plane: plane || null, strike: !!strike });
      };
      if (internal) addC(lineAngle(internal), internal);
      for (const f of [A, B]) if (f >= 0) {
        if (facetDirs[f].length) { addC(facetDirs[f][0], null, ch.left < 0 || ch.right < 0); addC(facetDirs[f][1]); }
        if (partDir.has(partOf[f])) for (const a of partDir.get(partOf[f])) addC(a);
      }
      const pts = ch.loop ? ch.pts : [cornerXY(ch.a)].concat(ch.pts, [cornerXY(ch.b)]);
      const N = pts.length;
      ch.ptsAll = pts;
      ch.cand = cand;
      if (!ch.loop && internal && fitsLine(internal, ch.pts)) { ch.segs = [{ i0: 0, i1: N - 1, line: internal, len: ch.n * res }]; continue; }
      if (!ch.loop && ch.n * res < 1.5 * minRun) {
        const line = internal && fitsLine(internal, ch.pts) ? internal : robustFit(ch.pts, cand.map((c) => c.ang), ch.n * res);
        ch.segs = [{ i0: 0, i1: N - 1, line, len: ch.n * res }];
        continue;
      }
      const segs = runSegs(pts, ch.loop, cand);
      if (!segs) {
        if (ch.loop) { ch.segs = null; ch.raw = simplifyRing(pts, tol); continue; }
        ch.segs = [{ i0: 0, i1: N - 1, line: robustFit(ch.pts, cand.map((c) => c.ang), ch.n * res), len: ch.n * res }];
        continue;
      }
      ch.segs = segs;
    }

    // --- 4. knutepunkter: minste kvadraters skjæring av linjene som møtes
    const wOf = (s) => !s || !s.line ? 0 : s.line.plane ? 3 : (s.line.snapped ? 1.5 : 1) * Math.min(1, s.len / 2);
    const nodeAcc = new Map();
    const addN = (g, s, corner) => {
      let a = nodeAcc.get(g);
      if (!a) { a = { A: [0, 0, 0], b: [0, 0], W: 0, cx: 0, cy: 0, nc: 0 }; nodeAcc.set(g, a); }
      a.cx += corner[0]; a.cy += corner[1]; a.nc++;
      const wt = wOf(s);
      if (!wt) return;
      const ln = s.line;
      (a.lines || (a.lines = [])).push({ ln, wt });
      a.A[0] += wt * ln.nx * ln.nx; a.A[1] += wt * ln.nx * ln.ny; a.A[2] += wt * ln.ny * ln.ny;
      a.b[0] += wt * ln.nx * ln.d; a.b[1] += wt * ln.ny * ln.d; a.W += wt;
    };
    for (const ch of kept) {
      if (ch.loop) continue;
      const s0 = ch.segs ? ch.segs[0] : null, s1 = ch.segs ? ch.segs[ch.segs.length - 1] : null;
      addN(ch.ga, s0, cornerXY(ch.a));
      addN(ch.gb, s1, cornerXY(ch.b));
    }
    const nodePos = new Map();
    const maxShift = Math.max(2.5, 8 * res);
    for (const [g, a] of nodeAcc) {
      const cx0 = a.cx / a.nc, cy0 = a.cy / a.nc;
      const eps = 0.01 * a.W + 1e-6;
      const A0 = a.A[0] + eps, A1 = a.A[1], A2 = a.A[2] + eps;
      const b0 = a.b[0] + eps * cx0, b1 = a.b[1] + eps * cy0;
      const det = A0 * A2 - A1 * A1;
      let p = [cx0, cy0];
      const L0 = a.lines || [];
      const fit = (q) => L0.every((l) => Math.abs(resid(l.ln, q)) <= 0.6);
      let ok = false;
      if (Math.abs(det) > 1e-12) {
        const q = [(b0 * A2 - b1 * A1) / det, (A0 * b1 - A1 * b0) / det];
        if (Math.hypot(q[0] - cx0, q[1] - cy0) <= maxShift && fit(q)) { p = q; ok = true; }
      }
      if (!ok && L0.length >= 2) {
        // linjene møtes ikke i ett punkt: bruk skjæringen mellom to linjer som flest/tyngst linjer stemmer med
        let best = null;
        for (let i = 0; i < L0.length; i++) for (let j = i + 1; j < L0.length; j++) {
          const l1 = L0[i].ln, l2 = L0[j].ln;
          const dt = l1.nx * l2.ny - l1.ny * l2.nx;
          if (Math.abs(dt) < Math.sin(30 / DEG)) continue;
          const q = [(l1.d * l2.ny - l2.d * l1.ny) / dt, (l1.nx * l2.d - l2.nx * l1.d) / dt];
          const sh = Math.hypot(q[0] - cx0, q[1] - cy0);
          if (sh > maxShift) continue;
          const score = L0.reduce((t, l) => t + l.wt * Math.min(Math.abs(resid(l.ln, q)), 1.0), 0) + 0.15 * sh;
          if (!best || score < best.score) best = { q, score };
        }
        if (best) p = best.q;
      }
      nodePos.set(g, p);
    }

    // --- 5. polylinje per kjede
    function joinVerts(l1, l2, bp) {
      if (!l1 || !l2) return [bp];
      const det = l1.nx * l2.ny - l1.ny * l2.nx;
      if (Math.abs(det) > Math.sin(20 / DEG)) {
        const x = (l1.d * l2.ny - l2.d * l1.ny) / det, y = (l1.nx * l2.d - l2.nx * l1.d) / det;
        if (Math.hypot(x - bp[0], y - bp[1]) < Math.max(1.5, 3 * tol)) return [[x, y]];
      }
      const pr = (ln) => { const r = resid(ln, bp); return [bp[0] - r * ln.nx, bp[1] - r * ln.ny]; };
      return [pr(l1), pr(l2)];
    }
    // ch.poly = hjørnepunkter; ch.edgeLine[j] = linjen kant j (poly[j] -> poly[j+1]) ligger på (null = forbindelse)
    function buildPoly(ch) {
      if (ch.loop) {
        if (!ch.segs) { ch.poly = ch.raw; ch.edgeLine = ch.raw.map(() => null); return; }
        const S = ch.segs, poly = [], el = [];
        for (let k = 0; k < S.length; k++) {
          const J = joinVerts(S[(k + S.length - 1) % S.length].line, S[k].line, ch.ptsAll[S[k].i0]);
          if (J.length === 2) { poly.push(J[0]); el.push(null); }
          poly.push(J[J.length - 1]); el.push(S[k].line);
        }
        ch.poly = poly; ch.edgeLine = el;
        return;
      }
      const poly = [nodePos.get(ch.ga)], el = [];
      const S = ch.segs || [{ line: null }];
      for (let k = 0; k + 1 < S.length; k++) {
        const J = joinVerts(S[k].line, S[k + 1].line, ch.ptsAll[S[k + 1].i0]);
        poly.push(J[0]); el.push(S[k].line);
        if (J.length === 2) { poly.push(J[1]); el.push(null); }
      }
      poly.push(nodePos.get(ch.gb)); el.push(S[S.length - 1].line);
      ch.poly = poly; ch.edgeLine = el;
    }
    // avvik mellom råkanten og den rette linjen (største avstand, ser bort fra 3 % verste punkter)
    function deviation(ch) {
      const P = ch.poly, m = ch.loop ? P.length : P.length - 1;
      const vis = ch.pts.filter((q) => q[2] !== 1);
      const Q = vis.length >= Math.max(6, 0.3 * ch.pts.length) ? vis : ch.pts;
      const d = Q.map((q) => { let best = Infinity; for (let j = 0; j < m; j++) { const A = P[j], B = P[(j + 1) % P.length]; best = Math.min(best, distToSeg(q[0], q[1], A[0], A[1], B[0], B[1])); } return best; });
      d.sort((x, y) => x - y);
      return d[Math.floor(0.97 * (d.length - 1))];
    }
    const maxDev = Math.max(1.0, 3 * res);
    for (const ch of kept) {
      buildPoly(ch);
      if (!ch.segs || ch.pts.length < 6 || deviation(ch) <= maxDev) continue;
      const segs2 = runSegs(ch.ptsAll, ch.loop, ch.cand, true);
      if (segs2) { ch.segs = segs2; buildPoly(ch); if (deviation(ch) <= maxDev) continue; }
      // siste utvei: forenklet råkant (tro mot dataene)
      if (ch.loop) { ch.segs = null; ch.raw = simplifyRing(ch.pts, tol); buildPoly(ch); continue; }
      const ix = dpIdx(ch.ptsAll, tol);
      ch.poly = [nodePos.get(ch.ga)].concat(ix.slice(1, -1).map((i) => ch.ptsAll[i]), [nodePos.get(ch.gb)]);
      ch.edgeLine = ch.poly.slice(1).map(() => null);
    }

    // --- 6. ringer per flate (flaten til venstre = mot klokka)
    const out = Array.from({ length: F }, () => ({ rings: [], area: 0, ok: true }));
    const dirs = Array.from({ length: F }, () => []);
    for (const ch of kept) {
      if (ch.left >= 0) dirs[ch.left].push({ s: ch.ga, e: ch.gb, poly: ch.poly, loop: ch.loop });
      if (ch.right >= 0) dirs[ch.right].push({ s: ch.gb, e: ch.ga, poly: ch.poly.slice().reverse(), loop: ch.loop });
    }
    for (let f = 0; f < F; f++) {
      const list = dirs[f];
      const used = new Uint8Array(list.length);
      const byStart = new Map();
      list.forEach((dc, k) => { if (dc.loop) return; if (!byStart.has(dc.s)) byStart.set(dc.s, []); byStart.get(dc.s).push(k); });
      for (let k = 0; k < list.length; k++) {
        if (used[k]) continue;
        used[k] = 1;
        const dc = list[k];
        if (dc.loop) { if (dc.poly.length >= 3) out[f].rings.push(dc.poly.slice()); continue; }
        const ring = dc.poly.slice(0, -1);
        let cur = dc.e, guard = 0;
        while (cur !== dc.s && guard++ < list.length + 2) {
          const cands = (byStart.get(cur) || []).filter((j) => !used[j]);
          if (!cands.length) { out[f].ok = false; break; }
          const j = cands[0];
          used[j] = 1;
          ring.push(...list[j].poly.slice(0, -1));
          cur = list[j].e;
        }
        if (cur !== dc.s) out[f].ok = false;
        if (ring.length >= 3) out[f].rings.push(ring);
      }
      out[f].area = out[f].rings.reduce((s, r) => s + shoelace(r), 0);
      out[f].rings.sort((p, q) => shoelace(q) - shoelace(p));
    }
    return { facets: out, chains: kept };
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
    const units = input.units || null; // andre adresser i nærheten [{E, N, label, sameProperty}]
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
    if (property) {
      // Bygg som krysser eiendomsgrensen (tomannsbolig, rekkehus) analyseres i sin helhet og deles senere ved den
      // mest sannsynlige skillelinjen: forhøyede celler som henger sammen med forhøyede celler på eiendommen tas med,
      // inntil 20 m utenfor grensen.
      const depth = new Int16Array(N).fill(-1);
      const q = [];
      for (let i = 0; i < N; i++) if (inProp[i] && hgt[i] > P.minHeight) { depth[i] = 0; q.push(i); }
      const maxD = Math.round(20 / res);
      for (let qi = 0; qi < q.length; qi++) {
        const i = q[qi];
        const r0 = Math.floor(i / w), c0 = i % w;
        for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const r = r0 + dr, c = c0 + dc;
          if (r < 0 || r >= h || c < 0 || c >= w) continue;
          const k = r * w + c;
          if (depth[k] >= 0 || !(hgt[k] > P.minHeight)) continue;
          depth[k] = inProp[k] ? 0 : depth[i] + 1;
          if (depth[k] > maxD) continue;
          zone[k] = 1;
          q.push(k);
        }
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
        if (!o) { o = { near: 0, mis: [], misGap: [], dA: [], dB: [] }; pairs.set(key, o); }
        const pA = regions[L].plane, pB = regions[M].plane;
        const mis = Math.abs((planeZ(pA, i) + planeZ(pA, j)) / 2 - (planeZ(pB, i) + planeZ(pB, j)) / 2);
        // fortegn for (z_lavest-id - z_høyest-id) i cellen på hver side: ved møne/kilrenne krysser planene hverandre
        // mellom flatene (motsatt fortegn), ved sprang ligger det ene planet over det andre på begge sider
        if (o.dA.length < 600) {
          const lo = L < M ? pA : pB, hi = L < M ? pB : pA;
          const iA = L < M ? i : j, iB = L < M ? j : i;
          o.dA.push(planeZ(lo, iA) - planeZ(hi, iA));
          o.dB.push(planeZ(lo, iB) - planeZ(hi, iB));
        }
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
      // Sprang der det ene taket går ut over det andre (to møner i ulik høyde): planene krysser ikke mellom flatene.
      if (continuous && o.dA.length >= 6) {
        const mA = percentile(o.dA, 0.5), mB = percentile(o.dB, 0.5);
        if (Math.sign(mA) === Math.sign(mB) && Math.min(Math.abs(mA), Math.abs(mB)) >= 0.25) continuous = false;
      }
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
    const neighborParts = new Set();
    for (const P2 of partInfo.values()) {
      const area = P2.cells * res * res;
      const attached = (touchesPart.get(P2.pid) || new Set()).has(mainPid);
      let keep = P2.pid === mainPid;
      if (!keep) {
        // på eiendommen: mest innenfor, eller en vesentlig del innenfor (deles senere ved grensen)
        const insideOk = !property || P2.inProp / P2.cells >= 0.5 || P2.inProp * res * res >= (attached ? 8 : 15);
        const nearOk = property || footprint ? true : Math.hypot(P2.sx / P2.cells - mainCx, P2.sy / P2.cells - mainCy) <= 25;
        const planarOk = attached || P2.rmsW / P2.cells <= Math.max(0.08, 2.5 * sigma);
        keep = insideOk && nearOk && planarOk && area >= (attached ? 2 : 8);
        // naboens halvdel med eget takplan (sprang ved skilleveggen): tas med som egen del, ikke krysset av
        if (!keep && property && !insideOk && attached && planarOk && area >= 8) { keep = true; neighborParts.add(P2.pid); }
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
    // --- 7b. Bygg som deles med naboen (tomannsbolig, rekkehus).
    // Eiendomsgrenser følger sjelden skilleveggen nøyaktig. Mest sannsynlige skillelinje:
    //  1) der takflatene allerede er delt (to boliger har sjelden helt like takplan): følg flategrensen
    //  2) ett gjennomgående tak: rett linje vinkelrett på mønet, lagt midt i bygget når grensen ligger nær midten,
    //     ellers der eiendomsgrensen krysser taket
    //  3) ligger alle flater hovedsakelig på egen tomt, er det bare takutstikk/unøyaktig grense: ingen deling
    // Den andre boligens del blir en egen del som kan krysses av (hele bygget).
    const clippedParts = new Set();
    const splitOf = new Map(); // ny del-id -> info
    const splitMeta = new Map(); // delt del-id -> info
    let nextPid = 1 << 20;
    const partCellsOf = (pid) => { const a = []; for (let i = 0; i < N; i++) if (roof[i] && own[i] >= 0 && partOfRegion[own[i]] === pid) a.push(i); return a; };
    function partAxis(cells) {
      // mønets retning: arealvektet strøk for skrå flater (dobbel vinkel), ellers hovedaksen til cellene
      let sx = 0, sy = 0;
      const cnt = new Map();
      for (const i of cells) cnt.set(own[i], (cnt.get(own[i]) || 0) + 1);
      for (const [rid, n] of cnt) {
        const pl = regions[rid].plane;
        if (!pl) continue;
        const sl = Math.hypot(pl.a, pl.b);
        if (Math.atan(sl) * DEG <= 8) continue;
        const st = Math.atan2(pl.a, -pl.b);
        sx += n * Math.cos(2 * st); sy += n * Math.sin(2 * st);
      }
      if (sx || sy) return Math.atan2(sy, sx) / 2;
      let mx = 0, my = 0;
      for (const i of cells) { mx += cx(i); my += cy(i); }
      mx /= cells.length; my /= cells.length;
      let a = 0, b = 0, c2 = 0;
      for (const i of cells) { const dx = cx(i) - mx, dy = cy(i) - my; a += dx * dx; b += dy * dy; c2 += dx * dy; }
      return 0.5 * Math.atan2(2 * c2, a - b);
    }
    // Flytter cellene i delen der keep(i) er usann til en ny del (samme takplan, egne flater).
    function splitPart(pid, cells, keep, meta) {
      if (meta.drop) {
        // frittstående bygg over grensen: bare vår del måles
        let moved = 0;
        for (const i of cells) if (!keep(i)) { roof[i] = 0; own[i] = -1; moved++; }
        if (moved) clippedParts.add(pid);
        return moved;
      }
      const newPid = nextPid++;
      const cloneOf = new Map();
      let moved = 0;
      for (const i of cells) {
        if (keep(i)) continue;
        const rid = own[i];
        let nid = cloneOf.get(rid);
        if (nid === undefined) {
          nid = regions.length;
          const src = regions[rid];
          regions.push({ id: nid, acc: src.acc, members: [], plane: src.plane });
          partOfRegion.push(newPid);
          cloneOf.set(rid, nid);
        }
        own[i] = nid;
        if (label[i] === rid) label[i] = nid;
        moved++;
      }
      for (const [rid, nid] of cloneOf) {
        const src = regions[rid], keepM = [], moveM = [];
        for (const m of src.members) (label[m] === nid ? moveM : keepM).push(m);
        src.members = keepM; regions[nid].members = moveM;
      }
      if (!moved) return 0;
      splitOf.set(newPid, Object.assign({ from: pid }, meta));
      splitMeta.set(pid, Object.assign({ other: newPid }, meta));
      clippedParts.add(pid);
      return moved;
    }
    // Rett skillelinje: retning rettet inn etter mønet, flyttet til midten av bygget når den ligger nær.
    function straightSplit(cells, ang0, s0Pt, ourTest, allowMid) {
      const u = partAxis(cells);
      let ang = ang0;
      for (const c of [u, u + PI / 2]) if (angDiff180(ang0, c) < 30 / DEG) { ang = c; break; }
      const nx = -Math.sin(ang), ny = Math.cos(ang);
      const sv = cells.map((i) => nx * cx(i) + ny * cy(i)).sort((a, b) => a - b);
      const smin = sv[Math.floor(0.02 * (sv.length - 1))], smax = sv[Math.floor(0.98 * (sv.length - 1))];
      const smid = (smin + smax) / 2, s0 = nx * s0Pt[0] + ny * s0Pt[1];
      let s = s0, how = 'linje';
      // midt i bygget: bare for hovedhuset i en tomannsbolig (et bygg på inntil ~32 m), der grensen ligger nær midten
      if (allowMid && smax - smin <= 32 && Math.abs(s0 - smid) <= Math.max(2.0, 0.12 * (smax - smin))) { s = smid; how = 'midt'; }
      let pos = 0, neg = 0;
      for (const i of cells) if (ourTest(i)) { if (nx * cx(i) + ny * cy(i) - s >= 0) pos++; else neg++; }
      const sign = pos >= neg ? 1 : -1;
      return { how, keep: (i) => sign * (nx * cx(i) + ny * cy(i) - s) >= 0 };
    }
    // Deling etter flater: alle større flater ligger klart på én side av linjen?
    function facetSplit(cells, sideOf) {
      const rIn = new Map(), rAll = new Map();
      for (const i of cells) { const r = own[i]; rAll.set(r, (rAll.get(r) || 0) + 1); if (sideOf(i)) rIn.set(r, (rIn.get(r) || 0) + 1); }
      let straddle = false, keepN = 0;
      const keepReg = new Set();
      for (const [r, m] of rAll) {
        const f = (rIn.get(r) || 0) / m;
        if (m * res * res >= 3 && f > 0.25 && f < 0.75) straddle = true;
        if (f >= 0.5) { keepReg.add(r); keepN += m; }
      }
      return { straddle, keepReg, keepN, n: cells.length };
    }
    const fitLineCells = (pts) => {
      let mx = 0, my = 0;
      for (const p of pts) { mx += p[0]; my += p[1]; }
      mx /= pts.length; my /= pts.length;
      let a = 0, b = 0, c2 = 0;
      for (const p of pts) { const dx = p[0] - mx, dy = p[1] - my; a += dx * dx; b += dy * dy; c2 += dx * dy; }
      return { ang: 0.5 * Math.atan2(2 * c2, a - b), c: [mx, my] };
    };
    if (property) {
      const pids = new Set();
      for (let i = 0; i < N; i++) if (roof[i] && own[i] >= 0) pids.add(partOfRegion[own[i]]);
      for (const pid of pids) {
        if (neighborParts.has(pid)) continue; // naboens egen del (eget takplan): deles ikke
        const cells = partCellsOf(pid);
        if (!cells.length) continue;
        let nIn = 0;
        for (const i of cells) if (inProp[i]) nIn++;
        const nOut = cells.length - nIn;
        if (!(nOut * res * res > 3 && nOut / cells.length > 0.08)) continue;
        const attachedPart = pid === mainPid || (touchesPart.get(pid) || new Set()).has(mainPid);
        const drop = !attachedPart;
        const fs = facetSplit(cells, (i) => inProp[i]);
        if (!fs.straddle && fs.keepN === fs.n) continue; // bare takutstikk over grensen: hele bygget er vårt
        if (!fs.straddle && fs.keepN > 0) {
          splitPart(pid, cells, (i) => fs.keepReg.has(own[i]), { method: 'flater', source: 'eiendom', defaultOn: false, drop });
          continue;
        }
        // grenselinjen over taket: celler på grensen mellom innenfor/utenfor
        const inPart = new Uint8Array(N);
        for (const i of cells) inPart[i] = 1;
        const bpts = [];
        for (const i of cells) {
          const r0 = Math.floor(i / w), c0 = i % w;
          for (const [dr, dc] of [[0, 1], [1, 0]]) {
            const r = r0 + dr, c = c0 + dc;
            if (r >= h || c >= w) continue;
            const k = r * w + c;
            if (inPart[k] && inProp[k] !== inProp[i]) bpts.push([(cx(i) + cx(k)) / 2, (cy(i) + cy(k)) / 2]);
          }
        }
        if (bpts.length < 8) { splitPart(pid, cells, (i) => inProp[i], { method: 'grense', source: 'eiendom', defaultOn: false, drop }); continue; }
        const L0 = fitLineCells(bpts);
        const st = straightSplit(cells, L0.ang, L0.c, (i) => inProp[i], pid === mainPid);
        splitPart(pid, cells, st.keep, { method: st.how === 'midt' ? 'midt' : 'grense', source: 'eiendom', defaultOn: false, drop });
      }
    }
    // Flere adresser på samme tak (tomannsbolig uten eiendomsgrense gjennom bygget, eller seksjonert bolig):
    // del midt mellom adressepunktene, rettet inn etter mønet / flategrensen.
    if (units && units.length && seed && !splitMeta.has(mainPid)) {
      const cells = partCellsOf(mainPid);
      const inPart = new Uint8Array(N);
      for (const i of cells) inPart[i] = 1;
      const onRoof = (E, Nn) => {
        const c0 = Math.floor((E - x0) / res), r0 = Math.floor((y0 - Nn) / res), R = Math.round(1.5 / res);
        for (let dr = -R; dr <= R; dr++) for (let dc = -R; dc <= R; dc++) {
          const r = r0 + dr, c = c0 + dc;
          if (r >= 0 && r < h && c >= 0 && c < w && inPart[r * w + c]) return true;
        }
        return false;
      };
      // med eiendomsgrense avgjør grensen deling mot andre eiendommer; her bare adresser på samme eiendom
      const others = units.filter((u) => (!property || u.sameProperty) && isFinite(u.E) && isFinite(u.N) && Math.hypot(u.E - seed[0], u.N - seed[1]) > 3 && onRoof(u.E, u.N));
      if (others.length && cells.length) {
        let keepAll = () => true;
        let method = 'adresser';
        for (const o of others) {
          const dx = o.E - seed[0], dy = o.N - seed[1];
          const mid = [(o.E + seed[0]) / 2, (o.N + seed[1]) / 2];
          const ang0 = Math.atan2(dy, dx) + PI / 2;
          const nx = -Math.sin(ang0), ny = Math.cos(ang0);
          const ourSide = (i) => (nx * (cx(i) - mid[0]) + ny * (cy(i) - mid[1])) * (nx * (seed[0] - mid[0]) + ny * (seed[1] - mid[1])) > 0;
          const fs = facetSplit(cells, ourSide);
          let k;
          if (!fs.straddle && fs.keepN > 0 && fs.keepN < fs.n) { const kr = fs.keepReg; k = (i) => kr.has(own[i]); method = 'flater'; }
          else {
            const st = straightSplit(cells, ang0, mid, ourSide, true);
            k = st.keep; if (st.how === 'midt') method = 'midt';
          }
          const prev = keepAll;
          keepAll = (i) => prev(i) && k(i);
        }
        const same = others.every((o) => o.sameProperty);
        splitPart(mainPid, cells, keepAll, { method, source: same ? 'samme-eiendom' : 'adresse', defaultOn: same, units: others.map((o) => o.label).filter(Boolean) });
      }
    }

    // Datautsnittet må dekke vår del av bygget (naboens del bare når skillet legges midt i bygget)
    if (property) {
      const mm = splitMeta.get(mainPid);
      touchesBorder = false;
      for (let i = 0; i < N && !touchesBorder; i++) {
        if (!roof[i] || own[i] < 0) continue;
        const pid = partOfRegion[own[i]];
        if (neighborParts.has(pid)) continue;
        if (splitOf.has(pid) && !(splitOf.get(pid).from === mainPid && mm && mm.method === 'midt')) continue;
        const r = Math.floor(i / w), c = i % w;
        if (r < 2 || c < 2 || r > h - 3 || c > w - 3) touchesBorder = true;
      }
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

    // polygon per flate (for kart): rette kanter, felles kanter og hjørner med naboflatene
    let vec = null, vecLab = null, vecOcc = null;
    const vegMask = new Uint8Array(N);
    {
      const fIdx = new Map(facets.map((f, k) => [f.id, k]));
      const lab = new Int32Array(N).fill(-1);
      for (let i = 0; i < N; i++) if (roof[i] && fIdx.has(own[i])) lab[i] = fIdx.get(own[i]);
      vecLab = lab;
      try {
        cleanLabels(lab, w, h, res);
        // takkant dekket av noe høyere (trekrone over kanten, annet bygg): kantpunktet er ikke synlig
        // Bare uplan vegetasjon (eller flater skilt ut som vegetasjon) regnes som dekke; høyere bygningsdeler
        // og andre tak (plane) er ekte kanter.
        const occ = (iIn, iOut) => {
          const Tl = isFinite(hp[iIn]) ? Math.max(1.0, 0.5 * hp[iIn]) : T;
          return isFinite(hgt[iOut]) && hgt[iOut] >= Tl && z[iOut] >= z[iIn] - 0.3 && (label[iOut] < 0 || vegMask[iOut] === 1);
        };
        vecOcc = occ;
        vec = vectorizeFacets({ w, h, x0, y0, res, lab, planes: facets.map((f) => f.plane), partOf: facets.map((f) => f.part), frac: edgeFrac, occ });
        if (vec) {
          const cnt = new Float64Array(facets.length);
          for (let i = 0; i < N; i++) if (lab[i] >= 0) cnt[lab[i]]++;
          vec.facets.forEach((vf, k) => { vf.cellArea = cnt[k] * res * res; });
        }
      } catch (err) { vec = null; }
    }
    // --- 9b. Tre eller tak? Mindre flater som oppfører seg som vegetasjon tas ut av taket (egen del, ikke krysset av).
    //  Tak har rette kanter rettet inn etter bygget, skarpt fall ved takkanten og jevn flate. Tre/busk har ru flate,
    //  ujevnt omriss, kanter som skrår gradvis ned og tilfeldig retning.
    const vegParts = new Set();
    {
      const mainF = facets.filter((f) => f.part === mainPid);
      const largestMain = mainF.reduce((m, f) => (!m || f.area > m.area ? f : m), null);
      let ax = 0, ay = 0;
      for (const f of mainF) {
        const sl = Math.hypot(f.plane.a, f.plane.b);
        if (Math.atan(sl) * DEG <= 8) continue;
        const st = Math.atan2(f.plane.a, -f.plane.b);
        ax += f.area * Math.cos(4 * st); ay += f.area * Math.sin(4 * st);
      }
      const axis = ax || ay ? Math.atan2(ay, ax) / 4 : null;
      const fIdx = new Map(facets.map((f, k) => [f, k]));
      const snapLen = new Float64Array(facets.length), allLen = new Float64Array(facets.length);
      if (vec) for (const ch of vec.chains) {
        if (!ch.poly || !ch.edgeLine) continue;
        const m = ch.loop ? ch.poly.length : ch.poly.length - 1;
        for (let j = 0; j < m; j++) {
          const A = ch.poly[j], B = ch.poly[(j + 1) % ch.poly.length];
          const L0 = Math.hypot(B[0] - A[0], B[1] - A[1]);
          const ln = ch.edgeLine[j];
          const good = ln && (ln.snapped || ln.plane);
          for (const k of [ch.left, ch.right]) if (k >= 0) { allLen[k] += L0; if (good) snapLen[k] += L0; }
        }
      }
      const step = Math.max(1, Math.round(0.5 / res));
      for (const f of facets) {
        if (f === largestMain || f.area >= 30 || splitOf.has(f.part) || neighborParts.has(f.part)) continue;
        const ref = mainF.filter((g) => g !== f && g.area >= 15);
        const refRms = ref.length ? ref.reduce((t, g) => t + g.rms * g.area, 0) / ref.reduce((t, g) => t + g.area, 0) : (largestMain ? largestMain.rms : f.rms);
        const rmsRatio = f.rms / Math.max(0.01, refRms);
        const pl = f.planarCells / Math.max(1, f.nCells);
        const k = fIdx.get(f);
        const snapShare = allLen[k] > 0 ? snapLen[k] / allLen[k] : 1;
        const drops = [];
        for (let i = 0; i < N; i++) {
          if (own[i] !== f.id || !roof[i] || !(hgt[i] > 0.5)) continue;
          const r0 = Math.floor(i / w), c0 = i % w;
          for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
            const r1 = r0 + dr, c1 = c0 + dc, r2 = r0 + dr * step, c2 = c0 + dc * step;
            if (r2 < 0 || r2 >= h || c2 < 0 || c2 >= w) continue;
            const k1 = r1 * w + c1, k2 = r2 * w + c2;
            if (roof[k1]) continue;
            const Tl = isFinite(hp[i]) ? Math.max(1.0, 0.5 * hp[i]) : T;
            if (hgt[k1] >= Tl) continue; // dekket av noe høyere
            drops.push((hgt[i] - hgt[k2]) / hgt[i]);
          }
        }
        const sharp = drops.length >= 8 ? percentile(drops, 0.5) : 1;
        let align = 0;
        const sl = Math.hypot(f.plane.a, f.plane.b);
        if (axis !== null && Math.atan(sl) * DEG > 8) { const d = Math.abs(Math.atan2(f.plane.a, -f.plane.b) - axis) % (PI / 2); align = Math.min(d, PI / 2 - d) * DEG; }
        const score = (rmsRatio >= 2 && f.rms >= 0.05 ? 1 : 0) + (pl < 0.85 ? 1 : 0) + (snapShare < 0.5 ? 1 : 0) + (sharp < 0.55 ? 1 : 0) + (align > 15 ? 1 : 0);
        f.veg = { rmsRatio, pl, snapShare, sharp, align, score };
        // Ekte småflater (ark, kvist, vindfang) er like jevne som resten av taket (målt: høyst ~1,6× hovedtaket).
        if (score >= 3 || (rmsRatio >= 3 && f.rms >= 0.06 && score >= 2) || (rmsRatio >= 4 && f.rms >= 0.08)) {
          const vp = nextPid++;
          f.part = vp; partOfRegion[f.id] = vp; vegParts.add(vp); f.isVeg = true;
        }
      }
      // Tegn takflatene på nytt uten vegetasjonen: takkanten går da rett forbi treet (som ved trekrone over kanten)
      if (vec && facets.some((f) => f.isVeg)) {
        try {
          const vegIdx = new Set(facets.map((f, k) => (f.isVeg ? k : -1)).filter((k) => k >= 0));
          const lab2 = vecLab.slice();
          for (let i = 0; i < N; i++) if (vegIdx.has(lab2[i])) { lab2[i] = -1; vegMask[i] = 1; }
          const v2 = vectorizeFacets({ w, h, x0, y0, res, lab: lab2, planes: facets.map((f) => f.plane), partOf: facets.map((f) => f.part), frac: edgeFrac, occ: vecOcc });
          if (v2) {
            const cnt = new Float64Array(facets.length);
            for (let i = 0; i < N; i++) if (lab2[i] >= 0) cnt[lab2[i]]++;
            v2.facets.forEach((vf, k) => { vf.cellArea = cnt[k] * res * res; });
            vec = v2;
          }
        } catch (err) { /* behold første tegning */ }
      }
    }


    // Tak under trekroner: celler innenfor flatens rette omriss som er dekket av noe som ligger over takplanet
    // (tre over takkanten). Den rette takkanten går gjennom dem; arealet legges til som anslag.
    const occCount = (f, rings) => {
      let mnx = Infinity, mny = Infinity, mxx = -Infinity, mxy = -Infinity;
      for (const rg of rings) for (const p of rg) { mnx = Math.min(mnx, p[0]); mny = Math.min(mny, p[1]); mxx = Math.max(mxx, p[0]); mxy = Math.max(mxy, p[1]); }
      const c0 = Math.max(0, Math.floor((mnx - x0) / res)), c1 = Math.min(w - 1, Math.ceil((mxx - x0) / res));
      const r0 = Math.max(0, Math.floor((y0 - mxy) / res)), r1 = Math.min(h - 1, Math.ceil((y0 - mny) / res));
      let n = 0;
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        const i = r * w + c;
        if (roof[i]) continue;
        const x = cx(i), y = cy(i);
        let ins = 0;
        for (const rg of rings) if (pointInPoly(x, y, rg)) ins++;
        if (!(ins % 2)) continue;
        if (label[i] >= 0) continue; // plan flate (bygningsdel, annet tak): ikke tre
        const zp = f.plane.a * (x - ox) + f.plane.b * (y - oy) + f.plane.c;
        const Tl = Math.max(1.0, 0.5 * (zp - ground[i]));
        if (isFinite(hgt[i]) && hgt[i] >= Tl && z[i] >= zp - 0.3) n++;
      }
      return n;
    };
    let vecOkArea = 0, vecAllArea = 0;
    facets.forEach((f, k) => {
      const v = vec ? vec.facets[k] : null;
      const nOcc = v && v.ok && v.rings.length ? occCount(f, v.rings) : 0;
      const occA = nOcc * res * res;
      const good = v && v.ok && v.rings.length && Math.abs(v.area - v.cellArea - occA) <= Math.max(2.5, 0.25 * v.cellArea);
      vecAllArea += f.projArea;
      if (good) {
        f.rings = v.rings; f.polyArea = v.area; f.straight = true; vecOkArea += f.projArea;
        if (occA >= 0.75) {
          const cosT = 1 / Math.sqrt(1 + f.plane.a * f.plane.a + f.plane.b * f.plane.b);
          f.treeProj = occA; f.treeArea = occA / cosT; f.treeSig = (0.3 * occA) / cosT;
          f.projArea += occA; f.area += f.treeArea;
        }
        return;
      }
      const c = contours(w, h, x0, y0, res, (i) => own[i] === f.id, () => 0.5);
      f.rings = c.loops.map((l) => simplifyRing(l, Math.max(0.12, res * 0.6))).filter((l) => l.length >= 3);
      f.straight = false;
    });
    const vecGood = vec && vecAllArea > 0 && vecOkArea / vecAllArea >= 0.9;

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
    void lineSum;

    let hiddenPending = null;
    // --- 11b. kanter og linjer fra de rette flatepolygonene (samme geometri som vises i kartet)
    //  takkant: kant mot ikke-tak; sprang (vegg mellom to flater): kanten tilhører den øverste flaten;
    //  planskjæring i samme takdel: møne, grat eller kilrenne.
    if (vec) {
      const newEdges = [], newLines = [];
      const zAt = (pl, x, y) => pl.a * (x - ox) + pl.b * (y - oy) + pl.c;
      const edgeFor = (f, A, B, step) => {
        const Ls = Math.hypot(B[0] - A[0], B[1] - A[1]);
        if (Ls < 0.05) return;
        const ux = (B[0] - A[0]) / Ls, uy = (B[1] - A[1]) / Ls;
        const nx = uy, ny = -ux; // utover (flaten ligger til venstre)
        const sl = Math.hypot(f.plane.a, f.plane.b);
        let type;
        if (f.pitch <= 6 || sl < 1e-6) type = 'flat';
        else {
          const cosv = (-f.plane.a / sl) * nx + (-f.plane.b / sl) * ny;
          type = cosv > 0.6 ? 'takfot' : cosv < -0.6 ? 'topp' : 'gavl';
        }
        const e = { a: A, b: B, length: Ls, type, facet: f.no, step };
        newEdges.push(e);
        return e;
      };
      // To deler av samme bygg delt mellom boliger: skillelinje, ikke takkant
      const splitPair = (pa, pb) => (splitOf.has(pa) && splitOf.get(pa).from === pb) || (splitOf.has(pb) && splitOf.get(pb).from === pa);
      // Skjult takflate: der et høyere tak går ut over et lavere (sprang ≥ 0,5 m), fortsetter det lave taket inn under
      // utstikket til veggen. Bredden ses ikke i laserdata; vi antar vanlig utstikk: 0,5 m (takfot) og 0,4 m (gavl).
      const hiddenLen = new Map();
      for (const ch of vec.chains) {
        const P = ch.poly;
        if (!P || P.length < 2 || ch.kind === 'same') continue;
        const nSeg = ch.loop ? P.length : P.length - 1;
        const fL = ch.left >= 0 ? facets[ch.left] : null, fR = ch.right >= 0 ? facets[ch.right] : null;
        let group = [];
        const flushLine = () => {
          if (!group.length) return;
          const pts = [group[0][0]].concat(group.map((e) => e[1]));
          group = [];
          let Lh = 0, L3 = 0, bl = 0, bA = null, bB = null;
          for (let j = 0; j + 1 < pts.length; j++) {
            const A = pts[j], B = pts[j + 1];
            const dx = B[0] - A[0], dy = B[1] - A[1], lh = Math.hypot(dx, dy);
            Lh += lh; L3 += Math.hypot(lh, fL.plane.a * dx + fL.plane.b * dy);
            if (lh > bl) { bl = lh; bA = A; bB = B; }
          }
          if (Lh < 0.5) return;
          const ux = (bB[0] - bA[0]) / bl, uy = (bB[1] - bA[1]) / bl;
          const mx = (bA[0] + bB[0]) / 2 - uy * 1.0, my = (bA[1] + bB[1]) / 2 + ux * 1.0; // 1 m inn på venstre flate
          const convex = zAt(fR.plane, mx, my) > zAt(fL.plane, mx, my);
          const grade = Math.abs(fL.plane.a * ux + fL.plane.b * uy);
          const type = !convex ? 'kilrenne' : Math.atan(grade) * DEG < 5 ? 'møne' : 'grat';
          const ang = angleBetween(normalOf(fL.plane.a, fL.plane.b), normalOf(fR.plane.a, fR.plane.b));
          newLines.push({ type, length: L3, a: pts[0], b: pts[pts.length - 1], pts, facets: [fL.no, fR.no], angle: ang });
        };
        for (let j = 0; j < nSeg; j++) {
          const A = P[j], B = P[(j + 1) % P.length];
          const ln = ch.edgeLine ? ch.edgeLine[j] : null;
          if (ch.kind === 'internal' && ln && ln.plane) { group.push([A, B]); continue; }
          flushLine();
          if (ch.kind === 'outline') {
            if (fL) edgeFor(fL, A, B, false);
            else edgeFor(fR, B, A, false);
          } else if (splitPair(fL.part, fR.part)) {
            const Ls = Math.hypot(B[0] - A[0], B[1] - A[1]);
            if (Ls >= 0.05) { newEdges.push({ a: A, b: B, length: Ls, type: 'skille', facet: fL.no }); newEdges.push({ a: B, b: A, length: Ls, type: 'skille', facet: fR.no }); }
          } else {
            // sprang: kanten hører til flaten som ligger høyest her
            const mx = (A[0] + B[0]) / 2, my = (A[1] + B[1]) / 2;
            const zl = zAt(fL.plane, mx, my), zr = zAt(fR.plane, mx, my);
            const e = zl >= zr ? edgeFor(fL, A, B, true) : edgeFor(fR, B, A, true);
            if (e && ch.kind === 'step' && Math.abs(zl - zr) >= 0.5) {
              const lo = zl >= zr ? fR : fL, up = zl >= zr ? fL : fR;
              if (!hiddenLen.has(lo)) hiddenLen.set(lo, []);
              hiddenLen.get(lo).push({ len: e.length, ov: e.type === 'gavl' ? 0.4 : 0.5, up, edge: e });
            }
          }
        }
        flushLine();
      }
      edges.length = 0; edges.push(...newEdges);
      lines.length = 0; lines.push(...newLines);
      hiddenPending = hiddenLen;
      // lengder per flate fra de rette kantene
      for (const f of facets) {
        const fe = newEdges.filter((e) => e.facet === f.no);
        const sl = Math.hypot(f.plane.a, f.plane.b);
        const flat = f.pitch <= 6 || sl < 1e-6;
        f.eaveLength = flat ? 0 : fe.filter((e) => e.type === 'takfot').reduce((t, e) => t + e.length, 0);
        f.topLength = flat ? 0 : fe.filter((e) => e.type === 'topp').reduce((t, e) => t + e.length, 0);
        f.gableLength = flat ? 0 : fe.filter((e) => e.type === 'gavl').reduce((t, e) => t + e.length, 0) * Math.sqrt(1 + sl * sl);
      }
    }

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
    const isNeighbor = (pid) => splitOf.has(pid) || neighborParts.has(pid) || vegParts.has(pid);
    const attachedSet = new Set([mainPid]);
    const qq = [mainPid];
    while (qq.length) {
      const pid = qq.pop();
      for (const o of touchesPart.get(pid) || []) {
        if (attachedSet.has(o) || !rawById.has(o) || isNeighbor(o)) continue;
        attachedSet.add(o);
        if (!lowFlat(rawById.get(o))) qq.push(o);
      }
    }
    const parts = partsRaw.map((p2) => {
      let kind, label, on;
      const sp = splitOf.get(p2.pid);
      if (vegParts.has(p2.pid)) { kind = 'vegetation'; label = 'Trolig tre eller busk (ikke tak)'; on = false; }
      else if (sp || neighborParts.has(p2.pid)) {
        kind = 'neighbor';
        const who = sp && sp.units && sp.units.length ? ` (${sp.units.join(', ')})` : '';
        if (sp && sp.source === 'samme-eiendom') { label = 'Andre bolig på samme tak og eiendom' + who; on = true; }
        else if (sp && sp.source === 'adresse') { label = 'Andre bolig i bygget' + who; on = false; }
        else { label = 'Naboens del av bygget (tomannsbolig / rekkehus)'; on = false; }
        p2.splitFrom = sp ? sp.from : null;
      }
      else if (p2.isMain) { kind = 'main'; label = 'Hovedtak'; on = true; }
      else if (attachedSet.has(p2.pid)) {
        if (lowFlat(p2)) { kind = 'terrace'; label = p2.flat ? 'Flat del lavere enn takfoten (terrasse, veranda, carport eller flatt tilbygg)' : 'Lav del inntil huset (terrasse, carport eller tilbygg med lavt tak)'; on = false; }
        else { kind = 'annex'; label = p2.flat ? 'Tilbygg med flatt tak' : 'Tilbygg, ark eller lavere takdel'; on = true; }
      } else if (p2.area < 60) { kind = 'outbuilding'; label = property ? 'Garasje / uthus' : 'Garasje / uthus (kan høre til naboen)'; on = false; }
      else { kind = 'building'; label = property ? 'Annen bygning på tomta' : 'Annen bygning i nærheten'; on = false; }
      return Object.assign(p2, { kind, label, on });
    }).sort((p2, q2) => (q2.isMain - p2.isMain) || (q2.area - p2.area));
    parts.forEach((p2, k) => { p2.no = k + 1; });
    for (const f of facets) { const p2 = parts.find((x) => x.pid === f.part); f.partNo = p2 ? p2.no : 0; }
    // Skjult takflate under et høyere tak i samme bygg (to møner / sprang): bare mellom hovedtak og tilbygg
    if (hiddenPending) {
      const kindOf = (f) => { const p2 = parts.find((x) => x.pid === f.part); return p2 ? p2.kind : ''; };
      const roofKind = (k) => k === 'main' || k === 'annex';
      for (const [f, list] of hiddenPending) {
        if (!roofKind(kindOf(f))) continue;
        let len = 0, proj = 0;
        for (const it of list) if (roofKind(kindOf(it.up)) && it.up.part !== f.part) { len += it.len; proj += it.len * it.ov; it.edge.overLower = f.no; }
        if (proj < 0.5) continue;
        const cosT = Math.cos(f.pitch / DEG);
        f.hiddenLen = len;
        f.hiddenProj = proj;
        f.hiddenArea = proj / cosT;
        f.hiddenSig = (len * 0.15) / cosT; // ± 15 cm usikkerhet i antatt utstikk
        f.projArea += proj;
        f.area += f.hiddenArea;
        const p2 = parts.find((x) => x.pid === f.part);
        p2.area += f.hiddenArea; p2.projArea += proj;
        p2.hiddenArea = (p2.hiddenArea || 0) + f.hiddenArea;
      }
    }
    for (const p2 of parts) {
      const m = splitMeta.get(p2.pid);
      if (!m) continue;
      const o = parts.find((x) => x.pid === m.other);
      p2.split = { method: m.method, source: m.source, otherNo: o ? o.no : null };
    }

    objectCells = 0;
    for (let i = 0; i < N; i++) if (roof[i] === 2) objectCells++;
    const planarShare = roofCells ? (roofCells - objectCells) / roofCells : 1;
    if (planarShare < 0.85) warnings.push(`${Math.round((1 - planarShare) * 100)} % av takflaten passer ikke på et plan (pipe, takterrasse, vegetasjon over taket e.l.). Arealet er tatt med, men kontroller i 3D-visningen.`);
    if (touchesBorder) warnings.push('Taket når kanten av datautsnittet – bygget kan være større enn analysert.');
    {
      const mp = parts.find((p2) => p2.isMain);
      const sm = mp && mp.split;
      if (sm) {
        const how = sm.method === 'flater' ? 'der takflatene til de to boligene møtes'
          : sm.method === 'midt' ? 'midt i bygget (vinkelrett på mønet)'
          : sm.method === 'adresser' ? 'midt mellom adressepunktene, vinkelrett på mønet'
          : 'langs eiendomsgrensen, rettet inn etter bygget';
        if (sm.source === 'samme-eiendom') warnings.push(`Flere boliger på samme tak og eiendom. Hele taket er tatt med; taket er delt ${how} hvis tilbudet bare gjelder én bolig – fjern krysset for den andre boligen.`);
        else warnings.push(`Bygget deles med en annen bolig. Taket er delt ${how}. Kryss av for den andre delen for å ta med hele bygget.`);
      } else if (parts.some((p2) => p2.kind === 'neighbor')) warnings.push('Naboens del av bygget har eget takplan og er ikke tatt med. Kryss av for den for å ta med hele bygget.');
    }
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
    Object.defineProperty(base, '_vec', { value: vec, enumerable: false });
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
    const perimeter = edges.filter((e) => e.type !== 'skille').reduce((t, e) => t + e.length, 0);
    const hiddenArea = sum(facets, 'hiddenArea');
    const sigHidden = sum(facets, 'hiddenSig');
    const treeArea = sum(facets, 'treeArea');
    const sigTree = sum(facets, 'treeSig');
    let sigPitchTerm = 0;
    for (const f of facets) sigPitchTerm += Math.pow(f.area * Math.tan(f.pitch / DEG) * (f.sigPitch / DEG), 2);
    const sigEdge = perimeter * (base.edgeSigma || 0.05);
    const lineSum = (t) => lines.filter((l) => l.type === t).reduce((s2, l) => s2 + l.length, 0);
    const ref = parts.find((p2) => p2.isMain) || parts[0] || base.parts[0];
    return {
      selectedParts: parts.map((p2) => p2.no),
      totalArea, projArea, sigArea: Math.sqrt(sigEdge * sigEdge + sigPitchTerm + sigHidden * sigHidden + sigTree * sigTree), hiddenArea, treeArea,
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
