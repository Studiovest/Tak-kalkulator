/* Enkel 3D-visning av taket (canvas 2D, malers algoritme). Dra for å rotere, rull/knip for zoom. */
(function (root) {
  'use strict';

  function View3D(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.yaw = -0.6; this.pitch = 0.75; this.zoom = 1;
    this.tris = []; this.labels = [];
    this.dpr = Math.min(2, root.devicePixelRatio || 1);
    this._bind();
  }

  View3D.prototype.setData = function (result, colors) {
    const g = result.grid;
    const { w, h, res, x0, y0, z, own, roof } = g;
    const N = w * h;
    const facetIdx = new Map(result.facets.map((f, k) => [f.id, k]));
    const use = (i) => roof[i] && facetIdx.has(own[i]); // bare valgte deler
    let n = 0;
    for (let i = 0; i < N; i++) if (use(i)) n++;
    const s = n > 12000 ? Math.ceil(Math.sqrt(n / 12000)) : 1; // nedsampling for store tak
    // senter
    let sx = 0, sy = 0, cnt = 0;
    for (let i = 0; i < N; i++) if (use(i)) { sx += (i % w); sy += Math.floor(i / w); cnt++; }
    const cc = sx / cnt, cr = sy / cnt;
    const base = result.groundLevel;
    this.center = [x0 + (cc + 0.5) * res, y0 - (cr + 0.5) * res];
    const tris = [];
    const lightDir = norm([-0.4, 0.5, 0.75]);
    const W2 = Math.floor(w / s), H2 = Math.floor(h / s);
    const zAt = (r, c) => {
      // høyde i hjørne (r,c) av blokkgitter: snitt av tilstøtende takceller
      let sum = 0, k = 0;
      for (const [dr, dc] of [[-1, -1], [-1, 0], [0, -1], [0, 0]]) {
        const rr = (r + dr) * s, c2 = (c + dc) * s;
        if (rr < 0 || c2 < 0 || rr >= h || c2 >= w) continue;
        const i = rr * w + c2;
        if (use(i)) { const f = result.facets[facetIdx.get(own[i])]; sum += f ? planeAt(f, x0 + (c2 + 0.5) * res, y0 - (rr + 0.5) * res, x0, y0, z[i]) : z[i]; k++; }
      }
      return k ? sum / k : null;
    };
    for (let r = 0; r < H2; r++) {
      for (let c = 0; c < W2; c++) {
        const i = r * s * w + c * s;
        if (!use(i)) continue;
        const fk = facetIdx.get(own[i]);
        const f = result.facets[fk];
        const col = colors[fk] || '#888';
        const px = (c2) => (c2 * s - cc) * res, py = (r2) => -(r2 * s - cr) * res;
        const zs = [zAt(r, c), zAt(r, c + 1), zAt(r + 1, c + 1), zAt(r + 1, c)].map((v) => (v === null ? z[i] : v) - base);
        const P = [[px(c), py(r), zs[0]], [px(c + 1), py(r), zs[1]], [px(c + 1), py(r + 1), zs[2]], [px(c), py(r + 1), zs[3]]];
        let nrm;
        if (f && roof[i] === 1) nrm = norm([-f.plane.a, -f.plane.b, 1]);
        else nrm = norm(cross(sub(P[1], P[0]), sub(P[3], P[0])));
        const shade = 0.55 + 0.45 * Math.max(0, dot(nrm, lightDir));
        tris.push({ p: P, col: shadeCol(roof[i] === 1 ? col : '#9aa3ad', shade) });
      }
    }
    this.tris = tris;
    // bakkeplate
    let ext = 0;
    for (const t of tris) for (const p of t.p) ext = Math.max(ext, Math.abs(p[0]), Math.abs(p[1]));
    this.ext = ext + 2;
    this.maxZ = Math.max(1, result.maxHeight || 5);
    this.labels = result.facets.map((f) => ({ no: f.no, p: [f.cx - this.center[0], f.cy - this.center[1], planeAt(f, f.cx, f.cy, x0, y0, 0) - base + 0.3] }));
    this.draw();
  };

  function planeAt(f, x, y, x0, y0, fallback) {
    const v = f.plane.a * (x - x0) + f.plane.b * (y - y0) + f.plane.c;
    return isFinite(v) ? v : fallback;
  }
  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function norm(a) { const L = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / L, a[1] / L, a[2] / L]; }
  function shadeCol(hex, k) {
    const n = parseInt(hex.slice(1), 16);
    const r = Math.min(255, ((n >> 16) & 255) * k), g = Math.min(255, ((n >> 8) & 255) * k), b = Math.min(255, (n & 255) * k);
    return `rgb(${r | 0},${g | 0},${b | 0})`;
  }

  View3D.prototype.project = function (p) {
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    // rotasjon om z (yaw), deretter vipp om x (pitch)
    const x = p[0] * cy - p[1] * sy;
    const y = p[0] * sy + p[1] * cy;
    const zz = p[2];
    const y2 = y * cp - zz * sp;
    const z2 = y * sp + zz * cp;
    const W = this.canvas.width, H = this.canvas.height;
    const scale = (Math.min(W, H) / (2.3 * (this.ext || 10))) * this.zoom;
    return [W / 2 + x * scale, H / 2 - z2 * scale + this.maxZ * scale * 0.3, y2];
  };

  View3D.prototype.draw = function () {
    const cv = this.canvas, ctx = this.ctx;
    const rect = cv.getBoundingClientRect();
    if (rect.width && (cv.width !== Math.round(rect.width * this.dpr) || cv.height !== Math.round(rect.height * this.dpr))) {
      cv.width = Math.round(rect.width * this.dpr); cv.height = Math.round(rect.height * this.dpr);
    }
    ctx.clearRect(0, 0, cv.width, cv.height);
    if (!this.tris.length) return;
    // bakkeplate med rutenett
    const E = this.ext;
    ctx.strokeStyle = 'rgba(120,130,140,0.25)';
    ctx.lineWidth = 1;
    const step = E > 40 ? 10 : 5;
    for (let v = -Math.ceil(E / step) * step; v <= E; v += step) {
      line(ctx, this.project([v, -E, 0]), this.project([v, E, 0]));
      line(ctx, this.project([-E, v, 0]), this.project([E, v, 0]));
    }
    // nordpil
    const nA = this.project([0, E * 0.9, 0]), nB = this.project([0, E * 0.6, 0]);
    ctx.strokeStyle = '#c0392b'; ctx.lineWidth = 2 * this.dpr; line(ctx, nB, nA);
    ctx.fillStyle = '#c0392b'; ctx.font = `${12 * this.dpr}px system-ui, sans-serif`; ctx.fillText('N', nA[0] + 4, nA[1]);
    const items = this.tris.map((t) => {
      const q = t.p.map((p) => this.project(p));
      return { q, d: (q[0][2] + q[1][2] + q[2][2] + q[3][2]) / 4, col: t.col };
    });
    items.sort((a, b) => b.d - a.d);
    for (const it of items) {
      ctx.fillStyle = it.col; ctx.strokeStyle = it.col; ctx.lineWidth = 0.6;
      ctx.beginPath();
      ctx.moveTo(it.q[0][0], it.q[0][1]);
      for (let k = 1; k < 4; k++) ctx.lineTo(it.q[k][0], it.q[k][1]);
      ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    ctx.font = `bold ${13 * this.dpr}px system-ui, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const L of this.labels) {
      const q = this.project(L.p);
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.beginPath(); ctx.arc(q[0], q[1], 10 * this.dpr, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#1d2430'; ctx.fillText(String(L.no), q[0], q[1] + 0.5);
    }
  };
  function line(ctx, a, b) { ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); }

  View3D.prototype._bind = function () {
    const cv = this.canvas;
    let drag = null, pinch = null;
    const start = (x, y) => { drag = { x, y, yaw: this.yaw, pitch: this.pitch }; };
    const move = (x, y) => {
      if (!drag) return;
      this.yaw = drag.yaw + (x - drag.x) * 0.01;
      this.pitch = Math.max(0.05, Math.min(1.5, drag.pitch + (y - drag.y) * 0.01));
      this.draw();
    };
    cv.addEventListener('mousedown', (e) => { start(e.clientX, e.clientY); e.preventDefault(); });
    root.addEventListener('mousemove', (e) => move(e.clientX, e.clientY));
    root.addEventListener('mouseup', () => (drag = null));
    cv.addEventListener('wheel', (e) => { e.preventDefault(); this.zoom = Math.max(0.4, Math.min(5, this.zoom * (e.deltaY < 0 ? 1.12 : 0.89))); this.draw(); }, { passive: false });
    cv.addEventListener('touchstart', (e) => {
      if (e.touches.length === 1) start(e.touches[0].clientX, e.touches[0].clientY);
      else if (e.touches.length === 2) { drag = null; pinch = { d: dist2(e.touches), zoom: this.zoom }; }
    }, { passive: true });
    cv.addEventListener('touchmove', (e) => {
      if (e.touches.length === 1 && drag) { move(e.touches[0].clientX, e.touches[0].clientY); e.preventDefault(); }
      else if (e.touches.length === 2 && pinch) { this.zoom = Math.max(0.4, Math.min(5, pinch.zoom * dist2(e.touches) / pinch.d)); this.draw(); e.preventDefault(); }
    }, { passive: false });
    cv.addEventListener('touchend', () => { drag = null; pinch = null; });
    root.addEventListener('resize', () => this.draw());
  };
  function dist2(t) { return Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) || 1; }

  root.View3D = View3D;
})(this);
