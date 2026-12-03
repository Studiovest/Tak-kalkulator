# Tak-kalkulator

Skriv inn en adresse, og få takets **faktiske areal**, **takvinkel**, **himmelretning per flate**, **takrenner, møne, grater og kilrenner i meter**, **fallhøyde** og et **pristilbud** – målt fra Kartverkets laserskanning av Norge.

**Bruk appen:** https://studiovest.github.io/Tak-kalkulator/

Appen kjører helt i nettleseren (PC, nettbrett, mobil). Ingen innlogging, ingen server, ingen kostnad.

---

## Slik bruker du den

1. **Skriv adressen** i søkefeltet og velg riktig treff. Taket måles automatisk.
2. **Velg hva som skal med** under *Bygningsdeler*: hovedtak, tilbygg, garasje/uthus og lave flate deler (terrasse, veranda, carport) vises hver for seg med areal. Kryss av det kunden skal ha gjort – tall, kart, 3D og pris oppdateres med en gang. Grå deler i kartet er ikke med; klikk på dem for å ta dem med.
3. **Feil bygg?** Klikk rett på riktig tak i kartet.
4. **Bygget mangler i kartet?** Trykk *Tegn omriss*, klikk rundt takkanten, og trykk *Mål tegnet tak*.
5. **Priser:** Trykk *Endre priser* og legg inn deres egne priser. De lagres i nettleseren.
6. **Tilbud:** *Skriv ut tilbud* gir en ferdig side med firmahode, kart, mål og pris (velg «Lagre som PDF» for å sende på e-post).
7. **Del lenke:** Lenken åpner nøyaktig samme tak igjen, f.eks. for kollegaen.

## Tilbud og dokumenter

