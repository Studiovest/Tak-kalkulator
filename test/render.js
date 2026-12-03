/* Tegner flatepolygoner, kanter og linjer for de syntetiske testene til SVG/PNG (visuell kontroll).
 * Kjør: node test/render.js [utmappe]  */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const RE = require('../js/roof-engine.js');
const T = require('./synthetic.test.js');
const outDir = process.argv[2] || '/tmp/takrender';
fs.mkdirSync(outDir, { recursive: true });
const COLORS = ['#ff6a13', '#27b4d8', '#f2c200', '#7bd389', '#c084fc', '#ff8fab', '#4dd0e1', '#ffb74d', '#a3e635', '#f472b6'];

function svgFor(r, title) {
  const all = [];
  for (const f of r.allFacets) for (const ring of f.rings) for (const p of ring) all.push(p);
  let minX = Math.min(...all.map((p) => p[0])) - 2, maxX = Math.max(...all.map((p) => p[0])) + 2;
  let minY = Math.min(...all.map((p) => p[1])) - 2, maxY = Math.max(...all.map((p) => p[1])) + 2;
  const S = 700 / Math.max(maxX - minX, maxY - minY);
  const W = Math.round((maxX - minX) * S), H = Math.round((maxY - minY) * S) + 30;
  const tx = (p) => `${((p[0] - minX) * S).toFixed(1)},${((maxY - p[1]) * S + 30).toFixed(1)}`;
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#22303c"/>`];
  // rastercellene svakt i bakgrunnen
  const g = r.grid;
  for (let i = 0; i < g.w * g.h; i++) {
    if (!g.roof[i]) continue;
    const c = i % g.w, rr = Math.floor(i / g.w);
    const x = g.x0 + c * g.res, y = g.y0 - rr * g.res;
    if (x < minX || x > maxX || y < minY || y > maxY) continue;
    parts.push(`<rect x="${((x - minX) * S).toFixed(1)}" y="${((maxY - y) * S + 30).toFixed(1)}" width="${(g.res * S).toFixed(2)}" height="${(g.res * S).toFixed(2)}" fill="#ffffff" opacity="0.06"/>`);
  }
  const sel = new Set(r.facets.map((f) => f.no));
  for (const f of r.allFacets) {
    const d = f.rings.map((ring) => 'M' + ring.map(tx).join('L') + 'Z').join(' ');
    const on = sel.has(f.no);
    parts.push(`<path d="${d}" fill="${on ? COLORS[(f.no - 1) % COLORS.length] : '#6b7a88'}" fill-opacity="${on ? 0.6 : 0.3}" fill-rule="evenodd" stroke="#fff" stroke-width="1" ${f.straight ? '' : 'stroke-dasharray="3 3"'}/>`);
  }
  if (r._prop) for (const ring of r._prop) parts.push(`<polyline points="${ring.map(tx).join(' ')}" fill="none" stroke="#ffd400" stroke-width="2" stroke-dasharray="8 6"/>`);
  const es = { takfot: ['#27b4d8', 5], gavl: ['#ffffff', 2.5], topp: ['#ffffff', 2.5], flat: ['#ffffff', 3], ukjent: ['#ff0000', 2], skille: ['#ff4fa3', 4] };
  for (const e of r.edges) parts.push(`<line x1="${tx(e.a).split(',')[0]}" y1="${tx(e.a).split(',')[1]}" x2="${tx(e.b).split(',')[0]}" y2="${tx(e.b).split(',')[1]}" stroke="${es[e.type][0]}" stroke-width="${es[e.type][1]}" stroke-linecap="round" ${e.type === 'gavl' ? 'stroke-dasharray="7 6"' : ''}/>`);
  const ls = { 'møne': ['#ff6a13', 5], grat: ['#f2c200', 4], kilrenne: ['#3b82f6', 5] };
  for (const l of r.lines) parts.push(`<polyline points="${(l.pts || [l.a, l.b]).map(tx).join(' ')}" fill="none" stroke="${ls[l.type][0]}" stroke-width="${ls[l.type][1]}" stroke-linecap="round"/>`);
  parts.push(`<text x="8" y="20" fill="#fff" font-family="sans-serif" font-size="14">${title}</text></svg>`);
  return parts.join('\n');
}

const jobs = [];
for (const tc of T.cases) jobs.push({ name: tc.name, sc: T.makeScene({ res: tc.res || 0.25, rot: tc.rot, roofFn: tc.roofFn, extras: tc.extras || [], eave: tc.eave || 3.0, density: tc.density || 4, noise: tc.noise || 0.03, seed: 7 }), prop: null });
for (const s0 of T.scenarios) {
  const sc = T.makeScene({ res: 0.25, rot: 17 * T.D, roofFn: s0.roofFn, extras: s0.extras || [], eave: s0.eave, density: 4, noise: 0.03, seed: 11, size: 48 });
  const prop = s0.propPoly ? [s0.propPoly.concat([s0.propPoly[0]]).map(([u, v]) => sc.toWorld(u, v))] : s0.propRect ? [T.rect(sc.toWorld, ...s0.propRect)] : null;
  const units = (s0.units || []).map(([u, v, same]) => { const [E, N] = sc.toWorld(u, v); return { E, N, label: 'Nabo', sameProperty: same }; });
  jobs.push({ name: s0.name, sc, prop, units, seed: s0.seedUV ? sc.toWorld(...s0.seedUV) : null });
}
jobs.forEach((j, k) => {
  const r = RE.analyzeRoof({ dom: j.sc.dom, dtm: j.sc.dtm, footprint: null, property: j.prop, units: j.units || [], seed: j.seed || [j.sc.E0, j.sc.N0] });
  if (!r.ok) { console.log('FEIL', j.name); return; }
  r._prop = j.prop;
  const rows = r.allFacets.map((f) => `${f.no}:${f.straight ? 'rett' : 'RASTER'} ${f.projArea.toFixed(1)}/${(f.polyArea || 0).toFixed(1)}`);
  console.log(j.name.padEnd(48), rows.join('  '));
  const file = path.join(outDir, `${String(k + 1).padStart(2, '0')}.svg`);
  fs.writeFileSync(file, svgFor(r, j.name));
  try { execFileSync('rsvg-convert', ['-o', file.replace('.svg', '.png'), file]); } catch (e) { /* ingen konvertering */ }
});
