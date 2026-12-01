/* Minimal GeoTIFF-leser for høydedata fra Kartverkets WCS.
 * Støtter: little/big endian, strips og tiles, ukomprimert og Deflate,
 * predictor 1/2/3, Float32/Float64/Int16/UInt16/Int32/UInt32, ett bånd.
 * Returnerer { z: Float32Array (NaN = nodata), w, h, x0, y0, res, resY }
 *   x0/y0 = øvre venstre hjørne (pikselkant), res = pikselstørrelse i meter.
 */
(function (root) {
  'use strict';

  const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8 };

  function readTags(dv, le) {
    const magic = dv.getUint16(2, le);
    if (magic !== 42) throw new Error('Ikke en støttet TIFF (BigTIFF?)');
    const ifd = dv.getUint32(4, le);
    const count = dv.getUint16(ifd, le);
    const tags = {};
    for (let i = 0; i < count; i++) {
      const e = ifd + 2 + i * 12;
      const tag = dv.getUint16(e, le);
      const type = dv.getUint16(e + 2, le);
      const cnt = dv.getUint32(e + 4, le);
      const size = (TYPE_SIZE[type] || 1) * cnt;
      const off = size <= 4 ? e + 8 : dv.getUint32(e + 8, le);
      const vals = [];
      for (let k = 0; k < cnt; k++) {
        const o = off + k * (TYPE_SIZE[type] || 1);
        switch (type) {
          case 1: case 7: vals.push(dv.getUint8(o)); break;
          case 2: vals.push(dv.getUint8(o)); break;
          case 3: vals.push(dv.getUint16(o, le)); break;
          case 4: vals.push(dv.getUint32(o, le)); break;
          case 6: vals.push(dv.getInt8(o)); break;
          case 8: vals.push(dv.getInt16(o, le)); break;
          case 9: vals.push(dv.getInt32(o, le)); break;
          case 11: vals.push(dv.getFloat32(o, le)); break;
          case 12: vals.push(dv.getFloat64(o, le)); break;
          case 5: vals.push(dv.getUint32(o, le) / dv.getUint32(o + 4, le)); break;
          case 10: vals.push(dv.getInt32(o, le) / dv.getInt32(o + 4, le)); break;
          default: vals.push(0);
        }
      }
      tags[tag] = type === 2 ? String.fromCharCode.apply(null, vals).replace(/\0+$/, '') : vals;
    }
    return tags;
  }

  async function inflate(bytes) {
    if (typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('deflate');
      const stream = new Blob([bytes]).stream().pipeThrough(ds);
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    if (typeof require === 'function') {
      return new Uint8Array(require('zlib').inflateSync(Buffer.from(bytes)));
    }
    throw new Error('Deflate-dekomprimering støttes ikke i denne nettleseren');
  }

  async function parseGeoTIFF(buffer) {
    const dv = new DataView(buffer);
    const bo = dv.getUint16(0, false);
    const le = bo === 0x4949;
    if (!le && bo !== 0x4d4d) throw new Error('Ugyldig TIFF-fil');
    const t = readTags(dv, le);
    const w = t[256][0], h = t[257][0];
    const bps = (t[258] || [32])[0];
    const comp = (t[259] || [1])[0];
    const spp = (t[277] || [1])[0];
    const pred = (t[317] || [1])[0];
    const fmt = (t[339] || [1])[0];
    if (spp !== 1) throw new Error('Forventet ett bånd i høydedata');
    if (comp !== 1 && comp !== 8 && comp !== 32946) throw new Error('Ukjent TIFF-komprimering: ' + comp);

    const bytesPer = bps / 8;
    const tiled = !!t[322];
    const cw = tiled ? t[322][0] : w;
    const ch = tiled ? t[323][0] : (t[278] ? t[278][0] : h);
    const offs = tiled ? t[324] : t[273];
    const cnts = tiled ? t[325] : t[279];
    const across = Math.ceil(w / cw);
    const z = new Float32Array(w * h);

    const readVal = (cdv, o) => {
      if (fmt === 3) return bps === 64 ? cdv.getFloat64(o, le) : cdv.getFloat32(o, le);
      if (fmt === 2) return bps === 16 ? cdv.getInt16(o, le) : bps === 32 ? cdv.getInt32(o, le) : cdv.getInt8(o);
      return bps === 16 ? cdv.getUint16(o, le) : bps === 32 ? cdv.getUint32(o, le) : cdv.getUint8(o);
    };

    for (let k = 0; k < offs.length; k++) {
      let bytes = new Uint8Array(buffer, offs[k], cnts[k]);
      if (comp !== 1) bytes = await inflate(bytes);
      const rowsInChunk = tiled ? ch : Math.min(ch, h - k * ch);
      const colsInChunk = cw;
      if (pred === 3) bytes = undoFloatPredictor(bytes, colsInChunk, rowsInChunk, bytesPer, le);
      const cdv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const r0 = tiled ? Math.floor(k / across) * ch : k * ch;
      const c0 = tiled ? (k % across) * cw : 0;
      for (let r = 0; r < rowsInChunk; r++) {
        const R = r0 + r;
        if (R >= h) break;
        let acc = 0;
        for (let c = 0; c < colsInChunk; c++) {
          const C = c0 + c;
          const o = (r * colsInChunk + c) * bytesPer;
          if (o + bytesPer > cdv.byteLength) break;
          let v = readVal(cdv, o);
          if (pred === 2) { acc = c === 0 ? v : acc + v; v = acc; }
          if (C < w) z[R * w + C] = v;
        }
      }
    }

    // Nodata
    let nodata = null;
    if (t[42113]) { const nd = parseFloat(t[42113]); if (isFinite(nd)) nodata = nd; }
    for (let i = 0; i < z.length; i++) {
      const v = z[i];
      if (!isFinite(v) || v < -1000 || v > 10000 || (nodata !== null && Math.abs(v - nodata) < 1e-6)) z[i] = NaN;
    }

    // Georeferanse
    const scale = t[33550];
    const tie = t[33922];
    if (!scale || !tie) throw new Error('GeoTIFF mangler georeferanse');
    let x0 = tie[3] - tie[0] * scale[0];
    let y0 = tie[4] + tie[1] * scale[1];
    // GTRasterTypeGeoKey (1025): 2 = PixelIsPoint -> flytt en halv piksel
    const gk = t[34735];
    if (gk) {
      for (let i = 4; i + 3 < gk.length; i += 4) {
        if (gk[i] === 1025 && gk[i + 3] === 2) { x0 -= scale[0] / 2; y0 += scale[1] / 2; }
      }
    }
    return { z, w, h, x0, y0, res: scale[0], resY: scale[1] };
  }

  function undoFloatPredictor(bytes, cols, rows, bpp, le) {
    const out = new Uint8Array(bytes.length);
    const rowBytes = cols * bpp;
    for (let r = 0; r < rows; r++) {
      const row = bytes.slice(r * rowBytes, (r + 1) * rowBytes);
      for (let i = 1; i < row.length; i++) row[i] = (row[i] + row[i - 1]) & 0xff;
      for (let c = 0; c < cols; c++) {
        for (let b = 0; b < bpp; b++) {
          const src = row[b * cols + c];
          const dst = le ? bpp - 1 - b : b;
          out[r * rowBytes + c * bpp + dst] = src;
        }
      }
    }
    return out;
  }

  const TIFF = { parseGeoTIFF };
  if (typeof module !== 'undefined' && module.exports) module.exports = TIFF;
  else root.TIFF = TIFF;
})(this);
