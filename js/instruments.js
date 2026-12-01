/* Instrumenter: klinometer (takvinkel) og kompassrose (takflatenes retning og størrelse). Ren SVG. */
(function (root) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const rad = (d) => (d * Math.PI) / 180;
  function el(tag, attrs, parent) {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }

  /* Klinometer: kvartsirkel 0–60°, nålen ER taklinjen tegnet i riktig vinkel. */
  function clinometer(host, pitch, opts = {}) {
    host.innerHTML = '';
    const W = 220, H = 150, cx = 24, cy = 128, R = 104, MAX = 60;
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'clino', role: 'img', 'aria-label': isFinite(pitch) ? `Takvinkel ${Math.round(pitch)} grader` : 'Takvinkel' }, host);
    // soner
    const zones = [[0, 6, 'z-flat'], [6, 35, 'z-norm'], [35, 45, 'z-steep'], [45, MAX, 'z-vsteep']];
    for (const [a, b, cls] of zones) {
      const p1 = [cx + R * Math.cos(rad(a)), cy - R * Math.sin(rad(a))];
      const p2 = [cx + R * Math.cos(rad(b)), cy - R * Math.sin(rad(b))];
      el('path', { d: `M${p1[0]},${p1[1]} A${R},${R} 0 0 0 ${p2[0]},${p2[1]}`, class: 'zone ' + cls }, svg);
    }
    // skala
    for (let d = 0; d <= MAX; d += 5) {
      const major = d % 15 === 0;
      const r1 = R - (major ? 14 : 8), r2 = R - 3;
      el('line', { x1: cx + r1 * Math.cos(rad(d)), y1: cy - r1 * Math.sin(rad(d)), x2: cx + r2 * Math.cos(rad(d)), y2: cy - r2 * Math.sin(rad(d)), class: major ? 'tick major' : 'tick' }, svg);
      if (major) {
        const rl = R + 10;
        const t = el('text', { x: cx + rl * Math.cos(rad(d)), y: cy - rl * Math.sin(rad(d)) + 4, class: 'tlabel', 'text-anchor': 'middle' }, svg);
        t.textContent = d + '°';
      }
    }
    el('line', { x1: cx - 6, y1: cy, x2: W - 6, y2: cy, class: 'base' }, svg);
    // bratteste flate (markør)
    if (isFinite(opts.max) && opts.max - pitch > 2) {
      const m = Math.min(MAX, opts.max);
      el('line', { x1: cx + (R - 16) * Math.cos(rad(m)), y1: cy - (R - 16) * Math.sin(rad(m)), x2: cx + (R + 2) * Math.cos(rad(m)), y2: cy - (R + 2) * Math.sin(rad(m)), class: 'maxmark' }, svg);
    }
    // nål = taklinje
    const g = el('g', { class: 'needle', style: `transform-origin:${cx}px ${cy}px` }, svg);
    el('line', { x1: cx, y1: cy, x2: cx + R - 4, y2: cy, class: 'roofline' }, g);
    el('circle', { cx, cy, r: 5, class: 'pivot' }, svg);
    const p = isFinite(pitch) ? Math.max(0, Math.min(MAX, pitch)) : 0;
    g.style.transform = 'rotate(0deg)';
    requestAnimationFrame(() => requestAnimationFrame(() => { g.style.transform = `rotate(${-p}deg)`; }));
    return svg;
  }

  /* Kompassrose: én sektor per takflate, retning = fallretning (vannet renner mot), lengde ~ areal. */
  function compass(host, facets, colors) {
    host.innerHTML = '';
    const S = 200, c = S / 2, R = 84;
    const svg = el('svg', { viewBox: `0 0 ${S} ${S}`, class: 'rose', role: 'img', 'aria-label': 'Takflatenes himmelretning' }, host);
    el('circle', { cx: c, cy: c, r: R, class: 'ring' }, svg);
    el('circle', { cx: c, cy: c, r: R * 0.5, class: 'ring inner' }, svg);
    for (let d = 0; d < 360; d += 10) {
      const major = d % 90 === 0, mid = d % 30 === 0;
      const r1 = R - (major ? 10 : mid ? 7 : 4);
      el('line', { x1: c + r1 * Math.sin(rad(d)), y1: c - r1 * Math.cos(rad(d)), x2: c + R * Math.sin(rad(d)), y2: c - R * Math.cos(rad(d)), class: major ? 'tick major' : 'tick' }, svg);
    }
    const card = [['N', 0], ['Ø', 90], ['S', 180], ['V', 270]];
    for (const [t, d] of card) {
      const rl = R + 9;
      const tx = el('text', { x: c + rl * Math.sin(rad(d)), y: c - rl * Math.cos(rad(d)) + 4, class: 'cardinal' + (t === 'N' ? ' north' : ''), 'text-anchor': 'middle' }, svg);
      tx.textContent = t;
    }
    const maxA = Math.max(1, ...facets.map((f) => f.area));
    const g = el('g', { class: 'sectors', style: `transform-origin:${c}px ${c}px` }, svg);
    // største først, slik at små flater ligger øverst
    const order = facets.map((f, k) => [f, k]).sort((a, b) => b[0].area - a[0].area);
    for (const [f, k] of order) {
      const col = colors[k % colors.length];
      if (f.dir === 'flatt') {
        el('circle', { cx: c, cy: c, r: 6 + 14 * Math.sqrt(f.area / maxA), fill: col, class: 'flat' }, g);
        continue;
      }
      const len = 16 + (R - 20) * Math.sqrt(f.area / maxA);
      const half = 14;
      const a0 = rad(f.aspect - half), a1 = rad(f.aspect + half);
      const d = `M${c},${c} L${c + len * Math.sin(a0)},${c - len * Math.cos(a0)} A${len},${len} 0 0 1 ${c + len * Math.sin(a1)},${c - len * Math.cos(a1)} Z`;
      el('path', { d, fill: col, class: 'sector' }, g);
      if (f.area >= maxA * 0.08) {
        const lr = len + 9;
        const t = el('text', { x: c + lr * Math.sin(rad(f.aspect)), y: c - lr * Math.cos(rad(f.aspect)) + 4, class: 'slabel', 'text-anchor': 'middle' }, g);
        t.textContent = f.no;
      }
    }
    el('circle', { cx: c, cy: c, r: 3, class: 'pivot' }, svg);
    g.style.transform = 'scale(0.2)';
    requestAnimationFrame(() => requestAnimationFrame(() => { g.style.transform = 'scale(1)'; }));
    return svg;
  }

  root.Instruments = { clinometer, compass };
})(this);