Etter at taket er målt: trykk **Lag tilbud med vilkår og skjemaer**. Tilbudet åpnes i **Tilbud**-portalen (https://studiovest.github.io/Tak-kalkulator/portal.html), ferdig utfylt med takmål og priser.

- **Oversikt:** åpne tilbud, tilbud som venter på svar, vunnet i år, utførte jobber og treffprosent. Filtrer på status og søk på kunde eller adresse.
- **Redigering:** kunde (privat eller bedrift), prislinjer, rabatt, fastpris eller prisoverslag, arbeidsbeskrivelse og forutsetninger. Alt lagres automatisk, og dokumentene oppdateres mens du skriver.
- **Status:** Utkast → Sendt → Akseptert → Utført (eller Tapt), med historikk.
- **Send på e-post** åpner e-postprogrammet med ferdig tekst. Legg ved tilbudspakken som PDF.
- **Skriv ut tilbudspakke** gir tilbud, alminnelige vilkår, angrerett med angreskjema (privatkunder) og akseptskjema i én utskrift. Velg «Lagre som PDF».
- **Demodata:** portalen starter med seks eksempeltilbud. Fjern dem med «Fjern demodata».

Tilbudene lagres i nettleseren på maskinen de lages på. Skal begge bruke samme liste fra hver sin telefon, må portalen kobles til en database (f.eks. Supabase) – si fra, så kan det bygges.

### Dokumentene

| Dokument | Hva det gjør for dere |
|---|---|
| Alminnelige vilkår | Kundens opplysningsplikt, eksisterende skader, gamle takstein, normale virkninger av behandlingen, ansvarsbegrensning for bedriftskunder, reklamasjon, vær, betaling og tvister |
| Befaringsrapport | Dokumenterer takets tilstand med bilder **før** oppstart. Dette er det viktigste vernet mot krav om skader som fantes fra før |
| Angrerett og angreskjema | Påkrevd når avtale med privatkunde inngås hjemme hos kunden eller på e-post/telefon. Mangler skjemaet, forlenges angrefristen med 12 måneder, og dere risikerer å ikke få betalt |
| Aksept av tilbud | Kundens signatur, og uttrykkelig ønske om oppstart før angrefristen er ute |
| Ferdigmelding | Overlevering: kunden har sett over arbeidet, og eventuelle merknader noteres der og da |
| Personvernerklæring | Hvordan kundeopplysninger og bilder behandles |

**Viktig:** Overfor privatkunder gjelder håndverkertjenesteloven, og den kan ikke avtales bort til skade for kunden. Ansvar for skade dere forårsaker ved uaktsomhet kan derfor ikke fraskrives. Vernet ligger i befaringsrapport med bilder, kundens opplysningsplikt, tydelige forutsetninger og **ansvarsforsikring**. Få malene gjennomgått av advokat eller bransjeforening før bruk.

## Gjør den til deres egen

Åpne `js/config.js` (rett i GitHub: trykk på fila → blyant-ikonet), fyll inn firmanavn, telefon, e-post og org.nr., og lagre («Commit changes»). Etter et minutt vises navnet i appen og på alle utskrevne tilbud.

```js
window.TAK_CONFIG = {
  firma: 'Firmanavn AS',
  slagord: 'Takvask, mosebehandling og takrenner',
  telefon: '+47 900 00 000',
  epost: 'post@firma.no',
  orgnr: '999 999 999',
  nettside: 'www.firma.no',
  adresse: 'Sjøgata 1, 5400 Stord',
  kontaktperson: 'Navn Navnesen',
  forsikring: 'Forsikringsselskap, polise 123456',
  tilbudGyldigDager: 30,
};
```

## Hva som måles

| Mål | Forklaring |
|---|---|
| Takareal (faktisk) | Den skrå takflaten, inkludert utstikk – det som faktisk vaskes. Med usikkerhet (95 %). |
| Grunnflate | Taket sett rett ovenfra. |
| Takvinkel | Arealvektet vinkel for hovedflatene, og bratteste flate. |
| Per flate | Fallretning (N, NØ, Ø …), vinkel, areal og takrennelengde. |
| Takrenner | Lengden av takfoten (der vannet renner av). |
| Møne, grater, kilrenner | Skjæringslinjer mellom flatene, i reell (skrå) lengde. |
| Fallhøyde | Høyde fra bakken til takfoten – avgjør sikringskrav. |
| Nordvendt areal | Flater som vender mot NV–N–NØ (mer skygge og fukt). |

## Hvordan det regnes ut

1. **Adresse → koordinat:** Kartverkets Adresse-API.
2. **Eiendomsgrense:** Kartverkets Eiendom-API (matrikkelen) gir tomtegrensen for adressen (gul stiplet linje i kartet). Bare tak på eiendommen måles. Går bare takutstikket over grensen, måles hele taket.
3. **Tomannsbolig og rekkehus:** Eiendomsgrenser følger sjelden skilleveggen nøyaktig, så taket deles ved den mest sannsynlige skillelinjen (rosa prikket linje):
   - Har de to boligene hver sine takflater, deles taket der flatene møtes.
   - Er taket gjennomgående, brukes en rett linje vinkelrett på mønet. Ligger grensen innen 2 m fra midten av bygget, legges linjen midt i bygget.
   - Ellers brukes eiendomsgrensen, rettet inn etter bygget.
   - Står flere adresser på samme tak, deles det midt mellom adressepunktene.
   
   Den andre boligens del vises som egen del: kryss av for å ta med hele bygget. Er begge boligene på samme eiendom, er hele taket med som standard.
4. **Bygningsomriss:** OpenStreetMap (Overpass API), når det finnes. Brukes bare til å finne hovedbygget; selve takkanten måles i laserdata, slik at utstikk kommer med.
5. **Laserdata:** Kartverkets Høydedata – digital overflatemodell (DOM) i **0,25 m oppløsning** (reserve: 1 m), og terrengmodell (DTM) 1 m for bakkenivå.
6. **Takflater:** For hver 25 × 25 cm-celle tilpasses et lokalt plan i to skalaer. Celler med lik normalvektor vokser sammen til takflater (regionvekst), med etterfølgende oppløsning av smale mellomflater langs møner, sammenslåing av koplanare flater og ny tilpasning med minste kvadraters metode på flatens indre celler.
7. **Bygningsdeler:** Flater som møtes i møne, grat eller kilrenne hører til samme del. Et høydesprang (vegg mellom nivåer) skiller deler. Der planene ikke krysser hverandre mellom flatene, men det ene taket ligger over det andre på begge sider, er det et sprang (to møner i ulik høyde, eller et tak som går ut over et annet). Et skrått tak som drenerer ned mot en flat flate regnes som sprang, så en terrasse under takfoten blir egen del. Lave flate deler inntil huset og frittstående bygg er ikke med som standard.
   - **Trær inntil taket:** Tak har rette kanter, skarpt fall ved takkanten og jevn flate; trær og busker har ru flate, ujevnt omriss, kanter som skrår gradvis og tilfeldig retning. Mindre flater som oppfører seg som vegetasjon skilles ut som «Trolig tre eller busk» (ikke krysset av). Der en trekrone dekker takkanten, tegnes takkanten rett videre ut fra de synlige delene (takfoten følger alltid flatens strøk), og taket under kronen innenfor den rette kanten legges til som anslag.
   - **Tak over tak:** Der et høyere tak går ut over et lavere tak i samme bygg, fortsetter det lave taket inn under utstikket. Den stripen ses ikke i laserdata. Den legges til som et anslag (50 cm ved takfot, 40 cm ved gavl, ± 15 cm) og vises under *Bygningsdeler* og *Kvalitet*.
8. **Takkant:** Plasseres med subpiksel-presisjon der høyden faller til halvparten av takets lokale høyde over bakken (konturlinje, «marching squares»).
9. **Areal per flate:** projisert areal ÷ cos(takvinkel). Retning korrigeres for meridiankonvergens (UTM → sann nord).
10. **Kanter og linjer:** Takfot/gavl/toppkant fra flatens fallretning mot takkanten; møne/grat/kilrenne fra skjæringslinjen mellom naboflater.
11. **Rette flater i kartet:** Flatene tegnes som polygoner med rette kanter. Grensen mellom to flater følger den eksakte skjæringslinjen mellom planene (møne, grat, kilrenne). Takkanten deles i strekk etter retning (flatens strøk/fall eller byggets hovedretning), og hvert strekk får én rett linje (minste kvadraters). Små hakk fra hull i laserdata, rekkverk eller trær rettes ut, og hjørnene legges der linjene krysser hverandre. Naboflater deler nøyaktig de samme kantene, så fargen fyller helt ut til linjene uten glipper. Takrenne-, gavl- og mønelengder måles på de samme rette kantene. Arealet beregnes fortsatt fra laserdata (cellene), og tegningen avviker typisk 1–3 % fra det.

### Nøyaktighet

`test/synthetic.test.js` lager kunstige tak med kjent fasit (saltak, valmtak, pulttak, flatt tak, vinkelhus med kilrenner, ark, pipe og tre inntil taket), simulerer laserskanning med punkttetthet 1,5–8 pkt/m² og støy, og kjører hele beregningen:

- Takareal: innenfor ±1,5 % ved normal punkttetthet, og alltid innenfor appens oppgitte usikkerhet.
- Takvinkel: innenfor ±0,5°.

Kjør selv: `node test/synthetic.test.js`

### Begrensninger

- Laserdata er fra siste skanning av området. Nye bygg eller nye tak kan mangle – appen sier fra når laserdata ikke viser noe bygg.
- Trær som henger over taket skjuler taket under. Arealet tas med, men flaten varsles.
- Om en lav del er terrasse, carport eller et ekte tak, avgjøres ut fra høyde og helning. Sjekk listen over bygningsdeler og kryss av riktig.
- Eiendomsgrensene i matrikkelen har varierende nøyaktighet. Små avvik ved tomtegrensen påvirker bare bygg som står helt inntil grensen.
- Takterrasser, glasstak og svært små detaljer (pipe, lufting) måles ikke separat.
- Sikringsgrensene (6° skrått tak, 2,0 m fallhøyde) er hentet fra *Sikring ved arbeid på tak – minimumskrav* (BNL, Fellesforbundet og Arbeidstilsynet). Kontroller alltid på stedet.

## Teknisk

- Ren HTML/CSS/JavaScript, ingen byggesteg. Leaflet og skrifttypen Barlow ligger i repoet.
- Publiseres med GitHub Pages fra `main`-grenen (Settings → Pages → Deploy from a branch → `main` / root).
- Kjør lokalt: `python3 -m http.server` i mappen, åpne http://localhost:8000.

| Fil | Innhold |
|---|---|
| `js/roof-engine.js` | Takanalysen (segmentering, areal, kanter, linjer, usikkerhet) |
| `js/data.js` | Henting av adresser, bygg og laserdata |
| `js/tiff.js` | GeoTIFF-leser for høydedata |
| `js/utm.js` | UTM sone 33 ↔ lengde/bredde (Krüger-serier) |
| `js/instruments.js` | Klinometer og kompassrose |
| `js/view3d.js` | 3D-modell av taket |
| `js/app.js` | Brukergrensesnitt, pris, utskrift |
| `js/config.js` | Firmaprofil |

## Kilder og lisenser

- Høydedata og kart © Kartverket, CC BY 4.0
- Adresser © Kartverket, CC BY 4.0
- Bygninger © OpenStreetMap-bidragsytere, ODbL
- Flyfoto © Esri, Maxar, Earthstar Geographics
- Leaflet (BSD-2), Barlow (SIL Open Font License)
