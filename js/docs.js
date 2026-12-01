/* Dokumentmaler (bokmål). Bygger på håndverkertjenesteloven og angrerettloven for forbrukeroppdrag.
 * Hver funksjon returnerer en <article class="doc"> (A4) som kan forhåndsvises og skrives ut.
 */
(function (root) {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nf = (v, d = 0) => (isFinite(v) ? Number(v).toLocaleString('nb-NO', { minimumFractionDigits: d, maximumFractionDigits: d }) : '–');
  const kr = (v) => (isFinite(v) ? Math.round(v).toLocaleString('nb-NO') + ' kr' : '–');
  const dato = (d) => (d ? new Date(d).toLocaleDateString('nb-NO', { day: 'numeric', month: 'long', year: 'numeric' }) : '');
  const blank = (w = 160) => `<span class="fill" style="min-width:${w}px"></span>`;
  const VERSJON = 'Versjon 1.0, desember 2026';

  function cfgOf(cfg) {
    return Object.assign({ firma: 'Firmanavn AS', slagord: '', telefon: '', epost: '', orgnr: '', nettside: '', adresse: '', kontaktperson: '', forsikring: '' }, cfg || {});
  }
  function contactLine(c) { return [c.adresse, c.telefon && 'Tlf. ' + c.telefon, c.epost, c.nettside, c.orgnr && 'Org.nr. ' + c.orgnr].filter(Boolean).map(esc).join('<span class="sep"></span>'); }
  function letterhead(c, title, meta) {
    return `<header class="lh"><div><div class="lh-name">${esc(c.firma)}</div><div class="lh-contact">${contactLine(c)}</div></div><div class="lh-right"><div class="lh-title">${esc(title)}</div>${meta ? `<div class="lh-meta">${meta}</div>` : ''}</div></header>`;
  }
  function footer(c, label) { return `<footer class="docfoot"><span>${esc(c.firma)}</span><span>${esc(label)}</span></footer>`; }
  function partyBlock(o) {
    const k = (o && o.kunde) || {};
    return `<div class="party"><div class="plabel">Kunde</div><div class="pname">${esc(k.navn) || blank(220)}</div>${k.type === 'bedrift' && k.orgnr ? `<div>Org.nr. ${esc(k.orgnr)}</div>` : ''}<div>${esc(k.adresse) || blank(220)}</div><div>${esc([k.postnr, k.sted].filter(Boolean).join(' ')) || ''}</div><div>${esc([k.telefon, k.epost].filter(Boolean).join(', '))}</div></div>`;
  }

  /* ---------- beregning ---------- */
  function totals(o) {
    const lines = (o.linjer || []).map((l) => Object.assign({}, l, { sum: (Number(l.antall) || 0) * (Number(l.pris) || 0) }));
    let ex = lines.reduce((s, l) => s + l.sum, 0);
    const rabatt = o.rabattPct ? (ex * o.rabattPct) / 100 : 0;
    ex -= rabatt;
    const mva = (ex * (o.mva == null ? 25 : o.mva)) / 100;
    return { lines, rabatt, ex, mva, inc: ex + mva };
  }

  /* ---------- tilbud ---------- */
  function tilbud(o, cfg) {
    const c = cfgOf(cfg);
    const t = totals(o);
    const obj = o.objekt || {};
    const privat = (o.kunde || {}).type !== 'bedrift';
    const meta = `Nr. ${esc(o.nr)}<br>Dato ${dato(o.dato || o.created)}<br>Gyldig til ${dato(o.gyldigTil)}`;
    const rows = t.lines.map((l) => `<tr><td>${esc(l.tekst)}</td><td class="r">${nf(l.antall, l.enhet === 'm²' || l.enhet === 'm' ? 1 : 0)} ${esc(l.enhet || '')}</td><td class="r">${kr(l.pris)}</td><td class="r">${kr(l.sum)}</td></tr>`).join('');
    const facets = (obj.flater || []).slice(0, 8).map((f) => `<tr><td>${f.no}</td><td>${esc(f.dir)}</td><td class="r">${nf(f.pitch, 0)}°</td><td class="r">${nf(f.area, 1)} m²</td></tr>`).join('');
    const prisTekst = o.pristype === 'prisoverslag'
      ? '<b>Prisoverslag.</b> Arbeidet faktureres etter faktisk utført arbeid. Samlet pris kan ikke overstige prisoverslaget med mer enn 15 %.'
      : '<b>Fastpris.</b> Prisen er bindende for arbeidet som er beskrevet i tilbudet. Tilleggsarbeid avtales skriftlig med pris før det utføres.';
    const metode = (o.metode || []).map((m) => `<li>${esc(m)}</li>`).join('');
    const forut = (o.forutsetninger || []).map((m) => `<li>${esc(m)}</li>`).join('');
    return `<article class="doc">
      ${letterhead(c, 'Tilbud', meta)}
      <div class="two">
        ${partyBlock(o)}
        <div class="party"><div class="plabel">Gjelder eiendom</div><div class="pname">${esc(obj.adresse || '')}</div>${obj.link ? `<div class="muted">Takmåling: ${esc(obj.link)}</div>` : ''}</div>
      </div>
      <p>Takk for forespørselen. Vi tilbyr å utføre arbeidet nedenfor på taket ${obj.adresse ? 'på ' + esc(obj.adresse) : ''}${obj.eiendom ? ' (gnr./bnr. ' + esc(obj.eiendom) + ')' : ''}.</p>
      ${obj.deler && obj.deler.length ? `<p class="muted">Målingen omfatter: ${obj.deler.map(esc).join(', ')}.</p>` : ''}
      <div class="roofbox">
        <div><span>Takareal, faktisk flate</span><b>${nf(obj.areal, 0)} m²</b></div>
        <div><span>Takvinkel</span><b>${nf(obj.vinkel, 0)}°</b></div>
        <div><span>Takrenner</span><b>${nf(obj.takrenner, 1)} m</b></div>
        <div><span>Fallhøyde takfot</span><b>${nf(obj.fallhoyde, 1)} m</b></div>
        <div><span>Taktype</span><b class="sm">${esc(obj.taktype || '')}</b></div>
      </div>
      <h3>Pris</h3>
      <table class="dt"><thead><tr><th>Beskrivelse</th><th class="r">Mengde</th><th class="r">Enhetspris</th><th class="r">Sum</th></tr></thead>
        <tbody>${rows}${t.rabatt ? `<tr><td>Rabatt ${nf(o.rabattPct, 0)} %</td><td></td><td></td><td class="r">−${kr(t.rabatt)}</td></tr>` : ''}</tbody>
        <tfoot><tr><td colspan="3">Sum eks. mva</td><td class="r">${kr(t.ex)}</td></tr><tr><td colspan="3">Mva ${nf(o.mva == null ? 25 : o.mva)} %</td><td class="r">${kr(t.mva)}</td></tr><tr class="grand"><td colspan="3">Totalt inkl. mva</td><td class="r">${kr(t.inc)}</td></tr></tfoot>
      </table>
      <p class="note">${prisTekst}</p>
      ${metode ? `<h3>Arbeidsbeskrivelse</h3><ul>${metode}</ul>` : ''}
      ${forut ? `<h3>Forutsetninger</h3><ul>${forut}</ul>` : ''}
      ${o.utforelse ? `<h3>Tidspunkt</h3><p>${esc(o.utforelse)}</p>` : ''}
      ${o.merknader ? `<h3>Merknader</h3><p>${esc(o.merknader)}</p>` : ''}
      ${facets ? `<h3>Takflater</h3><table class="dt mini"><thead><tr><th>Flate</th><th>Fallretning</th><th class="r">Vinkel</th><th class="r">Areal</th></tr></thead><tbody>${facets}</tbody></table>` : ''}
      <h3>Vedlegg</h3>
      <ul><li>Alminnelige vilkår for takvask, mosebehandling og rens av takrenner</li>${privat ? '<li>Opplysninger om angrerett og standard angreskjema</li>' : ''}<li>Aksept av tilbud</li></ul>
      <p>Tilbudet aksepteres ved å signere vedlagte akseptskjema eller ved å svare skriftlig på e-post. Ta gjerne kontakt hvis noe er uklart.</p>
      <div class="sign"><div>Med vennlig hilsen<br><b>${esc(c.firma)}</b>${c.kontaktperson ? '<br>' + esc(c.kontaktperson) : ''}${c.telefon ? '<br>' + esc(c.telefon) : ''}</div></div>
      ${footer(c, 'Tilbud ' + (o.nr || ''))}
    </article>`;
  }

  /* ---------- alminnelige vilkår ---------- */
  function vilkar(cfg) {
    const c = cfgOf(cfg);
    const F = esc(c.firma);
    return `<article class="doc legal">
      ${letterhead(c, 'Alminnelige vilkår', 'Takvask, mosebehandling og rens av takrenner<br>' + VERSJON)}
      <h3>1. Avtalen</h3>
      <p>1.1 Vilkårene gjelder oppdrag som ${F} («vi») utfører for kunden. Avtalen består av, i denne rekkefølgen: skriftlige endringer avtalt etter aksept, tilbudet med aksept, befaringsrapporten og disse vilkårene.</p>
      <p>1.2 Er kunden forbruker, gjelder håndverkertjenesteloven. Ingenting i disse vilkårene begrenser rettigheter forbrukeren har etter loven. Er kunden næringsdrivende, gjelder vilkårene fullt ut.</p>
      <h3>2. Oppdraget</h3>
      <p>2.1 Vi utfører arbeidet fagmessig og ivaretar kundens interesser med tilbørlig omsorg.</p>
      <p>2.2 Oppdraget omfatter det som står i tilbudet. Takareal og lengder er beregnet fra Kartverkets laserdata og kontrolleres ved befaring.</p>
      <p>2.3 Mose- og algebehandling dreper begroingen. Døde rester løsner og vaskes bort av regn over tid, så taket blir ikke nødvendigvis helt rent samme dag som behandlingen.</p>
      <p>2.4 Mener vi at arbeidet ikke vil være til rimelig nytte for kunden, for eksempel fordi taket bør skiftes, sier vi fra før arbeidet starter.</p>
      <h3>3. Kundens plikter</h3>
      <p>3.1 Kunden skal før oppstart opplyse om kjente forhold ved taket: lekkasjer, løse eller skadde takstein og plater, svake partier, solcellepaneler, takvinduer, antenner, tidligere reparasjoner og om taket kan inneholde asbest (for eksempel eternittplater).</p>
      <p>3.2 Kunden sørger for adkomst til eiendommen og tilgang til vann, og flytter biler, hagemøbler og løse gjenstander bort fra området rundt huset.</p>
      <p>3.3 Kunden opplyser om fiskedam, oppsamling av regnvann, brønn eller ømfintlige planter nær takfoten.</p>
      <p>3.4 Skade eller ekstra arbeid som skyldes at kunden ikke har gitt slike opplysninger, er ikke vårt ansvar, så langt loven tillater det.</p>
      <h3>4. Befaring og dokumentasjon</h3>
      <p>4.1 Før arbeidet starter går vi over taket, om mulig sammen med kunden, og fyller ut befaringsrapport med bilder av takflater, takrenner, beslag og skader som finnes fra før.</p>
      <p>4.2 Skader og svakheter som er registrert i befaringsrapporten, er ikke vårt ansvar.</p>
      <p>4.3 Gamle, porøse eller frostskadde takstein og plater kan sprekke selv ved forsiktig ferdsel og skånsom vask. Vi varsler kunden når vi ser slik risiko. Knekker stein eller plater på grunn av slik tilstand uten at vi har vært uaktsomme, skiftes de etter avtale med kunden og mot betaling. Skyldes skaden uaktsomhet fra oss, utbedrer vi den for egen regning.</p>
      <p>4.4 Ved mistanke om asbest stopper vi arbeidet og avtaler videre fremgangsmåte med kunden.</p>
      <h3>5. Utførelse og vær</h3>
      <p>5.1 Arbeidet utføres når vær og føre gjør det forsvarlig. Ved regn, frost, sterk vind eller glatt tak kan vi utsette oppstart. Ny dato avtales så raskt som mulig.</p>
      <p>5.2 Vi sikrer arbeidet etter regelverket for arbeid i høyden.</p>
      <p>5.3 Vi bruker midler beregnet for formålet og følger produsentens anvisninger for dosering, værforhold og beskyttelse av omgivelsene.</p>
      <h3>6. Pris, tilleggsarbeid og betaling</h3>
      <p>6.1 Priser til forbrukere oppgis inkludert mva. Tilbudet angir om prisen er fastpris eller prisoverslag. Et prisoverslag kan ikke overstiges med mer enn 15 %.</p>
      <p>6.2 Tilleggsarbeid avtales skriftlig med pris før det utføres.</p>
      <p>6.3 Betaling skjer mot faktura med 14 dagers betalingsfrist etter at arbeidet er ferdig. Ved for sen betaling løper forsinkelsesrente etter forsinkelsesrenteloven.</p>
      <h3>7. Ansvar og forsikring</h3>
      <p>7.1 Vi har ansvarsforsikring for skade vi påfører kundens eiendom eller andre i forbindelse med oppdraget.${c.forsikring ? ' Forsikringsselskap: ' + esc(c.forsikring) + '.' : ' Forsikringsselskap og polise oppgis på forespørsel.'}</p>
      <p>7.2 Vi svarer for mangler og skade etter håndverkertjenesteloven når kunden er forbruker, og etter alminnelige kontraktsrettslige regler når kunden er næringsdrivende.</p>
      <p>7.3 Vi er ikke ansvarlige for: a) skader og svakheter som fantes før oppstart, jf. punkt 4; b) følger av skjulte feil som ikke kunne oppdages ved fagmessig befaring; c) skade som skyldes uriktige eller mangelfulle opplysninger fra kunden; d) normale virkninger av behandlingen, som at døde mosebelegg løsner over tid, at rester havner i takrenner og nedløp, og at tidligere reparerte flater får en annen farge enn resten av taket; e) lekkasjer som skyldes skader i undertak, beslag eller tekking som fantes fra før.</p>
      <p>7.4 Overfor næringsdrivende er vårt samlede ansvar per oppdrag begrenset til avtalt vederlag eks. mva, og vi svarer ikke for indirekte tap som driftstap eller tapt fortjeneste. Begrensningen gjelder ikke ved grov uaktsomhet eller forsett.</p>
      <p>7.5 Punkt 7.3 og 7.4 gjelder ikke i den grad de ville stride mot ufravikelig lov.</p>
      <h3>8. Reklamasjon</h3>
      <p>8.1 Kunden må reklamere innen rimelig tid etter at en mangel ble eller burde ha blitt oppdaget. For forbrukere gjelder fristene i håndverkertjenesteloven § 22: senest to år etter at oppdraget ble avsluttet, eller fem år når arbeidet er ment å vare vesentlig lenger.</p>
      <p>8.2 Reklamasjon bør sendes skriftlig, gjerne med bilder. Vi har rett til å rette mangler etter lovens regler.</p>
      <p>8.3 Skade som oppdages under eller rett etter arbeidet, meldes straks og noteres helst i ferdigmeldingen.</p>
      <h3>9. Angrerett for forbrukere</h3>
      <p>9.1 Inngås avtalen utenom våre faste forretningslokaler, for eksempel ved befaring hjemme hos kunden, eller ved e-post eller telefon, har forbrukeren 14 dagers angrerett etter angrerettloven. Opplysninger om angreretten og standard angreskjema følger tilbudet.</p>
      <p>9.2 Ønsker kunden at arbeidet starter før angrefristen er ute, må kunden be om det uttrykkelig i akseptskjemaet. Angrer kunden etter oppstart, betaler kunden for den delen av tjenesten som er levert. Angreretten faller bort når tjenesten er levert fullt ut etter slikt samtykke.</p>
      <h3>10. Avbestilling</h3>
      <p>10.1 Forbrukere kan avbestille etter reglene i håndverkertjenesteloven. Vi kan da kreve godtgjøring etter lovens regler.</p>
      <p>10.2 Næringsdrivende som avbestiller senere enn 48 timer før avtalt oppstart, betaler avtalt oppstartskostnad.</p>
      <h3>11. Personvern</h3>
      <p>Vi behandler personopplysninger for å levere tjenesten og oppfylle regnskapsplikten. Se vår personvernerklæring.</p>
      <h3>12. Tvister</h3>
      <p>12.1 Partene skal først prøve å løse uenighet i minnelighet.</p>
      <p>12.2 Forbrukere kan få tvisten behandlet av Forbrukerklageutvalget. For næringsdrivende er vernetinget tingretten der vi har forretningssted.</p>
      ${footer(c, 'Alminnelige vilkår – ' + VERSJON)}
    </article>`;
  }

  /* ---------- angrerett ---------- */
  function angrerett(o, cfg) {
    const c = cfgOf(cfg);
    const to = [c.firma, c.adresse, c.epost, c.telefon && 'tlf. ' + c.telefon].filter(Boolean).map(esc).join(', ');
    return `<article class="doc legal">
      ${letterhead(c, 'Angrerett', o && o.nr ? `Gjelder tilbud nr. ${esc(o.nr)}` : 'Opplysninger og standard angreskjema')}
      <h3>Opplysninger om angrerett</h3>
      <p>Du har rett til å gå fra denne avtalen innen 14 dager uten å oppgi noen grunn for dette.</p>
      <p>Angrefristen utløper 14 dager etter den dagen avtalen inngås.</p>
      <p>For å kunne bruke angreretten må du underrette oss (${to}) på en utvetydig måte om din beslutning om å gå fra avtalen, for eksempel i et brev sendt med post eller e-post. Du kan bruke det vedlagte standard angreskjemaet, men det er ikke obligatorisk.</p>
      <p>For å overholde angrefristen er det tilstrekkelig at du sender meldingen om at du vil bruke angreretten før angrefristen utløper.</p>
      <h3>Virkningene av at angreretten brukes</h3>
      <p>Dersom du går fra denne avtalen, vil vi tilbakebetale alle betalinger vi har mottatt fra deg, uten unødig opphold og under alle omstendigheter senest 14 dager etter den dagen vi mottok melding om at du ville gå fra avtalen. Vi bruker samme betalingsmiddel som du brukte ved den opprinnelige transaksjonen, med mindre du uttrykkelig har avtalt noe annet. Du belastes ikke gebyrer for tilbakebetalingen.</p>
      <p>Dersom du ba om at levering av tjenesten skulle begynne i angrefristen, skal du betale oss et beløp som står i forhold til det som er levert inntil du meldte fra om at du ville bruke angreretten, sammenlignet med hele tjenesten avtalen gjelder.</p>
      <div class="cut">Klipp her eller send som e-post</div>
      <h3>Standard angreskjema</h3>
      <p class="muted">Fyll ut og returner dette skjemaet dersom du ønsker å gå fra avtalen.</p>
      <div class="form">
        <p>Til: ${to}</p>
        <p>Jeg/vi (*) underretter herved om at jeg/vi (*) ønsker å gå fra min/vår (*) avtale om kjøp av følgende tjenester (*):</p>
        <p class="line">${o && o.nr ? esc('Takarbeid etter tilbud nr. ' + o.nr + (o.objekt && o.objekt.adresse ? ', ' + o.objekt.adresse : '')) : ''}</p>
        <p>Bestilt den (*) / mottatt den (*): ${blank(180)}</p>
        <p>Forbrukerens/forbrukernes navn: ${blank(260)}</p>
        <p>Forbrukerens/forbrukernes adresse: ${blank(250)}</p>
        <p>Forbrukerens/forbrukernes underskrift (bare dersom skjemaet sendes på papir): ${blank(200)}</p>
        <p>Dato: ${blank(140)}</p>
        <p class="muted">(*) Stryk det som ikke passer.</p>
      </div>
      ${footer(c, 'Angrerett etter angrerettloven')}
    </article>`;
  }

  /* ---------- aksept ---------- */
  function aksept(o, cfg) {
    const c = cfgOf(cfg);
    const t = o ? totals(o) : null;
    const privat = !o || (o.kunde || {}).type !== 'bedrift';
    return `<article class="doc legal">
      ${letterhead(c, 'Aksept av tilbud', o && o.nr ? `Tilbud nr. ${esc(o.nr)}` : '')}
      ${o ? partyBlock(o) : ''}
      <p>Jeg aksepterer tilbud nr. ${o && o.nr ? esc(o.nr) : blank(100)} fra ${esc(c.firma)}${o && o.objekt && o.objekt.adresse ? ' om takarbeid på ' + esc(o.objekt.adresse) : ''}${t ? ', samlet ' + kr(t.inc) + ' inkl. mva (' + (o.pristype === 'prisoverslag' ? 'prisoverslag' : 'fastpris') + ')' : ''}.</p>
      <p>Jeg har mottatt og godtar Alminnelige vilkår for takvask, mosebehandling og rens av takrenner (${VERSJON}).</p>
      ${privat ? `<h3>Oppstart og angrerett (forbrukere)</h3>
      <p class="check"><span class="box"></span>Jeg ber om at arbeidet starter før angrefristen på 14 dager er ute. Jeg er kjent med at jeg må betale for det som er levert dersom jeg angrer, og at angreretten faller bort når tjenesten er levert fullt ut.</p>
      <p class="check"><span class="box"></span>Arbeidet skal ikke starte før angrefristen er ute.</p>
      <p class="check"><span class="box"></span>Jeg har mottatt opplysninger om angrerett og standard angreskjema.</p>` : ''}
      <h3>Opplysninger om taket</h3>
      <p class="check"><span class="box"></span>Jeg kjenner ikke til skader, lekkasjer eller asbest i taket.</p>
      <p class="check"><span class="box"></span>Jeg kjenner til følgende forhold: ${blank(260)}</p>
      <div class="sigrow"><div><div class="sigline"></div>Sted og dato</div><div><div class="sigline"></div>Kundens underskrift</div></div>
      <div class="sigrow"><div><div class="sigline"></div>Navn med blokkbokstaver</div><div><div class="sigline"></div>For ${esc(c.firma)}</div></div>
      ${footer(c, 'Aksept av tilbud')}
    </article>`;
  }

  /* ---------- befaringsrapport ---------- */
  function befaring(o, cfg) {
    const c = cfgOf(cfg);
    const obj = (o && o.objekt) || {};
    const chk = (t) => `<tr><td>${t}</td><td class="c"><span class="box"></span></td><td class="c"><span class="box"></span></td><td class="note-cell"></td></tr>`;
    return `<article class="doc legal">
      ${letterhead(c, 'Befaringsrapport', 'Tilstand før oppstart' + (o && o.nr ? `<br>Tilbud nr. ${esc(o.nr)}` : ''))}
      <div class="two">
        ${o ? partyBlock(o) : `<div class="party"><div class="plabel">Kunde</div><div>${blank(220)}</div><div>${blank(220)}</div></div>`}
        <div class="party"><div class="plabel">Eiendom</div><div class="pname">${esc(obj.adresse || '') || blank(220)}</div><div>Dato for befaring: ${blank(120)}</div><div>Utført av: ${blank(150)}</div></div>
      </div>
      <div class="roofbox">
        <div><span>Takareal (målt)</span><b>${obj.areal ? nf(obj.areal, 0) + ' m²' : '–'}</b></div>
        <div><span>Takvinkel</span><b>${obj.vinkel ? nf(obj.vinkel, 0) + '°' : '–'}</b></div>
        <div><span>Takrenner</span><b>${obj.takrenner ? nf(obj.takrenner, 1) + ' m' : '–'}</b></div>
        <div><span>Fallhøyde takfot</span><b>${obj.fallhoyde ? nf(obj.fallhoyde, 1) + ' m' : '–'}</b></div>
      </div>
      <p>Tekking: <span class="opt"><span class="box"></span>Betongstein</span><span class="opt"><span class="box"></span>Teglstein</span><span class="opt"><span class="box"></span>Stålplater</span><span class="opt"><span class="box"></span>Shingel</span><span class="opt"><span class="box"></span>Eternitt/fiberplater</span><span class="opt"><span class="box"></span>Annet ${blank(70)}</span></p>
      <p>Omtrentlig alder på taket: ${blank(80)} år. Begroing: <span class="opt"><span class="box"></span>Lite</span><span class="opt"><span class="box"></span>Middels</span><span class="opt"><span class="box"></span>Mye</span></p>
      <table class="dt check"><thead><tr><th>Kontrollpunkt</th><th class="c">OK</th><th class="c">Avvik</th><th>Merknad / bilde nr.</th></tr></thead><tbody>
        ${chk('Takstein / plater: sprukne, løse eller manglende')}
        ${chk('Porøse eller frostskadde stein')}
        ${chk('Mønestein og gradstein')}
        ${chk('Beslag rundt pipe, takvinduer og gjennomføringer')}
        ${chk('Vindskier og vannbord')}
        ${chk('Takrenner og nedløp: lekkasje, rust, fall, festing')}
        ${chk('Snøfangere, takstige og sikringspunkter')}
        ${chk('Solcellepaneler, antenner, annet utstyr på taket')}
        ${chk('Tegn til lekkasje (fra kunden eller synlig)')}
        ${chk('Mulig asbest (eternitt e.l.) – stopp og avklar')}
        ${chk('Adkomst for stige/lift, plass rundt huset')}
        ${chk('Vann tilgjengelig')}
        ${chk('Planter, dam, brønn eller regnvannsoppsamling nær takfot')}
        ${chk('Biler og løse gjenstander flyttet')}
      </tbody></table>
      <h3>Bilder tatt før oppstart</h3>
      <table class="dt photos"><thead><tr><th style="width:70px">Bilde nr.</th><th>Motiv</th><th>Merknad</th></tr></thead><tbody>${'<tr><td></td><td></td><td></td></tr>'.repeat(6)}</tbody></table>
      <h3>Kundens merknader</h3>
      <div class="box-lines"></div>
      <p class="small">Kunden bekrefter at rapporten gir et riktig bilde av takets tilstand før oppstart. Skader registrert her fantes før arbeidet startet. Signaturen begrenser ikke kundens rettigheter etter loven.</p>
      <div class="sigrow"><div><div class="sigline"></div>Kundens underskrift</div><div><div class="sigline"></div>For ${esc(c.firma)}</div></div>
      ${footer(c, 'Befaringsrapport')}
    </article>`;
  }

  /* ---------- ferdigmelding ---------- */
  function ferdigmelding(o, cfg) {
    const c = cfgOf(cfg);
    const obj = (o && o.objekt) || {};
    const svc = (o && o.linjer ? o.linjer.filter((l) => /vask|mose|renne/i.test(l.tekst)).map((l) => l.tekst) : []);
    return `<article class="doc legal">
      ${letterhead(c, 'Ferdigmelding', 'Overlevering av utført arbeid' + (o && o.nr ? `<br>Tilbud nr. ${esc(o.nr)}` : ''))}
      <div class="two">
        ${o ? partyBlock(o) : `<div class="party"><div class="plabel">Kunde</div><div>${blank(220)}</div></div>`}
        <div class="party"><div class="plabel">Eiendom</div><div class="pname">${esc(obj.adresse || '') || blank(220)}</div><div>Arbeidet ble avsluttet: ${blank(120)}</div></div>
      </div>
      <h3>Utført arbeid</h3>
      ${svc.length ? `<ul>${svc.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>` : '<div class="box-lines short"></div>'}
      <p>Middel brukt: ${blank(200)} Mengde: ${blank(70)} liter</p>
      <h3>Gjennomgang</h3>
      <p class="check"><span class="box"></span>Kunden har fått mulighet til å se over arbeidet og bilder fra taket.</p>
      <p class="check"><span class="box"></span>Ingen nye skader er registrert utover det som står i befaringsrapporten.</p>
      <p class="check"><span class="box"></span>Følgende er registrert (beskriv, legg ved bilder):</p>
      <div class="box-lines"></div>
      <h3>Råd etter behandling</h3>
      <ul><li>Døde mose- og algerester løsner gradvis og vaskes bort av regn. Unngå høytrykksspyling av taket den første tiden.</li><li>Takrenner og nedløp bør sjekkes etter de første kraftige regnskyllene, når rester har skylt ned.</li></ul>
      <p class="small">Signaturen bekrefter overlevering. Den begrenser ikke kundens rett til å reklamere etter loven.</p>
      <div class="sigrow"><div><div class="sigline"></div>Sted og dato</div><div><div class="sigline"></div>Kundens underskrift</div></div>
      <div class="sigrow"><div><div class="sigline"></div>Navn med blokkbokstaver</div><div><div class="sigline"></div>For ${esc(c.firma)}</div></div>
      ${footer(c, 'Ferdigmelding')}
    </article>`;
  }

  /* ---------- personvern ---------- */
  function personvern(cfg) {
    const c = cfgOf(cfg);
    return `<article class="doc legal">
      ${letterhead(c, 'Personvernerklæring', VERSJON)}
      <p>${esc(c.firma)} er behandlingsansvarlig for personopplysningene vi samler inn om kunder og interessenter.</p>
      <h3>Hvilke opplysninger</h3>
      <p>Navn, adresse, telefonnummer, e-post, eiendommens adresse, mål og bilder av taket, tilbud, avtaler og fakturaer.</p>
      <h3>Formål og grunnlag</h3>
      <p>Vi bruker opplysningene til å gi tilbud, utføre og dokumentere oppdraget, fakturere og håndtere reklamasjoner. Grunnlaget er avtalen med deg og vår plikt til å føre regnskap. Bilder av taket brukes til dokumentasjon og publiseres ikke uten samtykke.</p>
      <h3>Lagring</h3>
      <p>Tilbud som ikke blir akseptert, slettes etter 12 måneder. Avtaler, bilder og fakturaer lagres så lenge reklamasjonsfristen løper og bokføringsreglene krever.</p>
      <h3>Deling</h3>
      <p>Vi deler opplysninger med regnskapsfører og forsikringsselskap når det er nødvendig. Vi selger ikke opplysninger.</p>
      <h3>Dine rettigheter</h3>
      <p>Du kan be om innsyn, retting og sletting, og protestere mot behandlingen. Kontakt oss på ${esc(c.epost || c.telefon || 'kontaktinformasjonen over')}. Du kan klage til Datatilsynet.</p>
      <h3>Kartdata</h3>
      <p>Takmålingen bruker åpne data fra Kartverket og OpenStreetMap. Søk i appen sendes til disse tjenestene uten navn eller kontaktinformasjon.</p>
      ${footer(c, 'Personvernerklæring')}
    </article>`;
  }

  const LIST = [
    { key: 'tilbud', title: 'Tilbud', desc: 'Pristilbud med takmål, pris og vilkår', needsOffer: true },
    { key: 'vilkar', title: 'Alminnelige vilkår', desc: 'Ansvar, kundens plikter, reklamasjon, angrerett og tvister' },
    { key: 'angrerett', title: 'Angrerett og angreskjema', desc: 'Påkrevd ved avtaler med forbruker inngått hjemme hos kunden eller på e-post/telefon', consumer: true },
    { key: 'aksept', title: 'Aksept av tilbud', desc: 'Kundens signatur, valg om oppstart før angrefristen er ute' },
    { key: 'befaring', title: 'Befaringsrapport', desc: 'Takets tilstand og bilder før oppstart – deres viktigste beskyttelse' },
    { key: 'ferdigmelding', title: 'Ferdigmelding', desc: 'Overlevering, kundens gjennomgang og merknader' },
    { key: 'personvern', title: 'Personvernerklæring', desc: 'Hvordan kundeopplysninger behandles' },
  ];
  function render(key, o, cfg) {
    switch (key) {
      case 'tilbud': return o ? tilbud(o, cfg) : '';
      case 'vilkar': return vilkar(cfg);
      case 'angrerett': return angrerett(o, cfg);
      case 'aksept': return aksept(o, cfg);
      case 'befaring': return befaring(o, cfg);
      case 'ferdigmelding': return ferdigmelding(o, cfg);
      case 'personvern': return personvern(cfg);
      default: return '';
    }
  }

  root.Docs = { LIST, render, totals, VERSJON };
})(this);
