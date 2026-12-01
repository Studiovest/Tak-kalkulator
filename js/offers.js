/* Tilbud: lagring i nettleseren (localStorage), nummerering, demodata og oppretting fra takmåling. */
(function (root) {
  'use strict';
  const KEY = 'takkalk.offers';
  const SEEDED = 'takkalk.demoSeeded';
  const STATUS = [
    { key: 'utkast', label: 'Utkast' },
    { key: 'sendt', label: 'Sendt' },
    { key: 'akseptert', label: 'Akseptert' },
    { key: 'utfort', label: 'Utført' },
    { key: 'tapt', label: 'Tapt' },
  ];
  const DEFAULT_METODE = {
    vask: 'Rengjøring av takflaten med skånsomt trykk tilpasset tekkematerialet.',
    mose: 'Påføring av mose- og algemiddel på hele takflaten. Begroingen dør og vaskes bort av regn over tid.',
    renne: 'Tømming og spyling av takrenner og nedløp. Avfall tas med.',
  };
  const DEFAULT_FORUT = [
    'Mål er beregnet fra Kartverkets laserdata og kontrolleres ved befaring før oppstart.',
    'Arbeidet utføres i oppholdsvær og når taket er trygt å ferdes på.',
    'Kunden sørger for adkomst og tilgang til vann.',
    'Skader som finnes fra før, registreres i befaringsrapport med bilder før oppstart.',
  ];

  function load() { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) { return []; } }
  function save(list) { try { localStorage.setItem(KEY, JSON.stringify(list)); } catch (e) { /* */ } }
  function get(id) { return load().find((o) => o.id === id) || null; }
  function upsert(o) {
    const list = load();
    o.updated = new Date().toISOString();
    const i = list.findIndex((x) => x.id === o.id);
    if (i >= 0) list[i] = o; else list.unshift(o);
    save(list);
    return o;
  }
  function remove(id) { save(load().filter((o) => o.id !== id)); }
  function uid() { return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); }
  function nextNr(list) {
    const y = new Date().getFullYear();
    let max = 0;
    for (const o of list || load()) { const m = String(o.nr || '').match(/^T-(\d{4})-(\d+)$/); if (m && +m[1] === y) max = Math.max(max, +m[2]); }
    return `T-${y}-${String(max + 1).padStart(4, '0')}`;
  }
  const addDays = (d, n) => new Date(new Date(d).getTime() + n * 864e5).toISOString();

  /** Lager tilbud fra en takmåling (resultat fra RoofEngine) og prisinnstillinger */
  function fromMeasurement(place, res, S, cfg, link) {
    const lines = [];
    const metode = [];
    const A = Math.round(res.totalArea * 10) / 10;
    if (S.svcWash) { lines.push({ tekst: 'Takvask', antall: A, enhet: 'm²', pris: S.pWash }); metode.push(DEFAULT_METODE.vask); }
    if (S.svcMoss) { lines.push({ tekst: 'Mose- og algebehandling', antall: A, enhet: 'm²', pris: S.pMoss }); metode.push(DEFAULT_METODE.mose); }
    if (S.svcGutter && res.eaveLength > 0) { lines.push({ tekst: 'Rens av takrenner og nedløp', antall: Math.round(res.eaveLength * 10) / 10, enhet: 'm', pris: S.pGutter }); metode.push(DEFAULT_METODE.renne); }
    const roofSum = lines.filter((l) => l.enhet === 'm²').reduce((s, l) => s + l.antall * l.pris, 0);
    const allSum = lines.reduce((s, l) => s + l.antall * l.pris, 0);
    if (res.maxPitch > S.steepDeg && S.steepPct > 0 && roofSum > 0) lines.push({ tekst: `Tillegg bratt tak (${Math.round(res.maxPitch)}°)`, antall: 1, enhet: 'stk', pris: Math.round((roofSum * S.steepPct) / 100) });
    if (res.eaveHeight > S.highM && S.highPct > 0 && allSum > 0) lines.push({ tekst: `Tillegg fallhøyde (${res.eaveHeight.toFixed(1).replace('.', ',')} m)`, antall: 1, enhet: 'stk', pris: Math.round((allSum * S.highPct) / 100) });
    if (S.pStart > 0) lines.push({ tekst: 'Oppstart og rigg, inkl. sikring', antall: 1, enhet: 'stk', pris: S.pStart });
    const sum = lines.reduce((s, l) => s + l.antall * l.pris, 0);
    if (sum < S.pMin) lines.push({ tekst: 'Justering til minstepris', antall: 1, enhet: 'stk', pris: Math.round(S.pMin - sum) });
    const now = new Date().toISOString();
    const subParts = (place.sub || '').split(', ');
    return {
      id: uid(), nr: nextNr(), created: now, updated: now, dato: now, status: 'utkast',
      gyldigTil: addDays(now, cfg.tilbudGyldigDager || 30),
      kunde: { type: 'privat', navn: '', orgnr: '', adresse: place.label || '', postnr: (subParts[0] || '').split(' ')[0] || '', sted: (subParts[0] || '').split(' ').slice(1).join(' '), telefon: '', epost: '' },
      objekt: {
        adresse: [place.label, subParts[0]].filter(Boolean).join(', '), lat: place.lat, lon: place.lon, link,
        areal: res.totalArea, grunnflate: res.projArea, vinkel: res.mainPitch, maksVinkel: res.maxPitch, takrenner: res.eaveLength,
        taktype: res.roofType.replace(/ \+ \d+ småflater?$/, ''), fallhoyde: res.eaveHeight, monehoyde: res.ridgeHeight,
        flater: res.facets.map((f) => ({ no: f.no, dir: f.dir, pitch: f.pitch, area: f.area })),
      },
      linjer: lines, rabattPct: 0, mva: S.vat, pristype: 'fastpris',
      metode, forutsetninger: DEFAULT_FORUT.slice(),
      utforelse: 'Etter avtale, i tørt vær. Vi tar kontakt for å avtale dato.',
      merknader: '', logg: [{ t: now, tekst: 'Tilbud opprettet fra takmåling' }],
    };
  }

  /* ---------- demodata ---------- */
  function demo() {
    const d = (n) => new Date(Date.now() - n * 864e5).toISOString();
    const y = new Date().getFullYear();
    const mk = (nr, status, ageDays, kunde, obj, linjer, extra = {}) => Object.assign({
      id: 'demo-' + nr, nr: `T-${y}-${String(nr).padStart(4, '0')}`, demo: true, status,
      created: d(ageDays), updated: d(Math.max(0, ageDays - 2)), dato: d(ageDays), gyldigTil: addDays(d(ageDays), 30),
      kunde, objekt: obj, linjer, rabattPct: 0, mva: 25, pristype: 'fastpris',
      metode: [DEFAULT_METODE.vask, DEFAULT_METODE.mose, DEFAULT_METODE.renne], forutsetninger: DEFAULT_FORUT.slice(),
      utforelse: 'Etter avtale, i tørt vær.', merknader: '', logg: [{ t: d(ageDays), tekst: 'Tilbud opprettet fra takmåling' }],
    }, extra);
    const flater2 = (a, p, dirs = ['S', 'N']) => dirs.map((dir, i) => ({ no: i + 1, dir, pitch: p, area: a / dirs.length }));
    const std = (a, r, extra = []) => [
      { tekst: 'Takvask', antall: a, enhet: 'm²', pris: 45 },
      { tekst: 'Mose- og algebehandling', antall: a, enhet: 'm²', pris: 25 },
      { tekst: 'Rens av takrenner og nedløp', antall: r, enhet: 'm', pris: 60 },
      ...extra,
      { tekst: 'Oppstart og rigg, inkl. sikring', antall: 1, enhet: 'stk', pris: 1500 },
    ];
    return [
      mk(12, 'utkast', 1,
        { type: 'privat', navn: 'Kari Nordmann', adresse: 'Fyrlyktveien 7', postnr: '5411', sted: 'Stord', telefon: '900 00 001', epost: 'kari.nordmann@eksempel.no' },
        { adresse: 'Fyrlyktveien 7, 5411 Stord', areal: 168.4, grunnflate: 146.0, vinkel: 30, maksVinkel: 30, takrenner: 28.6, taktype: 'Saltak', fallhoyde: 3.1, monehoyde: 7.4, flater: flater2(168.4, 30, ['SV', 'NØ']) },
        std(168.4, 28.6)),
      mk(11, 'sendt', 4,
        { type: 'privat', navn: 'Ola Nordmann', adresse: 'Ankerveien 15', postnr: '5454', sted: 'Sæbøvik', telefon: '900 00 002', epost: 'ola.nordmann@eksempel.no' },
        { adresse: 'Ankerveien 15, 5454 Sæbøvik', areal: 212.7, grunnflate: 192.3, vinkel: 25, maksVinkel: 27, takrenner: 54.2, taktype: 'Valmtak', fallhoyde: 3.0, monehoyde: 6.2, flater: [{ no: 1, dir: 'S', pitch: 25, area: 71 }, { no: 2, dir: 'N', pitch: 25, area: 70 }, { no: 3, dir: 'Ø', pitch: 27, area: 36 }, { no: 4, dir: 'V', pitch: 27, area: 35.7 }] },
        std(212.7, 54.2), { logg: [{ t: d(4), tekst: 'Tilbud opprettet fra takmåling' }, { t: d(3), tekst: 'Sendt på e-post' }] }),
      mk(10, 'akseptert', 9,
        { type: 'bedrift', navn: 'Kaikanten Borettslag', orgnr: '900 000 001', adresse: 'Kaigata 3', postnr: '5401', sted: 'Stord', telefon: '900 00 003', epost: 'styret@kaikanten-eksempel.no' },
        { adresse: 'Kaigata 3, 5401 Stord', areal: 486.9, grunnflate: 452.0, vinkel: 22, maksVinkel: 35, takrenner: 96.4, taktype: 'Vinkeltak / sammensatt (med kilrenner)', fallhoyde: 7.8, monehoyde: 11.9, flater: [{ no: 1, dir: 'SV', pitch: 22, area: 160 }, { no: 2, dir: 'NØ', pitch: 22, area: 158 }, { no: 3, dir: 'SØ', pitch: 35, area: 86 }, { no: 4, dir: 'NV', pitch: 35, area: 82.9 }] },
        std(486.9, 96.4, [{ tekst: 'Tillegg bratt tak (35°)', antall: 1, enhet: 'stk', pris: 3400 }, { tekst: 'Tillegg fallhøyde (7,8 m)', antall: 1, enhet: 'stk', pris: 5400 }]),
        { rabattPct: 5, pristype: 'prisoverslag', utforelse: 'Uke 18 og 19, avhengig av vær. Lift bestilles av oss.', logg: [{ t: d(9), tekst: 'Tilbud opprettet fra takmåling' }, { t: d(8), tekst: 'Sendt på e-post' }, { t: d(2), tekst: 'Akseptert av styreleder' }] }),
      mk(9, 'utfort', 23,
        { type: 'privat', navn: 'Ingrid Hansen', adresse: 'Kapteinsvingen 2', postnr: '5450', sted: 'Sunde i Sunnhordland', telefon: '900 00 004', epost: 'ingrid.hansen@eksempel.no' },
        { adresse: 'Kapteinsvingen 2, 5450 Sunde i Sunnhordland', areal: 134.2, grunnflate: 118.9, vinkel: 27, maksVinkel: 27, takrenner: 24.8, taktype: 'Saltak med ark/kvist', fallhoyde: 2.8, monehoyde: 6.6, flater: flater2(134.2, 27, ['S', 'N']) },
        std(134.2, 24.8), { logg: [{ t: d(23), tekst: 'Tilbud opprettet fra takmåling' }, { t: d(22), tekst: 'Sendt' }, { t: d(18), tekst: 'Akseptert' }, { t: d(6), tekst: 'Utført, ferdigmelding signert' }] }),
      mk(8, 'utfort', 31,
        { type: 'privat', navn: 'Per Olsen', adresse: 'Måkeveien 11', postnr: '5460', sted: 'Husnes', telefon: '900 00 005', epost: 'per.olsen@eksempel.no' },
        { adresse: 'Måkeveien 11, 5460 Husnes', areal: 96.5, grunnflate: 96.1, vinkel: 3, maksVinkel: 3, takrenner: 0, taktype: 'Flatt tak', fallhoyde: 6.1, monehoyde: 6.3, flater: [{ no: 1, dir: 'flatt', pitch: 3, area: 96.5 }] },
        [{ tekst: 'Takvask', antall: 96.5, enhet: 'm²', pris: 45 }, { tekst: 'Mose- og algebehandling', antall: 96.5, enhet: 'm²', pris: 25 }, { tekst: 'Oppstart og rigg, inkl. sikring', antall: 1, enhet: 'stk', pris: 1500 }, { tekst: 'Tillegg fallhøyde (6,1 m)', antall: 1, enhet: 'stk', pris: 1240 }]),
      mk(7, 'tapt', 38,
        { type: 'privat', navn: 'Sigrid Berg', adresse: 'Bølgeveien 4', postnr: '5470', sted: 'Rosendal', telefon: '900 00 006', epost: 'sigrid.berg@eksempel.no' },
        { adresse: 'Bølgeveien 4, 5470 Rosendal', areal: 188.0, grunnflate: 160.2, vinkel: 32, maksVinkel: 32, takrenner: 31.0, taktype: 'Saltak', fallhoyde: 4.2, monehoyde: 8.8, flater: flater2(188, 32, ['SØ', 'NV']) },
        std(188.0, 31.0), { merknader: 'Kunden valgte å vente til neste år.' }),
    ];
  }
  function seedDemoIfEmpty() {
    if (localStorage.getItem(SEEDED)) return false;
    const list = load();
    if (list.length) { localStorage.setItem(SEEDED, '1'); return false; }
    save(demo());
    localStorage.setItem(SEEDED, '1');
    return true;
  }
  function removeDemo() { save(load().filter((o) => !o.demo)); }
  function restoreDemo() { const list = load().filter((o) => !o.demo); save(list.concat(demo())); }

  root.Offers = { load, save, get, upsert, remove, nextNr, fromMeasurement, seedDemoIfEmpty, removeDemo, restoreDemo, STATUS, DEFAULT_FORUT, uid };
})(this);
