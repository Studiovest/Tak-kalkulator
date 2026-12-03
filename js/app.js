/* Tak-kalkulator – brukergrensesnitt */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const fmt = (v, d = 0) => (isFinite(v) ? v.toLocaleString('nb-NO', { minimumFractionDigits: d, maximumFractionDigits: d }) : '–');
  const kr = (v) => (isFinite(v) ? Math.round(v).toLocaleString('nb-NO') + ' kr' : '–');
  const CFG = Object.assign({ firma: 'Tak-kalkulator', slagord: '', telefon: '', epost: '', orgnr: '', nettside: '', tilbudGyldigDager: 30 }, window.TAK_CONFIG || {});
  // Flatefarger: lesbare på flyfoto og i instrumentpanelet
  const COLORS = ['#27B4D8', '#FF8A3D', '#4C7DDB', '#E9B500', '#1FAF83', '#E5577B', '#9B7FE6', '#6FBF9A', '#F07CA8', '#3E9FD8', '#C9965B', '#8DA35C'];
  const DIR_ORDER = ['N', 'NØ', 'Ø', 'SØ', 'S', 'SV', 'V', 'NV', 'flatt'];
  // nordsiden i kalde blåtoner (skygge, mose), sørsiden i varme toner (sol)
  const DIR_COL = { N: '#163f66', 'NØ': '#2a6b9c', 'Ø': '#5aa6c8', 'SØ': '#f2b45a', S: '#f08a2c', SV: '#de6a2a', V: '#86b0c6', NV: '#355f85', flatt: '#9aa8b5' };

  // ---------------- firmaprofil ----------------
  $('brandName').textContent = CFG.firma;
  $('brandTag').textContent = CFG.slagord || '';
  document.title = CFG.firma + ' – mål taket fra adresse';

  // ---------------- innstillinger ----------------
  const DEFAULTS = { pWash: 45, pMoss: 25, pGutter: 60, pStart: 1500, pMin: 3500, steepDeg: 35, steepPct: 20, highM: 6, highPct: 15, coverage: 5, concPct: 10, capacity: 30, vat: 25, showVat: true, saved: false, svcWash: true, svcMoss: true, svcGutter: true };
  let S = loadSettings();
  function loadSettings() {
    try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem('takkalk.settings') || '{}')); } catch (e) { return Object.assign({}, DEFAULTS); }
  }
  function saveSettings() { try { localStorage.setItem('takkalk.settings', JSON.stringify(S)); } catch (e) { /* privat modus */ } }

  // ---------------- kart ----------------
  const map = L.map('map', { zoomControl: true, maxZoom: 22, zoomSnap: 0.5 }).setView([63.2, 11.0], 5);
  // Flyfoto: i spredtbygde strøk har Esri bare bilder til nivå 18; nivå 19 gir da en tom «ingen data»-flis.
  // Vi sjekker nivå 19 der kartet står, og strekker nivå 18 når det mangler.
  const imagery = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 22, maxNativeZoom: 18, attribution: 'Flyfoto © Esri, Maxar, Earthstar Geographics' });
  const probed = new Map();
  let probeT = null;
  function tileXY(lat, lon, z) { const n = 2 ** z; const x = Math.floor(((lon + 180) / 360) * n); const r = (lat * Math.PI) / 180; const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n); return [x, y]; }
  async function probeImagery() {
    if (map.getZoom() < 17) return;
    const c = map.getCenter();
    const key = tileXY(c.lat, c.lng, 14).join('/');
    let nz = probed.get(key);
    if (nz == null) {
      try {
        const [x, y] = tileXY(c.lat, c.lng, 19);
        const r = await fetch(`https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/19/${y}/${x}`);
        nz = (await r.arrayBuffer()).byteLength > 4000 ? 19 : 18;
      } catch (e) { nz = 18; }
      probed.set(key, nz);
    }
    if (imagery.options.maxNativeZoom !== nz) { imagery.options.maxNativeZoom = nz; if (map.hasLayer(imagery)) imagery.redraw(); }
  }
  const topo = L.tileLayer('https://cache.kartverket.no/v1/wmts/1.0.0/topo/default/webmercator/{z}/{y}/{x}.png', { maxZoom: 22, maxNativeZoom: 18, attribution: '© Kartverket' });
  const gray = L.tileLayer('https://cache.kartverket.no/v1/wmts/1.0.0/topograatone/default/webmercator/{z}/{y}/{x}.png', { maxZoom: 22, maxNativeZoom: 18, attribution: '© Kartverket' });
  const relief = L.tileLayer.wms('https://wms.geonorge.no/skwms1/wms.hoyde-dom-nhm-25833', { layers: 'NHM_DOM_25833:skyggerelieff', format: 'image/png', transparent: true, version: '1.3.0', opacity: 0.55, maxZoom: 22, attribution: 'Høydedata © Kartverket' });
  imagery.addTo(map);
  L.control.layers({ 'Flyfoto': imagery, 'Kart': topo, 'Kart, grå': gray }, { 'Laser-relieff': relief }, { position: 'topright' }).addTo(map);
  L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
  map.on('moveend', () => { clearTimeout(probeT); probeT = setTimeout(probeImagery, 400); });
  const nearbyLayer = L.layerGroup().addTo(map);
  const resultLayer = L.layerGroup().addTo(map);
  const drawLayer = L.layerGroup().addTo(map);

  // ---------------- tilstand ----------------
  let current = null;
  let busy = false;
  let facetPolys = new Map();
  let view3d = null;
  setIdle();

  // ---------------- adressesøk ----------------
  const q = $('q'), sug = $('suggest');
  let sugItems = [], sugSel = -1, sugTimer = null, sugCtl = null;
  q.addEventListener('input', () => {
    clearTimeout(sugTimer);
    const v = q.value.trim();
    if (v.length < 3) { hideSuggest(); return; }
    sugTimer = setTimeout(async () => {
      if (sugCtl) sugCtl.abort();
      sugCtl = new AbortController();
      try { sugItems = await Data.searchAddress(v, sugCtl.signal); sugSel = -1; renderSuggest(); }
      catch (e) { if (e.name !== 'AbortError') hideSuggest(); }
    }, 220);
  });
  q.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && sugItems.length) { sugSel = Math.min(sugItems.length - 1, sugSel + 1); renderSuggest(); e.preventDefault(); }
    else if (e.key === 'ArrowUp' && sugItems.length) { sugSel = Math.max(0, sugSel - 1); renderSuggest(); e.preventDefault(); }
    else if (e.key === 'Enter') { e.preventDefault(); submitSearch(); }
    else if (e.key === 'Escape') hideSuggest();
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('.search')) hideSuggest(); });
  $('go').addEventListener('click', submitSearch);
  function renderSuggest() {
    if (!sugItems.length) { sug.innerHTML = '<li class="s2">Ingen treff. Legg til postnummer eller sted.</li>'; sug.hidden = false; return; }
    sug.innerHTML = sugItems.map((a, k) => `<li role="option" data-k="${k}" aria-selected="${k === sugSel}"><div class="s1">${esc(a.label)}</div><div class="s2">${esc(a.sub)}</div></li>`).join('');
    sug.hidden = false;
    sug.querySelectorAll('li[data-k]').forEach((li) => li.addEventListener('click', () => pickAddress(sugItems[+li.dataset.k])));
  }
  function hideSuggest() { sug.hidden = true; sugSel = -1; }
  async function submitSearch() {
    const v = q.value.trim();
    if (!v) { q.focus(); return; }
    if (sugSel >= 0 && sugItems[sugSel]) return pickAddress(sugItems[sugSel]);
    try {
      const list = await Data.searchAddress(v);
      if (!list.length) return showError(`Fant ingen adresse som passer «${esc(v)}». Legg til postnummer eller sted, eller klikk på taket i kartet.`);
      pickAddress(list[0]);
    } catch (e) {
      showError('Adressesøket hos Kartverket svarte ikke. Sjekk nettforbindelsen og prøv igjen.');
    }
  }
  function pickAddress(a) {
    hideSuggest();
    q.value = a.full;
    q.blur();
    analyze({ E: a.E, N: a.N, lat: a.lat, lon: a.lon, label: a.label, sub: a.sub, kind: 'address', addr: a });
  }

  // ---------------- klikk i kart / tegning ----------------
  let drawing = false, drawPts = [];
  map.on('click', (e) => {
    if (busy) return;
    if (drawing) { drawPts.push(e.latlng); redrawSketch(); return; }
    const [E, N] = UTM.toUTM(e.latlng.lat, e.latlng.lng);
    analyze({ E, N, lat: e.latlng.lat, lon: e.latlng.lng, kind: 'click' });
  });
  function redrawSketch() {
    drawLayer.clearLayers();
    if (drawPts.length) L.polygon(drawPts, { color: '#ff6a13', weight: 3, dashArray: '6 5', fillColor: '#ff6a13', fillOpacity: 0.12 }).addTo(drawLayer);
    drawPts.forEach((p) => L.circleMarker(p, { radius: 5, color: '#fff', weight: 2, fillColor: '#ff6a13', fillOpacity: 1 }).addTo(drawLayer));
    $('drawDone').disabled = drawPts.length < 3;
    $('drawUndo').disabled = !drawPts.length;
  }
  $('drawBtn').addEventListener('click', () => {
    drawing = true; drawPts = []; redrawSketch();
    document.body.classList.add('drawing');
    $('drawBtn').hidden = true; $('drawDone').hidden = false; $('drawUndo').hidden = false; $('drawCancel').hidden = false;
    setHint('Klikk langs takkanten, punkt for punkt. Trykk «Mål tegnet tak» når du er rundt.');
    if (map.getZoom() < 18 && current && current.place) map.setView([current.place.lat, current.place.lon], 19);
  });
  $('drawUndo').addEventListener('click', () => { drawPts.pop(); redrawSketch(); });
  $('drawCancel').addEventListener('click', stopDrawing);
  $('drawDone').addEventListener('click', () => {
    if (drawPts.length < 3) return;
    const ringLL = drawPts.map((p) => [p.lat, p.lng]);
    ringLL.push(ringLL[0]);
    const ring = ringLL.map(([la, lo]) => UTM.toUTM(la, lo));
    let cx = 0, cy = 0;
    ring.slice(0, -1).forEach((p) => { cx += p[0]; cy += p[1]; });
    cx /= ring.length - 1; cy /= ring.length - 1;
    const [lat, lon] = UTM.toLatLon(cx, cy);
    const prev = current && current.place;
    stopDrawing();
    analyze({ E: cx, N: cy, lat, lon, kind: 'drawn', label: prev ? prev.label : null, sub: prev ? prev.sub : null }, { drawn: { id: 'tegnet', tags: {}, ringsLL: [ringLL], rings: [ring] } });
  });
  function stopDrawing() {
    drawing = false; drawPts = []; drawLayer.clearLayers();
    document.body.classList.remove('drawing');
    $('drawBtn').hidden = false; $('drawDone').hidden = true; $('drawUndo').hidden = true; $('drawCancel').hidden = true;
    setHint(current && current.res ? 'Feil bygg? Klikk på riktig tak. Mangler noe? Bruk Tegn omriss.' : 'Søk etter adressen, eller klikk rett på et tak i kartet');
  }
  function setHint(t) { $('hint').textContent = t; $('hint').hidden = !t; }

  // ---------------- analyse ----------------
  const STEPS = ['Finner stedet', 'Henter bygg og laserdata', 'Måler takflater'];
  function setStep(k, extra) {
    $('steps').innerHTML = STEPS.map((s, i) => `<li class="${i < k ? 'done' : i === k ? 'active' : ''}">${s}${i === k && extra ? ': ' + esc(extra) : ''}</li>`).join('');
  }

  async function analyze(place, opts = {}) {
    if (busy) return;
    busy = true;
    $('error').hidden = true;
    $('progress').hidden = false;
    setStep(0);
    try {
      if (place.kind !== 'address') {
        const a = await Data.reverseAddress(place.lat, place.lon);
        if (a) { if (!place.label) { place.label = a.label; place.sub = a.sub; } place.addr = place.addr || a; }
      }
      map.setView([place.lat, place.lon], Math.max(map.getZoom(), 19));
      setStep(1);
      // Laserdata, eiendomsgrense og bygningsomriss hentes samtidig
      const pre = [place.E - 40, place.N - 40, place.E + 40, place.N + 40];
      const preP = Data.fetchElevation(pre).catch((e) => e);
      const [property, bres, near] = await Promise.all([Data.fetchProperty(place), Data.osmBuildings(place.lat, place.lon, 80).catch(() => null), Data.nearbyAddresses(place.lat, place.lon, 40)]);
      // andre adresser (andre boliger i samme bygg kjennes igjen i analysen)
      const me = place.addr || {};
      const units = near.filter((a) => a.label !== place.label && Math.hypot(a.E - place.E, a.N - place.N) > 1).map((a) => ({
        E: a.E, N: a.N, label: a.label,
        sameProperty: !!(me.gnr && a.gnr === me.gnr && a.bnr === me.bnr && (a.fnr || 0) === (me.fnr || 0) && a.kommunenr === me.kommunenr),
      }));
      const buildings = bres || [];
      if (!bres) setStep(1, 'bygningskart svarer ikke, måler fra laserdata og eiendomsgrense');
      drawNearby(buildings);
      const inProp = (b) => { if (!property) return true; const c = ringCentroid(b.rings[0]); return RoofEngine.inRings(c[0], c[1], property.rings); };

      let building = opts.drawn || null;
      let footprintSource = building ? 'Tegnet omriss' : '';
      if (!building) {
        building = buildings.find((b) => RoofEngine.inRings(place.E, place.N, b.rings) && inProp(b)) || null;
        if (!building && place.kind === 'address') {
          let best = null, bd = 25;
          for (const b of buildings) { if (!inProp(b)) continue; const d = distToRing(place.E, place.N, b.rings[0]); if (d < bd) { bd = d; best = b; } }
          building = best;
        }
        if (building) footprintSource = 'OpenStreetMap, ' + building.id;
      }
      if (!building) footprintSource = 'Laserdata rundt valgt punkt';

      let bbox;
      if (building) { const b = ringsBBox(building.rings); bbox = [b[0] - 8, b[1] - 8, b[2] + 8, b[3] + 8]; }
      else bbox = [place.E - 30, place.N - 30, place.E + 30, place.N + 30];
      if (property) {
        const pb = ringsBBox(property.rings);
        bbox = [Math.min(bbox[0], pb[0] - 3), Math.min(bbox[1], pb[1] - 3), Math.max(bbox[2], pb[2] + 3), Math.max(bbox[3], pb[3] + 3)];
        bbox = [Math.max(bbox[0], place.E - 70), Math.max(bbox[1], place.N - 70), Math.min(bbox[2], place.E + 70), Math.min(bbox[3], place.N + 70)];
      }
      let elev = await preP;
      const inside = bbox[0] >= pre[0] && bbox[1] >= pre[1] && bbox[2] <= pre[2] && bbox[3] <= pre[3];
      if (elev instanceof Error || !inside) elev = await Data.fetchElevation(bbox, (m) => setStep(1, m));
      setStep(2);
      await tick();
      const others = buildings.filter((b) => b !== building && bboxOverlap(ringsBBox(b.rings), bbox)).map((b) => b.rings);
      const conv = UTM.convergence(place.lat, place.lon);
      const run = (el, fp, prop) => RoofEngine.analyzeRoof({ dom: el.dom, dtm: el.dtm, footprint: fp ? fp.rings : null, property: prop ? prop.rings : null, others, units, seed: [place.E, place.N], convergence: conv });
      let usedProperty = property;
      let res = run(elev, building, usedProperty);
      if (!res.ok && building && !opts.drawn) {
        const alt = run(elev, null, usedProperty);
        if (alt.ok) { res = alt; footprintSource = 'Laserdata rundt punktet (kartomrisset passet ikke)'; building = null; }
      }
      if (!res.ok && usedProperty) {
        const alt = run(elev, building, null);
        if (alt.ok) { res = alt; usedProperty = null; }
      }
      if (res.ok && res.touchesBorder) {
        setStep(1, 'bygget er stort, utvider området');
        const b2 = [bbox[0] - 30, bbox[1] - 30, bbox[2] + 30, bbox[3] + 30];
        elev = await Data.fetchElevation(b2, (m) => setStep(1, m));
        setStep(2); await tick();
        const r2 = run(elev, building, usedProperty);
        if (r2.ok) res = r2;
      }
      if (!res.ok) throw new Error(res.error);
      current = { place, building, buildings, property: usedProperty, base: res, res, sel: res.selectedParts.slice(), source: elev.source, footprintSource, date: new Date() };
      render(true);
      pushHistory();
      try { history.replaceState(null, '', '#' + place.lat.toFixed(6) + ',' + place.lon.toFixed(6)); } catch (e) { /* */ }
    } catch (e) {
      console.error(e);
      showError(`<b>${esc(e.message || 'Målingen feilet.')}</b><br>Klikk midt på taket i kartet, eller bruk Tegn omriss og følg takkanten.`);
    } finally {
      busy = false;
      $('progress').hidden = true;
    }
  }
  const tick = () => new Promise((r) => setTimeout(r, 30));

  function showError(html) {
    $('error').innerHTML = html;
    $('error').hidden = false;
  }

  function drawNearby(buildings) {
    nearbyLayer.clearLayers();
    for (const b of buildings) {
      const poly = L.polygon(b.ringsLL, { color: '#ffffff', weight: 1.5, opacity: 0.75, fillOpacity: 0.04, dashArray: '4 5' });
      poly.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        if (drawing) { drawPts.push(e.latlng); redrawSketch(); return; }
        if (busy) return;
        const [E, N] = UTM.toUTM(e.latlng.lat, e.latlng.lng);
        analyze({ E, N, lat: e.latlng.lat, lon: e.latlng.lng, kind: 'click' });
      });
      poly._utm = b.rings;
      poly.addTo(nearbyLayer);
    }
  }
  // Kartomriss for bygg som allerede er målt (fargelagt/grått) skjules, så de ikke tegner streker oppå flatene.
  function hideMeasuredFootprints(base) {
    nearbyLayer.eachLayer((poly) => {
      if (!poly._utm) return;
      const c = ringCentroid(poly._utm[0]);
      const covered = base.allFacets.some((f) => f.rings.reduce((t, r) => t + (RoofEngine.pointInPoly(c[0], c[1], r) ? 1 : 0), 0) % 2 === 1);
      poly.setStyle(covered ? { opacity: 0, fillOpacity: 0 } : { opacity: 0.75, fillOpacity: 0.04 });
    });
  }

  // ---------------- instrumentpanel ----------------
  function setIdle() {
    $('console').classList.add('idle');
    Instruments.clinometer($('clino'), NaN);
    Instruments.compass($('rose'), [], COLORS);
  }

  const colOf = (f) => COLORS[(f.no - 1) % COLORS.length];
  function applySelection() {
    const sum = RoofEngine.summarize(current.base, current.sel);
    current.res = Object.assign({}, current.base, sum);
    render(false);
    pushHistory();
  }
  function togglePart(no, on) {
    const set = new Set(current.sel);
    if (on) set.add(no); else set.delete(no);
    if (!set.size) { toast('Minst én del må være med'); renderParts(); return; }
    current.sel = Array.from(set).sort((a, b) => a - b);
    applySelection();
  }

  function render(fit) {
    const { place, res, base } = current;
    const ll = (p) => UTM.toLatLon(p[0], p[1]);
    const selNos = new Set(res.facets.map((f) => f.no));

    // kart
    resultLayer.clearLayers();
    facetPolys = new Map();
    if (current.property) {
      L.polygon(current.property.ringsLL, { color: '#ffd400', weight: 2.5, dashArray: '9 6', fill: false, interactive: false }).addTo(resultLayer);
    }
    for (const f of base.allFacets) {
      const rings = f.rings.map((r) => r.map(ll));
      if (!rings.length) continue;
      const on = selNos.has(f.no);
      const part = base.parts.find((p2) => p2.no === f.partNo);
      // rette flater som deler kanter med naboflatene: helt fylt, tynn hvit kant, ingen ekstra forenkling i Leaflet
      const poly = L.polygon(rings, on
        ? { color: '#ffffff', weight: 1.25, opacity: 0.9, fillColor: colOf(f), fillOpacity: 0.62, smoothFactor: 0, lineJoin: 'miter' }
        : { color: '#ffffff', weight: 1.25, opacity: 0.85, dashArray: '4 4', fillColor: '#6b7a88', fillOpacity: 0.4, smoothFactor: 0, lineJoin: 'miter' }).addTo(resultLayer);
      poly.bindTooltip(on
        ? `Flate ${f.no}: ${fmt(f.area, 1)} m², ${fmt(f.pitch, 1)}°, faller mot ${RoofEngine.DIR_NAMES[f.dir] || 'flatt'}`
        : `${part ? part.label : 'Del'}: ${fmt(part ? part.area : f.area, 0)} m² – ikke med. Klikk for å ta med.`, { sticky: true });
      poly.on('click', (e) => { L.DomEvent.stopPropagation(e); if (on) selectFacet(f.no); else if (part) togglePart(part.no, true); });
      if (on) facetPolys.set(f.no, poly);
      if (on && f.area >= 2) L.marker(ll([f.cx, f.cy]), { icon: L.divIcon({ className: 'facetLabel', html: String(f.no) }), interactive: false }).addTo(resultLayer);
    }
    const edgeStyle = { takfot: { color: '#27b4d8', weight: 5 }, gavl: { color: '#ffffff', weight: 2.5, dashArray: '7 6' }, topp: { color: '#ffffff', weight: 2.5 }, flat: { color: '#ffffff', weight: 3 }, ukjent: { color: '#ffffff', weight: 2 }, skille: { color: '#ff4fa3', weight: 4, dashArray: '1 8' } };
    for (const e of res.edges) L.polyline([ll(e.a), ll(e.b)], Object.assign({ opacity: 0.95, interactive: false, lineCap: 'round', smoothFactor: 0 }, edgeStyle[e.type] || edgeStyle.ukjent)).addTo(resultLayer);
    const lineStyle = { 'møne': { color: '#ff6a13', weight: 5 }, grat: { color: '#f2c200', weight: 4 }, kilrenne: { color: '#3b82f6', weight: 5 } };
    for (const l of res.lines) L.polyline((l.pts || [l.a, l.b]).map(ll), Object.assign({ opacity: 0.95, lineCap: 'round', lineJoin: 'round', smoothFactor: 0 }, lineStyle[l.type])).bindTooltip(`${cap(l.type)}: ${fmt(l.length, 1)} m`, { sticky: true }).addTo(resultLayer);
    hideMeasuredFootprints(base);
    $('legend').hidden = false;
    $('legendProp').hidden = !current.property;
    $('legendSplit').hidden = !base.allEdges.some((e) => e.type === 'skille');
    if (fit) {
      const allLL = [];
      base.outline.forEach((r) => r.forEach((p) => allLL.push(ll(p))));
      if (current.property) current.property.ringsLL[0].forEach((p) => allLL.push(p));
      if (allLL.length) map.fitBounds(L.latLngBounds(allLL).pad(0.15), { maxZoom: 21 });
    }
    renderParts();

    // konsoll
    $('console').classList.remove('idle');
    $('cWhere').textContent = place.label || 'Valgt bygg';
    $('cWhereSub').textContent = place.sub || `${fmt(place.lat, 5)}° N, ${fmt(place.lon, 5)}° Ø`;
    $('cType').textContent = res.roofType.replace(/ \+ \d+ småflater?$/, '');
    $('cType').title = res.roofType;
    $('cType').hidden = false;
    $('cArea').textContent = fmt(res.totalArea, 0);
    $('cAreaSub').textContent = `± ${fmt(2 * res.sigArea, 0)} m² (95 %), ${res.facets.length} flate${res.facets.length === 1 ? '' : 'r'}`;
    $('cPitch').textContent = fmt(res.mainPitch, 0);
    $('cPitchSub').textContent = res.maxPitch - res.mainPitch > 2 ? `Takvinkel, bratteste ${fmt(res.maxPitch, 0)}°` : 'Takvinkel';
    Instruments.clinometer($('clino'), res.mainPitch, { max: res.maxPitch });
    Instruments.compass($('rose'), res.facets, res.facets.map(colOf));
    $('sFoot').textContent = `${fmt(res.projArea, 0)} m²`;
    $('sGutter').textContent = `${fmt(res.eaveLength, 1)} m`;
    $('sFall').textContent = `${fmt(res.eaveHeight, 1)} m`;
    $('sRidge').textContent = `${fmt(res.ridgeHeight, 1)} m`;

    // flatetabell
    $('rFacets').innerHTML = res.facets.map((f) => `<tr data-no="${f.no}" tabindex="0"><td><span class="swatch" style="background:${colOf(f)}">${f.no}</span></td><td class="dirname">${f.dir === 'flatt' ? '<b>Flatt</b>' : `<b>${f.dir}</b><span class="muted">${RoofEngine.DIR_NAMES[f.dir]}</span>`}</td><td class="num">${fmt(f.pitch, 1)}°</td><td class="num">${fmt(f.area, 1)} m²</td><td class="num">${f.eaveLength > 0.3 ? fmt(f.eaveLength, 1) + ' m' : '–'}</td></tr>`).join('');
    $('rFacetsFoot').innerHTML = `<tr><td colspan="3">Totalt</td><td class="num">${fmt(res.totalArea, 1)} m²</td><td class="num">${fmt(res.eaveLength, 1)} m</td></tr>`;
    $('rFacets').querySelectorAll('tr').forEach((tr) => {
      tr.addEventListener('click', () => selectFacet(+tr.dataset.no));
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectFacet(+tr.dataset.no); } });
    });
    const dirs = DIR_ORDER.filter((d) => res.byDir[d] > 0.5);
    $('rDirs').innerHTML = dirs.map((d) => `<div style="flex:${res.byDir[d]};background:${DIR_COL[d]}" title="${dirLabel(d)}: ${fmt(res.byDir[d], 0)} m²"></div>`).join('');
    $('rDirsLegend').innerHTML = dirs.map((d) => `<span><i style="background:${DIR_COL[d]}"></i>${dirLabel(d)} <b>${fmt((100 * res.byDir[d]) / res.totalArea, 0)} %</b></span>`).join('');

    // lengder og høyder
    const north = (res.byDir['N'] || 0) + (res.byDir['NØ'] || 0) + (res.byDir['NV'] || 0);
    const rows = [
      ['Takrenner (takfot)', `${fmt(res.eaveLength, 1)} m`],
      ['Gavl og vindski', res.gableLength > 0.5 ? `${fmt(res.gableLength, 1)} m` : null],
      ['Møne', res.ridgeLength > 0.5 ? `${fmt(res.ridgeLength, 1)} m` : null],
      ['Grater', res.hipLength > 0.5 ? `${fmt(res.hipLength, 1)} m` : null],
      ['Kilrenner', res.valleyLength > 0.5 ? `${fmt(res.valleyLength, 1)} m` : null],
      ['Toppkant mot vegg', res.topLength > 0.5 ? `${fmt(res.topLength, 1)} m` : null],
      ['Kant på flatt tak', res.flatEdgeLength > 0.5 ? `${fmt(res.flatEdgeLength, 1)} m` : null],
      ['Omkrets tak', `${fmt(res.perimeter, 1)} m`],
      ['Fallhøyde ved takfot', `${fmt(res.eaveHeight, 1)} m`],
      ['Mønehøyde over bakken', `${fmt(res.ridgeHeight, 1)} m`],
      ['Høyeste punkt, med pipe', `${fmt(res.maxHeight, 1)} m`],
      ['Bakkenivå', `${fmt(res.groundLevel, 1)} <small>moh.</small>`],
      ['Grunnflate (tak sett ovenfra)', `${fmt(res.projArea, 1)} m²`],
      ['Nordvendte flater', `${fmt(north, 0)} m² <small>${fmt((100 * north) / res.totalArea, 0)} %</small>`],
    ].filter((r) => r[1] !== null);
    $('rMeasures').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');

    renderSafety();
    renderPrice();

    $('rQuality').innerHTML = [
      ['Laserdata', esc(current.source)],
      ['Bygningsomriss', esc(current.footprintSource)],
      ['Eiendomsgrense', current.property ? esc('Matrikkelen, ' + current.property.label) : 'Ikke funnet, måler rundt punktet'],
      ...(() => {
        const mp = current.base.parts.find((p2) => p2.isMain);
        if (!mp || !mp.split) return [];
        const how = { flater: 'Der takflatene til boligene møtes', midt: 'Midt i bygget, vinkelrett på mønet', grense: 'Eiendomsgrensen, rettet inn vinkelrett på mønet', adresser: 'Midt mellom adressepunktene' }[mp.split.method] || '';
        return [['Skille mot annen bolig', esc(how)]];
      })(),
      ...(res.hiddenArea > 0.5 ? [['Skjult under takutstikk', `ca. ${fmt(res.hiddenArea, 1)} m² (antatt utstikk 50 cm ved takfot, 40 cm ved gavl, ± 15 cm)`]] : []),
      ...(res.treeArea > 0.5 ? [['Tak dekket av tre e.l.', `ca. ${fmt(res.treeArea, 1)} m² ved takkanten, regnet innenfor den rette takkanten (± 30 %)`]] : []),
      ...(current.base.parts.some((p2) => p2.kind === 'vegetation') ? [['Trær inntil taket', 'Flater som oppfører seg som vegetasjon er skilt ut og ikke med']] : []),
      ['Avvik fra plane flater', `${fmt(res.meanRms * 100, 1)} cm`],
      ['Andel målt på plane flater', `${fmt(res.planarShare * 100, 0)} %`],
      ['Usikkerhet takareal (95 %)', `± ${fmt(2 * res.sigArea, 1)} m²`],
    ].map(([k, v]) => `<dt>${k}</dt><dd><small>${v}</small></dd>`).join('');
    $('rWarnings').innerHTML = res.warnings.map((w) => `<li>${esc(w)}</li>`).join('') + '<li class="info">Målingen bygger på laserdata. Flyfoto og kart i bakgrunnen kan være eldre, så nye eller ombygde hus kan se feilplassert ut der. Slå på «Laser-relieff» i kartmenyen for å se taket slik laseren målte det.</li>';

    renderPrintHead();
    $('welcome').hidden = true;
    $('result').hidden = false;
    if (fit) $('panel').scrollTop = 0;
    setHint('Feil bygg? Klikk på riktig tak. Mangler noe? Bruk Tegn omriss.');
    if (!$('view3dWrap').hidden) show3D();
  }
  window.addEventListener('resize', () => { if (view3d && current) view3d.draw(); });

  function renderParts() {
    const { base } = current;
    const sel = new Set(current.sel);
    $('partsCard').hidden = false;
    $('propLabel').textContent = current.property ? `Eiendom ${current.property.label}, ${fmt(current.property.area, 0)} m² tomt` : 'Eiendomsgrense ikke funnet';
    $('partList').innerHTML = base.parts.map((p2) => {
      const chips = p2.facetNos.slice(0, 8).map((no) => `<i style="background:${COLORS[(no - 1) % COLORS.length]}"></i>`).join('');
      const SPLIT = { flater: 'delt der takflatene til boligene møtes', midt: 'delt midt i bygget', grense: 'delt langs eiendomsgrensen, rettet inn etter bygget', adresser: 'delt midt mellom adressene' };
      const notes = [];
      if (p2.split) notes.push(SPLIT[p2.split.method] || 'delt mot nabobolig');
      else if (p2.kind === 'neighbor') notes.push('kryss av for å ta med hele bygget');
      else if (p2.kind === 'vegetation') notes.push('ujevn flate med myke kanter, kryss av hvis det er tak');
      else if (current.property && p2.insideProperty < 0.9) notes.push('delvis utenfor eiendommen');
      if (p2.hiddenArea > 0.5) notes.push(`inkl. ca. ${fmt(p2.hiddenArea, 0)} m² under takutstikket over`);
      const tree = base.allFacets.filter((f) => f.partNo === p2.no).reduce((t, f) => t + (f.treeArea || 0), 0);
      if (tree > 0.5) notes.push(`inkl. ca. ${fmt(tree, 0)} m² dekket av tre e.l. ved takkanten`);
      const note = notes.length ? ' <span class="muted">' + notes.map(esc).join(', ') + '</span>' : '';
      return `<li class="${sel.has(p2.no) ? 'on' : ''}"><label><input type="checkbox" data-no="${p2.no}" ${sel.has(p2.no) ? 'checked' : ''}><span class="pname">${esc(p2.label)}${note}</span><span class="pchips">${chips}</span><span class="pval">${fmt(p2.area, 0)} m²<small>${p2.flat ? 'flatt' : fmt(p2.pitch, 0) + '°'}</small></span></label></li>`;
    }).join('');
    $('partList').querySelectorAll('input').forEach((i) => i.addEventListener('change', () => togglePart(+i.dataset.no, i.checked)));
  }

  function selectFacet(no) {
    $('rFacets').querySelectorAll('tr').forEach((tr) => tr.classList.toggle('sel', +tr.dataset.no === no));
    facetPolys.forEach((p, n) => p.setStyle({ weight: n === no ? 3.5 : 1.25, fillOpacity: n === no ? 0.82 : 0.45 }));
  }

  function renderSafety() {
    const r = current.res;
    const out = [];
    const sloped = r.maxPitch > 6;
    out.push(`<div class="status ${sloped ? 'caution' : 'ok'}">${sloped ? `<b>Skrått tak.</b> Bratteste hovedflate er ${fmt(r.maxPitch, 0)}°. Tak over 6° regnes som skrått tak.` : `<b>Flatt tak.</b> Helning ${fmt(r.maxPitch, 1)}°. Tak opp til 6° regnes som flatt tak.`}</div>`);
    out.push(`<div class="status ${r.eaveHeight > 2 ? 'danger' : 'ok'}"><b>Fallhøyde ved takfot ${fmt(r.eaveHeight, 1)} m.</b> ${r.eaveHeight > 2 ? 'Over 2,0 m: arbeidet skal sikres mot fall.' : 'Under 2,0 m.'} Mønet ligger ${fmt(r.ridgeHeight, 1)} m over bakken.</div>`);
    if (r.maxPitch > S.steepDeg) out.push(`<div class="status caution"><b>Bratt tak.</b> Over deres grense på ${fmt(S.steepDeg, 0)}°, så tillegget for bratt tak er tatt med i tilbudet.</div>`);
    out.push(`<p class="source">Grenser fra «Sikring ved arbeid på tak – minimumskrav» (BNL, Fellesforbundet og Arbeidstilsynet). Høydene er målt fra laserdata. Kontroller alltid på stedet.</p>`);
    $('rSafety').innerHTML = out.join('');
  }

  // ---------------- pris ----------------
  function calcPrice() {
    const r = current.res;
    const lines = [];
    const A = r.totalArea;
    if (S.svcWash) lines.push({ name: 'Takvask', qty: `${fmt(A, 0)} m² à ${fmt(S.pWash)} kr`, sum: A * S.pWash, roof: true });
    if (S.svcMoss) lines.push({ name: 'Mose- og algebehandling', qty: `${fmt(A, 0)} m² à ${fmt(S.pMoss)} kr`, sum: A * S.pMoss, roof: true });
    if (S.svcGutter && r.eaveLength > 0) lines.push({ name: 'Rens av takrenner', qty: `${fmt(r.eaveLength, 1)} m à ${fmt(S.pGutter)} kr`, sum: r.eaveLength * S.pGutter, roof: false });
    const roofSum = lines.filter((l) => l.roof).reduce((s, l) => s + l.sum, 0);
    const allSum = lines.reduce((s, l) => s + l.sum, 0);
    if (r.maxPitch > S.steepDeg && S.steepPct > 0 && roofSum > 0) lines.push({ name: `Tillegg bratt tak over ${fmt(S.steepDeg)}°`, qty: `${fmt(S.steepPct)} %`, sum: (roofSum * S.steepPct) / 100 });
    if (r.eaveHeight > S.highM && S.highPct > 0 && allSum > 0) lines.push({ name: `Tillegg fallhøyde over ${fmt(S.highM, 1)} m`, qty: `${fmt(S.highPct)} %`, sum: (allSum * S.highPct) / 100 });
    if (lines.length && S.pStart > 0) lines.push({ name: 'Oppstart og rigg', qty: '', sum: S.pStart });
    let ex = lines.reduce((s, l) => s + l.sum, 0);
    let minApplied = false;
    if (lines.length && ex < S.pMin) { minApplied = true; ex = S.pMin; }
    const vat = (ex * S.vat) / 100;
    const liters = S.svcMoss ? A / Math.max(0.1, S.coverage) : 0;
    const hours = S.svcWash || S.svcMoss ? A / Math.max(1, S.capacity) : 0;
    return { lines, ex, vat, inc: ex + vat, minApplied, liters, conc: (liters * S.concPct) / 100, hours };
  }
  function renderPrice() {
    $('services').innerHTML = [['svcWash', 'Takvask'], ['svcMoss', 'Mose og alger'], ['svcGutter', 'Takrenner']].map(([k, t]) => `<label><input type="checkbox" data-k="${k}" ${S[k] ? 'checked' : ''}><span>${t}</span></label>`).join('');
    $('services').querySelectorAll('input').forEach((i) => i.addEventListener('change', () => { S[i.dataset.k] = i.checked; saveSettings(); renderPrice(); }));
    const p = calcPrice();
    const m = S.showVat ? 1 + S.vat / 100 : 1;
    const rows = p.lines.map((l) => `<tr><td>${l.name}</td><td class="q">${l.qty}</td><td>${kr(l.sum * m)}</td></tr>`);
    if (!p.lines.length) rows.push('<tr><td colspan="3" class="muted">Velg minst én tjeneste.</td></tr>');
    if (p.minApplied) rows.push(`<tr><td>Minstepris per jobb</td><td class="q"></td><td>${kr(S.pMin * m)}</td></tr>`);
    rows.push(`<tr class="total"><td>Totalt ${S.showVat ? 'inkl.' : 'eks.'} mva</td><td></td><td>${kr(S.showVat ? p.inc : p.ex)}</td></tr>`);
    rows.push(`<tr class="alt"><td colspan="2">${S.showVat ? 'Eks. mva' : 'Inkl. mva'}</td><td>${kr(S.showVat ? p.ex : p.inc)}</td></tr>`);
    $('rPrice').innerHTML = rows.join('');
    const notes = [];
    if (p.liters > 0) notes.push(`Middel: ca. ${fmt(p.liters, 0)} liter ferdig blandet, ${fmt(p.conc, 1)} liter konsentrat.`);
    if (p.hours > 0) notes.push(`Tid på taket: ca. ${fmt(p.hours, 1)} timer.`);
    if (!S.saved) notes.push('<b>Dette er eksempelpriser.</b> Trykk Endre priser og legg inn deres egne, så huskes de.');
    $('priceNote').innerHTML = notes.join(' ');
  }

  function renderPrintHead() {
    const d = current.date;
    const until = new Date(d.getTime() + CFG.tilbudGyldigDager * 864e5);
    const contact = [CFG.telefon, CFG.epost, CFG.nettside].filter(Boolean).join('   ');
    $('printHead').innerHTML = `<div><div class="ph-name">${esc(CFG.firma)}</div><div class="ph-sub">${esc(CFG.slagord || '')}${CFG.orgnr ? '<br>Org.nr. ' + esc(CFG.orgnr) : ''}${contact ? '<br>' + esc(contact) : ''}</div></div>
      <div class="ph-right"><b>Takrapport og pristilbud</b>${esc(current.place.label || '')}${current.place.sub ? ', ' + esc(current.place.sub.split(', ')[0]) : ''}<br>Dato ${d.toLocaleDateString('nb-NO')}, gyldig til ${until.toLocaleDateString('nb-NO')}</div>`;
  }

  // ---------------- innstillinger ----------------
  const dlg = $('settings');
  function openSettings() {
    const f = dlg.querySelector('form');
    for (const [k, v] of Object.entries(S)) {
      const el = f.elements[k];
      if (!el) continue;
      if (el.type === 'checkbox') el.checked = !!v; else el.value = v;
    }
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  }
  $('settingsBtn').addEventListener('click', openSettings);
  $('editPrices').addEventListener('click', openSettings);
  $('closeSettings').addEventListener('click', () => dlg.close());
  dlg.querySelector('form').addEventListener('submit', () => {
    const f = dlg.querySelector('form');
    for (const k of Object.keys(DEFAULTS)) {
      const el = f.elements[k];
      if (!el) continue;
      S[k] = el.type === 'checkbox' ? el.checked : Math.max(0, parseFloat(String(el.value).replace(',', '.')) || 0);
    }
    S.saved = true;
    saveSettings();
    if (current && current.res) { renderPrice(); renderSafety(); }
    toast('Prisene er lagret');
  });
  $('resetSettings').addEventListener('click', () => {
    const keep = { svcWash: S.svcWash, svcMoss: S.svcMoss, svcGutter: S.svcGutter };
    S = Object.assign({}, DEFAULTS, keep);
    saveSettings();
    openSettings();
  });

  // ---------------- 3D ----------------
  $('toggle3d').addEventListener('click', () => {
    const wrap = $('view3dWrap');
    wrap.hidden = !wrap.hidden;
    $('toggle3d').setAttribute('aria-pressed', String(!wrap.hidden));
    if (!wrap.hidden) show3D();
  });
  function show3D() {
    if (!view3d) view3d = new View3D($('view3d'));
    requestAnimationFrame(() => view3d.setData(current.res, current.res.facets.map(colOf)));
  }

  // ---------------- tilbud ----------------
  function updateOfferCount() {
    try {
      Offers.seedDemoIfEmpty();
      const n = Offers.load().filter((o) => o.status === 'utkast' || o.status === 'sendt').length;
      $('offerCount').textContent = n; $('offerCount').hidden = !n;
    } catch (e) { /* */ }
  }
  updateOfferCount();
  $('makeOffer').addEventListener('click', () => {
    if (!current || !current.res) return;
    const o = Offers.fromMeasurement(current.place, current.res, S, CFG, location.href);
    o.objekt.deler = current.base.parts.filter((p2) => current.sel.includes(p2.no)).map((p2) => `${p2.label} (${Math.round(p2.area)} m²)`);
    o.objekt.eiendom = current.property ? current.property.label : '';
    Offers.upsert(o);
    location.href = 'portal.html#/tilbud/' + o.id;
  });

  // ---------------- eksport ----------------
  $('printBtn').addEventListener('click', () => window.print());
  $('shareBtn').addEventListener('click', async () => {
    const url = location.href;
    try {
      if (navigator.share) await navigator.share({ title: CFG.firma + ': ' + (current.place.label || 'tak'), url });
      else { await navigator.clipboard.writeText(url); toast('Lenken er kopiert'); }
    } catch (e) { /* avbrutt */ }
  });
  $('copyBtn').addEventListener('click', async () => {
    const t = summaryText();
    try { await navigator.clipboard.writeText(t); toast('Teksten er kopiert'); }
    catch (e) { prompt('Kopier teksten:', t); }
  });
  $('csvBtn').addEventListener('click', () => {
    const r = current.res;
    const rows = [['Flate', 'Fallretning', 'Vinkel (grader)', 'Areal (m2)', 'Grunnflate (m2)', 'Takrenne (m)', 'Planavvik (cm)']];
    for (const f of r.facets) rows.push([f.no, f.dir, f.pitch.toFixed(1), f.area.toFixed(2), f.projArea.toFixed(2), (f.eaveLength || 0).toFixed(2), (f.rms * 100).toFixed(1)]);
    rows.push([]);
    rows.push(['Adresse', current.place.label || '']);
    rows.push(['Takareal totalt (m2)', r.totalArea.toFixed(1)]);
    rows.push(['Usikkerhet 95 % (m2)', (2 * r.sigArea).toFixed(1)]);
    rows.push(['Grunnflate (m2)', r.projArea.toFixed(1)]);
    rows.push(['Taktype', r.roofType]);
    rows.push(['Takvinkel hovedflater (grader)', r.mainPitch.toFixed(1)]);
    rows.push(['Takrenner (m)', r.eaveLength.toFixed(1)]);
    rows.push(['Gavl og vindski (m)', r.gableLength.toFixed(1)]);
    rows.push(['Møne (m)', r.ridgeLength.toFixed(1)]);
    rows.push(['Grater (m)', r.hipLength.toFixed(1)]);
    rows.push(['Kilrenner (m)', r.valleyLength.toFixed(1)]);
    rows.push(['Fallhøyde takfot (m)', r.eaveHeight.toFixed(1)]);
    rows.push(['Mønehøyde (m)', r.ridgeHeight.toFixed(1)]);
    const csv = '﻿' + rows.map((r) => r.map((c) => (/[;"\n]/.test(String(c)) ? '"' + String(c).replace(/"/g, '""') + '"' : c)).join(';')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = 'tak-' + (current.place.label || 'maaling').replace(/[^\wæøåÆØÅ-]+/g, '_') + '.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  function summaryText() {
    const r = current.res, p = calcPrice();
    const L = [];
    L.push(`${current.place.label || 'Valgt bygg'}${current.place.sub ? ', ' + current.place.sub.split(', ')[0] : ''}`);
    L.push(`Takareal: ${fmt(r.totalArea, 0)} m² (± ${fmt(2 * r.sigArea, 0)} m²). Grunnflate ${fmt(r.projArea, 0)} m².`);
    L.push(`${r.roofType}, takvinkel ${fmt(r.mainPitch, 0)}° (bratteste ${fmt(r.maxPitch, 0)}°).`);
    L.push(`Takrenner ${fmt(r.eaveLength, 1)} m, møne ${fmt(r.ridgeLength, 1)} m, grater ${fmt(r.hipLength, 1)} m, kilrenner ${fmt(r.valleyLength, 1)} m.`);
    L.push(`Fallhøyde ved takfot ${fmt(r.eaveHeight, 1)} m, mønehøyde ${fmt(r.ridgeHeight, 1)} m.`);
    L.push('Flater:');
    for (const f of r.facets) L.push(`  ${f.no}. faller mot ${RoofEngine.DIR_NAMES[f.dir] || 'flatt'}, ${fmt(f.pitch, 0)}°, ${fmt(f.area, 1)} m²`);
    L.push(`Pris: ${kr(S.showVat ? p.inc : p.ex)} ${S.showVat ? 'inkl.' : 'eks.'} mva.`);
    L.push(`Målt fra Kartverkets laserdata. ${CFG.firma}${CFG.telefon ? ', tlf. ' + CFG.telefon : ''}.`);
    return L.join('\n');
  }

  // ---------------- historikk ----------------
  function getHistory() { try { return JSON.parse(localStorage.getItem('takkalk.history') || '[]'); } catch (e) { return []; } }
  function pushHistory() {
    const { place, res } = current;
    const h = getHistory().filter((x) => !(Math.abs(x.E - place.E) < 3 && Math.abs(x.N - place.N) < 3));
    h.unshift({ label: place.label || `${place.lat.toFixed(5)}, ${place.lon.toFixed(5)}`, sub: place.sub || '', E: place.E, N: place.N, lat: place.lat, lon: place.lon, kind: place.kind === 'drawn' ? 'click' : place.kind, addr: place.addr || null, area: res.totalArea, pitch: res.mainPitch, ts: Date.now() });
    try { localStorage.setItem('takkalk.history', JSON.stringify(h.slice(0, 15))); } catch (e) { /* */ }
    renderHistory();
  }
  function renderHistory() {
    const h = getHistory();
    $('history').hidden = !h.length;
    $('historyList').innerHTML = h.map((x, k) => `<li data-k="${k}" tabindex="0"><span class="hn">${esc(x.label)}</span><span class="hv">${fmt(x.area, 0)} m², ${fmt(x.pitch, 0)}°</span></li>`).join('');
    $('historyList').querySelectorAll('li').forEach((li) => {
      const go = () => {
        const x = h[+li.dataset.k];
        q.value = x.label + (x.sub ? ', ' + x.sub.split(', ')[0] : '');
        analyze({ E: x.E, N: x.N, lat: x.lat, lon: x.lon, label: x.label, sub: x.sub, kind: x.kind || 'address', addr: x.addr || null });
      };
      li.addEventListener('click', go);
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    });
  }

  // ---------------- hjelpere ----------------
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function dirLabel(d) { return d === 'flatt' ? 'Flatt' : d; }
  function ringsBBox(rings) {
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const r of rings) for (const p of r) { a = Math.min(a, p[0]); b = Math.min(b, p[1]); c = Math.max(c, p[0]); d = Math.max(d, p[1]); }
    return [a, b, c, d];
  }
  function ringCentroid(r) { let x = 0, y = 0; const n = r.length - (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1] ? 1 : 0); for (let i = 0; i < n; i++) { x += r[i][0]; y += r[i][1]; } return [x / n, y / n]; }
  function bboxOverlap(p, q2) { return p[0] < q2[2] && p[2] > q2[0] && p[1] < q2[3] && p[3] > q2[1]; }
  function distToRing(x, y, ring) {
    let d = Infinity;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const ax = ring[j][0], ay = ring[j][1], bx = ring[i][0], by = ring[i][1];
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
      let t = L2 ? ((x - ax) * dx + (y - ay) * dy) / L2 : 0;
      t = Math.max(0, Math.min(1, t));
      d = Math.min(d, Math.hypot(ax + t * dx - x, ay + t * dy - y));
    }
    return d;
  }
  let toastT = null;
  function toast(t) { const el = $('toast'); el.textContent = t; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (el.hidden = true), 2200); }

  // ---------------- oppstart ----------------
  window.TakApp = { map, get current() { return current; }, setBase: (name) => { const l = { Flyfoto: imagery, Kart: topo, 'Kart, grå': gray }[name]; if (!l) return; [imagery, topo, gray].forEach((x) => map.removeLayer(x)); l.addTo(map); } };
  renderHistory();
  (function boot() {
    const params = new URLSearchParams(location.search);
    const adr = params.get('adresse') || params.get('q');
    const m = location.hash.match(/^#(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
    if (adr) { q.value = adr; submitSearch(); }
    else if (m) {
      const lat = +m[1], lon = +m[2];
      const [E, N] = UTM.toUTM(lat, lon);
      analyze({ E, N, lat, lon, kind: 'click' });
    } else if (window.matchMedia('(min-width: 861px)').matches) setTimeout(() => q.focus(), 100);
  })();
})();
