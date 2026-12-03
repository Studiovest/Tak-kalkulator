/* Henting av åpne data:
 *  - Adresser: Kartverkets Adresse-API (ws.geonorge.no/adresser/v1)
 *  - Bygningsomriss: OpenStreetMap via Overpass API
 *  - Laserdata: Kartverket Høydedata, WCS (DOM 0,25 m «sømløs», reserve DOM 1 m; DTM 1 m)
 */
(function (root) {
  'use strict';
  const UTM = root.UTM || (typeof require === 'function' ? require('./utm.js') : null);
  const TIFF = root.TIFF || (typeof require === 'function' ? require('./tiff.js') : null);

  const ADDR = 'https://ws.geonorge.no/adresser/v1';
  const OVERPASS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
  ];
  const WCS_DOM_FINE = { url: 'https://wcs.geonorge.no/skwms1/wcs.hoyde-dom_somlos', coverage: 'las_dom_somlos', res: 0.25 };
  const WCS_DOM_1M = { url: 'https://wcs.geonorge.no/skwms1/wcs.hoyde-dom-nhm-25833', coverage: 'nhm_dom_topo_25833', res: 1 };
  const WCS_DTM_1M = { url: 'https://wcs.geonorge.no/skwms1/wcs.hoyde-dtm-nhm-25833', coverage: 'nhm_dtm_topo_25833', res: 1 };

  async function fetchT(url, opts = {}, ms = 30000) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    if (opts.signal) opts.signal.addEventListener('abort', () => ctl.abort());
    try {
      const r = await fetch(url, Object.assign({}, opts, { signal: ctl.signal }));
      return r;
    } finally {
      clearTimeout(t);
    }
  }

  function mapAddr(a) {
    const p = a.representasjonspunkt || {};
    const E = p.lon, N = p.lat; // med utkoordsys=25833: lon = øst, lat = nord
    const [lat, lon] = UTM.toLatLon(E, N);
    return {
      label: a.adressetekst,
      sub: [[a.postnummer, titleCase(a.poststed)].filter(Boolean).join(' '), a.kommunenavn ? titleCase(a.kommunenavn) + ' kommune' : ''].filter(Boolean).join(', '),
      E, N, lat, lon,
      kommune: a.kommunenavn, kommunenr: a.kommunenummer,
      gnr: a.gardsnummer, bnr: a.bruksnummer, fnr: a.festenummer || 0,
      full: `${a.adressetekst}, ${a.postnummer || ''} ${titleCase(a.poststed || '')}`.trim(),
    };
  }
  function titleCase(s) { return String(s || '').toLowerCase().replace(/(^|[\s-])\S/g, (m) => m.toUpperCase()); }

  async function searchAddress(q, signal) {
    q = q.trim();
    if (q.length < 3) return [];
    const plain = q.replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
    const ask = async (text, fuzzy) => {
      const params = new URLSearchParams({ sok: text, fuzzy: fuzzy ? 'true' : 'false', treffPerSide: '10', utkoordsys: '25833', asciiKompatibel: 'true' });
      const r = await fetchT(`${ADDR}/sok?${params}`, { signal }, 15000);
      if (!r.ok) throw new Error('Adressesøket svarte ikke (' + r.status + ')');
      return (await r.json()).adresser || [];
    };
    // Eksakt søk først, deretter delvis skrevet (*), og til sist uskarpt søk for skrivefeil
    let found = await ask(plain, false);
    if (!found.length) found = await ask(q.split(',')[0].trim() + '*', false);
    const streetNo = (plain.match(/^(.*?\d+\s?[a-zA-Z]?)(?=\s|$)/) || [])[1];
    if (!found.length && streetNo && streetNo !== plain) found = await ask(streetNo, false);
    if (!found.length) found = await ask(plain, true);
    const j = { adresser: found };
    const list = (j.adresser || []).filter((a) => a.representasjonspunkt).map(mapAddr);
    const lowerQ = q.toLowerCase();
    const street = ((lowerQ.split(',')[0] || '').match(/^(.*?\d+\s?[a-zæøå]?)(?=\s|$)/) || [, lowerQ.split(',')[0]])[1].trim();
    const placeTokens = lowerQ.replace(street, ' ').split(/[\s,]+/).filter((t) => t.length > 2);
    const score = (a) => {
      let s = 0;
      const l = a.label.toLowerCase();
      if (l === street) s -= 10;
      else if (l.startsWith(street)) s -= 2;
      if (placeTokens.length && placeTokens.every((t) => a.sub.toLowerCase().includes(t))) s -= 6;
      return s;
    };
    return list.map((a, i) => [a, score(a), i]).sort((p, r) => p[1] - r[1] || p[2] - r[2]).map((x) => x[0]);
  }

  async function reverseAddress(lat, lon) {
    try {
      const params = new URLSearchParams({ lat, lon, radius: '60', treffPerSide: '1', koordsys: '4258', utkoordsys: '25833' });
      const r = await fetchT(`${ADDR}/punktsok?${params}`, {}, 10000);
      if (!r.ok) return null;
      const j = await r.json();
      return j.adresser && j.adresser[0] ? mapAddr(j.adresser[0]) : null;
    } catch (e) {
      return null;
    }
  }

  // Andre adresser i nærheten (for bygg med flere boliger: tomannsbolig, rekkehus, seksjonert bolig)
  async function nearbyAddresses(lat, lon, radius = 40) {
    try {
      const params = new URLSearchParams({ lat, lon, radius: String(radius), treffPerSide: '40', koordsys: '4258', utkoordsys: '25833' });
      const r = await fetchT(`${ADDR}/punktsok?${params}`, {}, 10000);
      if (!r.ok) return [];
      const j = await r.json();
      return (j.adresser || []).map(mapAddr);
    } catch (e) {
      return [];
    }
  }

  // ---- Eiendomsgrenser (Kartverket Eiendom-API, matrikkelen) ----
  const EIENDOM = 'https://ws.geonorge.no/eiendom/v1';
  function polysFromGeoJSON(fc) {
    const out = [];
    for (const f of (fc && fc.features) || []) {
      const g = f.geometry;
      if (!g) continue;
      const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
      for (const rings of polys) out.push({ rings, props: f.properties || {} });
    }
    return out;
  }
  function ringArea(r) { let s = 0; for (let i = 0, k = r.length - 1; i < r.length; k = i++) s += (r[k][0] + r[i][0]) * (r[k][1] - r[i][1]); return Math.abs(s / 2); }
  function pip(x, y, ring) { let ins = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1]; if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ins = !ins; } return ins; }
  /** Eiendomsteig (UTM33) som inneholder punktet. Bruker matrikkelnummer fra adressen når det finnes. */
  async function fetchProperty(place) {
    try {
      let polys = [];
      const a = place.addr;
      if (a && a.kommunenr && a.gnr && a.bnr) {
        const params = new URLSearchParams({ kommunenummer: a.kommunenr, gardsnummer: a.gnr, bruksnummer: a.bnr, festenummer: a.fnr || 0, omrade: 'true', utkoordsys: '25833' });
        const r = await fetchT(`${EIENDOM}/geokoding?${params}`, {}, 8000);
        if (r.ok) polys = polysFromGeoJSON(await r.json());
      }
      let hit = polys.find((p) => pip(place.E, place.N, p.rings[0]));
      if (!hit) {
        const params = new URLSearchParams({ ost: place.E, nord: place.N, koordsys: '25833', utkoordsys: '25833', radius: '1', maksTreff: '10' });
        const r = await fetchT(`${EIENDOM}/punkt/omrader?${params}`, {}, 8000);
        if (r.ok) {
          const near = polysFromGeoJSON(await r.json());
          hit = near.find((p) => pip(place.E, place.N, p.rings[0])) || null;
        }
      }
      if (!hit && polys.length) hit = polys.sort((p, q) => ringArea(q.rings[0]) - ringArea(p.rings[0]))[0];
      if (!hit) return null;
      const pr = hit.props;
      const label = pr.matrikkelnummertekst || [pr.gardsnummer, pr.bruksnummer].filter(Boolean).join('/');
      const area = ringArea(hit.rings[0]) - hit.rings.slice(1).reduce((t, r) => t + ringArea(r), 0);
      return { rings: hit.rings, label, area, ringsLL: hit.rings.map((r) => r.map((p) => UTM.toLatLon(p[0], p[1]))) };
    } catch (e) {
      return null;
    }
  }

  // ---- OpenStreetMap-bygg ----
  function joinWays(ways) {
    // ways: arrays av [lat,lon]; sett sammen til lukkede ringer
    const rings = [];
    const pool = ways.map((w) => w.slice());
    const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;
    while (pool.length) {
      let ring = pool.shift();
      let guard = 0;
      while (!same(ring[0], ring[ring.length - 1]) && guard++ < 500) {
        const end = ring[ring.length - 1];
        const k = pool.findIndex((w) => same(w[0], end) || same(w[w.length - 1], end));
        if (k < 0) break;
        let w = pool.splice(k, 1)[0];
        if (!same(w[0], end)) w = w.reverse();
        ring = ring.concat(w.slice(1));
      }
      if (ring.length >= 4) rings.push(ring);
    }
    return rings;
  }

  async function osmBuildings(lat, lon, radius = 70) {
    const q = `[out:json][timeout:7];(way["building"](around:${radius},${lat},${lon});relation["building"]["type"="multipolygon"](around:${radius},${lat},${lon}););out geom;`;
    // Alle speil spørres samtidig; første gyldige svar vinner, resten avbrytes.
    const ctl = new AbortController();
    const attempt = async (ep) => {
      const r = await fetchT(ep, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ctl.signal }, 7000);
      if (!r.ok) throw new Error('Overpass ' + r.status);
      const j = await r.json();
      if (!j || !Array.isArray(j.elements)) throw new Error('Ugyldig svar');
      return j;
    };
    let j;
    try { j = await Promise.any(OVERPASS.map(attempt)); }
    catch (e) { throw new Error('Kartdata for bygninger svarte ikke'); }
    finally { ctl.abort(); }
    const out = [];
    for (const el of j.elements || []) {
      let ringsLL = [];
      if (el.type === 'way' && el.geometry) {
        ringsLL = [el.geometry.map((p) => [p.lat, p.lon])];
      } else if (el.type === 'relation' && el.members) {
        const outer = el.members.filter((m) => m.role === 'outer' && m.geometry).map((m) => m.geometry.map((p) => [p.lat, p.lon]));
        const inner = el.members.filter((m) => m.role === 'inner' && m.geometry).map((m) => m.geometry.map((p) => [p.lat, p.lon]));
        const o = joinWays(outer);
        if (!o.length) continue;
        ringsLL = [o[0]].concat(joinWays(inner));
      }
      if (!ringsLL.length || ringsLL[0].length < 4) continue;
      const rings = ringsLL.map((ring) => ring.map(([la, lo]) => UTM.toUTM(la, lo)));
      out.push({ id: el.type + '/' + el.id, tags: el.tags || {}, ringsLL, rings });
    }
    return out;
  }

  // ---- Laserdata (WCS) ----
  function alignBBox(b, res) {
    return [Math.floor(b[0] / res) * res, Math.floor(b[1] / res) * res, Math.ceil(b[2] / res) * res, Math.ceil(b[3] / res) * res];
  }
  async function wcsGrid(svc, bbox, res) {
    const r0 = res || svc.res;
    const bb = alignBBox(bbox, Math.max(r0, svc.res));
    const W = Math.round((bb[2] - bb[0]) / r0), H = Math.round((bb[3] - bb[1]) / r0);
    const params = new URLSearchParams({
      service: 'WCS', version: '1.0.0', request: 'GetCoverage', coverage: svc.coverage,
      format: 'GeoTIFF', crs: 'EPSG:25833', bbox: bb.join(','), width: String(W), height: String(H),
    });
    const r = await fetchT(`${svc.url}?${params}`, {}, 45000);
    if (!r.ok) throw new Error('Høydedata svarte ' + r.status);
    const ct = r.headers.get('content-type') || '';
    const buf = await r.arrayBuffer();
    if (!/tiff/i.test(ct) && new Uint8Array(buf)[0] !== 0x49 && new Uint8Array(buf)[0] !== 0x4d) {
      throw new Error('Høydedata returnerte ikke GeoTIFF');
    }
    const g = await TIFF.parseGeoTIFF(buf);
    let nan = 0;
    for (let i = 0; i < g.z.length; i++) if (!isFinite(g.z[i])) nan++;
    g.nanShare = nan / g.z.length;
    return g;
  }

  /** Henter DOM (beste oppløsning) og DTM for et område i UTM33 */
  async function fetchElevation(bbox, onStatus) {
    const big = Math.max(bbox[2] - bbox[0], bbox[3] - bbox[1]) > 260;
    const dtmP = wcsGrid(WCS_DTM_1M, bbox);
    let dom = null, source = '';
    try {
      dom = await wcsGrid(WCS_DOM_FINE, bbox, big ? 0.5 : 0.25);
      source = big ? 'Laser DOM 0,5 m (Kartverket)' : 'Laser DOM 0,25 m (Kartverket)';
      if (dom.nanShare > 0.4) throw new Error('mangler detaljert DOM her');
    } catch (e) {
      if (onStatus) onStatus('Detaljert laserdata utilgjengelig – bruker 1 m-modellen');
      dom = await wcsGrid(WCS_DOM_1M, bbox);
      source = 'Laser DOM 1 m (Kartverket, nasjonal høydemodell)';
    }
    const dtm = await dtmP;
    return { dom, dtm, source };
  }

  const Data = { searchAddress, reverseAddress, nearbyAddresses, osmBuildings, fetchElevation, fetchProperty };
  if (typeof module !== 'undefined' && module.exports) module.exports = Data;
  else root.Data = Data;
})(this);
