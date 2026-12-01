/* Tilbudsportal: oversikt, redigering med forhåndsvisning, dokumentbibliotek og utskrift. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nf = (v, d = 0) => (isFinite(v) ? Number(v).toLocaleString('nb-NO', { minimumFractionDigits: d, maximumFractionDigits: d }) : '–');
  const kr = (v) => (isFinite(v) ? Math.round(v).toLocaleString('nb-NO') + ' kr' : '–');
  const CFG = Object.assign({ firma: 'Tak-kalkulator', slagord: '', tilbudGyldigDager: 30 }, window.TAK_CONFIG || {});
  const STATUS_LABEL = Object.fromEntries(Offers.STATUS.map((s) => [s.key, s.label]));

  $('brandName').textContent = CFG.firma;
  $('brandTag').textContent = CFG.slagord || '';
  Offers.seedDemoIfEmpty();

  let filter = 'alle', query = '', cur = null, curDoc = 'tilbud', saveT = null, delArmed = false;

  // ---------------- ruting ----------------
  function route() {
    const h = location.hash || '#/';
    const m = h.match(/^#\/tilbud\/([\w-]+)/);
    const d = h.match(/^#\/dokumenter(?:\/(\w+))?/);
    $('vList').hidden = !!(m || d);
    $('vEdit').hidden = !m;
    $('vDocs').hidden = !d;
    document.querySelectorAll('.tabs a[data-route]').forEach((a) => a.classList.toggle('on', (a.dataset.route === 'docs') === !!d));
    if (m) openOffer(m[1]);
    else if (d) renderDocs(d[1]);
    else renderList();
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', route);

  // ---------------- oversikt ----------------
  function renderList() {
    document.title = 'Tilbud – ' + CFG.firma;
    const all = Offers.load();
    const T = (o) => Docs.totals(o).inc;
    const yr = new Date().getFullYear();
    const open = all.filter((o) => o.status === 'utkast' || o.status === 'sendt');
    const waiting = all.filter((o) => o.status === 'sendt');
    const won = all.filter((o) => (o.status === 'akseptert' || o.status === 'utfort') && new Date(o.created).getFullYear() === yr);
    const done = all.filter((o) => o.status === 'utfort');
    const decided = all.filter((o) => ['akseptert', 'utfort', 'tapt'].includes(o.status));
    const hit = decided.length ? (100 * decided.filter((o) => o.status !== 'tapt').length) / decided.length : NaN;
    const area = done.reduce((s, o) => s + ((o.objekt || {}).areal || 0), 0);
    $('kpis').innerHTML = [
      ['Åpne tilbud', open.length, kr(open.reduce((s, o) => s + T(o), 0))],
      ['Venter på svar', waiting.length, kr(waiting.reduce((s, o) => s + T(o), 0))],
      ['Vunnet i år', won.length, kr(won.reduce((s, o) => s + T(o), 0))],
      ['Utførte jobber', done.length, nf(area, 0) + ' m² tak'],
      ['Treffprosent', isFinite(hit) ? nf(hit, 0) + ' %' : '–', decided.length + ' avgjorte tilbud'],
    ].map(([l, v, s]) => `<div><span>${l}</span><b>${v}</b><small>${s}</small></div>`).join('');

    const counts = { alle: all.length };
    for (const s of Offers.STATUS) counts[s.key] = all.filter((o) => o.status === s.key).length;
    $('filters').innerHTML = [['alle', 'Alle']].concat(Offers.STATUS.map((s) => [s.key, s.label])).map(([k, l]) => `<button type="button" role="tab" aria-selected="${filter === k}" data-f="${k}" class="pill${filter === k ? ' on' : ''}">${l}<span>${counts[k]}</span></button>`).join('');
    $('filters').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { filter = b.dataset.f; renderList(); }));

    const ql = query.toLowerCase();
    const rows = all
      .filter((o) => filter === 'alle' || o.status === filter)
      .filter((o) => !ql || [o.nr, o.kunde && o.kunde.navn, o.objekt && o.objekt.adresse].join(' ').toLowerCase().includes(ql))
      .sort((a, b) => new Date(b.updated) - new Date(a.updated));
    $('offerRows').innerHTML = rows.map((o) => `<tr data-id="${o.id}" tabindex="0">
      <td class="nr">${esc(o.nr)}${o.demo ? '<span class="demo">Demo</span>' : ''}</td>
      <td><b>${esc((o.kunde && o.kunde.navn) || 'Uten navn')}</b><small>${o.kunde && o.kunde.type === 'bedrift' ? 'Bedrift' : 'Privat'}</small></td>
      <td>${esc((o.objekt && o.objekt.adresse) || '')}<small>${esc((o.objekt && o.objekt.taktype) || '')}</small></td>
      <td class="num">${nf(o.objekt && o.objekt.areal, 0)} m²</td>
      <td class="num strong">${kr(T(o))}</td>
      <td><span class="st st-${o.status}">${STATUS_LABEL[o.status] || o.status}</span></td>
      <td class="num muted">${new Date(o.updated).toLocaleDateString('nb-NO')}</td></tr>`).join('');
    $('emptyList').hidden = rows.length > 0;
    $('offerRows').querySelectorAll('tr').forEach((tr) => {
      const go = () => (location.hash = '#/tilbud/' + tr.dataset.id);
      tr.addEventListener('click', go);
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    });
    $('demoNote').hidden = !all.some((o) => o.demo);
  }
  $('search').addEventListener('input', (e) => { query = e.target.value; renderList(); });
  $('removeDemo').addEventListener('click', () => { Offers.removeDemo(); renderList(); toast('Demodata er fjernet'); });

  // ---------------- redigering ----------------
  const form = $('editor');
  function openOffer(id) {
    cur = Offers.get(id);
    if (!cur) { location.hash = '#/'; return; }
    delArmed = false; $('delBtn').textContent = 'Slett';
    document.title = cur.nr + ' – ' + CFG.firma;
    $('eStatus').innerHTML = Offers.STATUS.map((s) => `<option value="${s.key}" ${cur.status === s.key ? 'selected' : ''}>${s.label}</option>`).join('');
    fillForm();
    renderTabs();
    renderPreview();
    $('saved').textContent = '';
  }
  function fillForm() {
    const k = cur.kunde || {};
    form.querySelectorAll('input[name="ktype"]').forEach((r) => (r.checked = r.value === (k.type || 'privat')));
    form.querySelectorAll('input[name="pristype"]').forEach((r) => (r.checked = r.value === (cur.pristype || 'fastpris')));
    for (const f of ['navn', 'orgnr', 'adresse', 'postnr', 'sted', 'telefon', 'epost']) form.elements['k.' + f].value = k[f] || '';
    form.elements['o.adresse'].value = (cur.objekt && cur.objekt.adresse) || '';
    form.elements.rabattPct.value = cur.rabattPct || 0;
    form.elements.mva.value = cur.mva == null ? 25 : cur.mva;
    form.elements.gyldigTil.value = cur.gyldigTil ? cur.gyldigTil.slice(0, 10) : '';
    form.elements.metode.value = (cur.metode || []).join('\n');
    form.elements.forutsetninger.value = (cur.forutsetninger || []).join('\n');
    form.elements.utforelse.value = cur.utforelse || '';
    form.elements.merknader.value = cur.merknader || '';
    form.classList.toggle('is-bedrift', k.type === 'bedrift');
    renderLines();
    renderHeader();
    const ob = cur.objekt || {};
    $('roofMini').innerHTML = [['Takareal', nf(ob.areal, 0) + ' m²'], ['Vinkel', nf(ob.vinkel, 0) + '°'], ['Takrenner', nf(ob.takrenner, 1) + ' m'], ['Fallhøyde', nf(ob.fallhoyde, 1) + ' m']]
      .map(([l, v]) => `<div><span>${l}</span><b>${v}</b></div>`).join('') + (ob.link ? `<a class="small" href="${esc(ob.link)}">Åpne takmålingen</a>` : '');
    $('log').innerHTML = (cur.logg || []).slice().reverse().map((l) => `<li><time>${new Date(l.t).toLocaleDateString('nb-NO')}</time>${esc(l.tekst)}</li>`).join('');
  }
  function renderHeader() {
    $('eNr').textContent = cur.nr;
    $('eCustomer').textContent = (cur.kunde && cur.kunde.navn) || 'Ny kunde';
  }
  function renderLines() {
    $('lineRows').innerHTML = (cur.linjer || []).map((l, i) => `<tr data-i="${i}">
      <td><input data-k="tekst" value="${esc(l.tekst)}" aria-label="Beskrivelse"></td>
      <td><input data-k="antall" type="number" step="0.1" value="${l.antall}" class="num" aria-label="Mengde"></td>
      <td><select data-k="enhet" aria-label="Enhet">${['m²', 'm', 'stk', 'timer'].map((u) => `<option ${l.enhet === u ? 'selected' : ''}>${u}</option>`).join('')}</select></td>
      <td><input data-k="pris" type="number" step="1" value="${l.pris}" class="num" aria-label="Pris"></td>
      <td><button type="button" class="x" data-del="${i}" aria-label="Fjern linje">×</button></td></tr>`).join('');
    $('lineRows').querySelectorAll('input,select').forEach((el) => el.addEventListener('input', () => {
      const i = +el.closest('tr').dataset.i, k = el.dataset.k;
      cur.linjer[i][k] = k === 'antall' || k === 'pris' ? parseFloat(el.value) || 0 : el.value;
      changed();
    }));
    $('lineRows').querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => { cur.linjer.splice(+b.dataset.del, 1); renderLines(); changed(); }));
    renderSum();
  }
  function renderSum() {
    const t = Docs.totals(cur);
    $('sumLine').innerHTML = `<span>Eks. mva <b>${kr(t.ex)}</b></span><span>Mva <b>${kr(t.mva)}</b></span><span class="tot">Totalt <b>${kr(t.inc)}</b></span>`;
  }
  $('addLine').addEventListener('click', () => { cur.linjer.push({ tekst: 'Ny linje', antall: 1, enhet: 'stk', pris: 0 }); renderLines(); changed(); });
  form.addEventListener('input', (e) => {
    const n = e.target.name;
    if (!n || !cur) return;
    const v = e.target.value;
    if (n === 'ktype') { cur.kunde.type = v; form.classList.toggle('is-bedrift', v === 'bedrift'); renderTabs(); }
    else if (n === 'pristype') cur.pristype = v;
    else if (n.startsWith('k.')) { cur.kunde[n.slice(2)] = v; renderHeader(); }
    else if (n === 'o.adresse') cur.objekt.adresse = v;
    else if (n === 'rabattPct' || n === 'mva') cur[n] = parseFloat(v) || 0;
    else if (n === 'gyldigTil') cur.gyldigTil = v ? new Date(v + 'T12:00:00').toISOString() : '';
    else if (n === 'metode' || n === 'forutsetninger') cur[n] = v.split('\n').map((s) => s.trim()).filter(Boolean);
    else if (n === 'utforelse' || n === 'merknader') cur[n] = v;
    else return;
    changed();
  });
  $('eStatus').addEventListener('change', (e) => {
    cur.status = e.target.value;
    (cur.logg = cur.logg || []).push({ t: new Date().toISOString(), tekst: 'Status endret til ' + STATUS_LABEL[cur.status].toLowerCase() });
    changed(true);
    fillForm();
  });
  function changed(now) {
    renderSum();
    clearTimeout(saveT);
    $('saved').textContent = 'Lagrer…';
    saveT = setTimeout(() => { Offers.upsert(cur); $('saved').textContent = 'Lagret'; renderPreview(); }, now ? 0 : 350);
  }

  // dokumentfaner og forhåndsvisning
  function docsFor(o) {
    const privat = !o.kunde || o.kunde.type !== 'bedrift';
    return Docs.LIST.filter((d) => d.key !== 'personvern' && (!d.consumer || privat));
  }
  function renderTabs() {
    const list = docsFor(cur);
    if (!list.some((d) => d.key === curDoc)) curDoc = 'tilbud';
    $('docTabs').innerHTML = list.map((d) => `<button type="button" role="tab" aria-selected="${d.key === curDoc}" class="${d.key === curDoc ? 'on' : ''}" data-k="${d.key}">${d.title}</button>`).join('');
    $('docTabs').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { curDoc = b.dataset.k; renderTabs(); renderPreview(); }));
  }
  function renderPreview() { if (cur) $('preview').innerHTML = Docs.render(curDoc, cur, CFG); }

  // handlinger
  function printDocs(keys, o) {
    $('printArea').innerHTML = keys.map((k) => Docs.render(k, o, CFG)).join('');
    document.body.classList.add('printing-docs');
    setTimeout(() => { window.print(); }, 50);
  }
  window.addEventListener('afterprint', () => document.body.classList.remove('printing-docs'));
  $('printPack').addEventListener('click', () => {
    const privat = cur.kunde.type !== 'bedrift';
    printDocs(['tilbud', 'vilkar'].concat(privat ? ['angrerett'] : []).concat(['aksept']), cur);
  });
  $('printOne').addEventListener('click', () => printDocs([curDoc], cur));
  $('dupBtn').addEventListener('click', () => {
    const copy = JSON.parse(JSON.stringify(cur));
    copy.id = Offers.uid(); copy.nr = Offers.nextNr(); copy.status = 'utkast'; copy.demo = false;
    copy.created = copy.dato = new Date().toISOString();
    copy.logg = [{ t: copy.created, tekst: 'Kopiert fra ' + cur.nr }];
    Offers.upsert(copy);
    location.hash = '#/tilbud/' + copy.id;
    toast('Kopi opprettet: ' + copy.nr);
  });
  $('delBtn').addEventListener('click', () => {
    if (!delArmed) { delArmed = true; $('delBtn').textContent = 'Bekreft sletting'; setTimeout(() => { delArmed = false; $('delBtn').textContent = 'Slett'; }, 4000); return; }
    Offers.remove(cur.id);
    toast(cur.nr + ' er slettet');
    location.hash = '#/';
  });
  $('mailBtn').addEventListener('click', () => {
    const t = Docs.totals(cur);
    const k = cur.kunde || {};
    const body = [`Hei${k.navn ? ' ' + k.navn.split(' ')[0] : ''},`, '', `Takk for forespørselen. Vedlagt er tilbud nr. ${cur.nr} på takarbeid${cur.objekt && cur.objekt.adresse ? ' på ' + cur.objekt.adresse : ''}.`, '',
      `Takareal: ${nf(cur.objekt.areal, 0)} m²`, `Pris: ${kr(t.inc)} inkl. mva (${cur.pristype === 'prisoverslag' ? 'prisoverslag' : 'fastpris'})`, `Tilbudet gjelder til ${new Date(cur.gyldigTil).toLocaleDateString('nb-NO')}.`, '',
      'Vilkår, opplysninger om angrerett og akseptskjema ligger ved. Svar gjerne på denne e-posten for å akseptere.', '', 'Med vennlig hilsen', CFG.firma, CFG.telefon || ''].join('\n');
    location.href = `mailto:${encodeURIComponent(k.epost || '')}?subject=${encodeURIComponent('Tilbud ' + cur.nr + ' – takarbeid')}&body=${encodeURIComponent(body)}`;
    if (cur.status === 'utkast') { cur.status = 'sendt'; (cur.logg = cur.logg || []).push({ t: new Date().toISOString(), tekst: 'Sendt på e-post' }); changed(true); fillForm(); $('eStatus').value = 'sendt'; }
    toast('Husk å legge ved tilbudspakken som PDF');
  });

  // ---------------- dokumenter ----------------
  function renderDocs(key) {
    document.title = 'Dokumenter – ' + CFG.firma;
    $('docGrid').innerHTML = Docs.LIST.filter((d) => !d.needsOffer).map((d) => `<article class="doccard${d.key === key ? ' on' : ''}"><h2>${d.title}</h2><p>${d.desc}</p><div><a class="btn ghost small" href="#/dokumenter/${d.key}">Vis</a><button class="btn ghost small" type="button" data-print="${d.key}">Skriv ut blank</button></div></article>`).join('');
    $('docGrid').querySelectorAll('[data-print]').forEach((b) => b.addEventListener('click', () => printDocs([b.dataset.print], null)));
    const pv = $('docPreview');
    if (key) { pv.innerHTML = Docs.render(key, null, CFG); pv.hidden = false; setTimeout(() => pv.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30); }
    else pv.hidden = true;
  }

  let toastT = null;
  function toast(t) { const el = $('toast'); el.textContent = t; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (el.hidden = true), 2400); }

  route();
})();
