# Tak-kalkulator

Skriv inn en adresse, og få takets **faktiske areal**, **takvinkel**, **himmelretning per flate**, **takrenner, møne, grater og kilrenner i meter**, **fallhøyde** og et **pristilbud** – målt fra Kartverkets laserskanning av Norge.

**Bruk appen:** https://studiovest.github.io/Tak-kalkulator/

Appen kjører helt i nettleseren (PC, nettbrett, mobil). Ingen innlogging, ingen server, ingen kostnad.

---

## Slik bruker du den

1. **Skriv adressen** i søkefeltet og velg riktig treff. Taket måles automatisk.
2. **Feil bygg?** Klikk rett på riktig tak i kartet (garasje, anneks, nabohus).
3. **Bygget mangler i kartet?** Trykk *Tegn omriss*, klikk rundt takkanten, og trykk *Mål tegnet tak*.
4. **Priser:** Trykk *Endre priser* og legg inn deres egne priser. De lagres i nettleseren.
5. **Tilbud:** *Skriv ut tilbud* gir en ferdig side med firmahode, kart, mål og pris (velg «Lagre som PDF» for å sende på e-post).
6. **Del lenke:** Lenken åpner nøyaktig samme tak igjen, f.eks. for kollegaen.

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
2. **Bygningsomriss:** OpenStreetMap (Overpass API). Brukes bare til å finne riktig bygg; selve takkanten måles i laserdata, slik at utstikk kommer med.
3. **Laserdata:** Kartverkets Høydedata – digital overflatemodell (DOM) i **0,25 m oppløsning** (reserve: 1 m), og terrengmodell (DTM) 1 m for bakkenivå.
4. **Takflater:** For hver 25 × 25 cm-celle tilpasses et lokalt plan i to skalaer. Celler med lik normalvektor vokser sammen til takflater (regionvekst), med etterfølgende oppløsning av smale mellomflater langs møner, sammenslåing av koplanare flater og ny tilpasning med minste kvadraters metode på flatens indre celler.
5. **Takkant:** Plasseres med subpiksel-presisjon der høyden faller til halvparten av takets lokale høyde over bakken (konturlinje, «marching squares»).
6. **Areal per flate:** projisert areal ÷ cos(takvinkel). Retning korrigeres for meridiankonvergens (UTM → sann nord).
7. **Kanter og linjer:** Takfot/gavl/toppkant fra flatens fallretning mot takkanten; møne/grat/kilrenne fra skjæringslinjen mellom naboflater.

### Nøyaktighet

`test/synthetic.test.js` lager kunstige tak med kjent fasit (saltak, valmtak, pulttak, flatt tak, vinkelhus med kilrenner, ark, pipe og tre inntil taket), simulerer laserskanning med punkttetthet 1,5–8 pkt/m² og støy, og kjører hele beregningen:

- Takareal: innenfor ±1,5 % ved normal punkttetthet, og alltid innenfor appens oppgitte usikkerhet.
- Takvinkel: innenfor ±0,5°.

Kjør selv: `node test/synthetic.test.js`

### Begrensninger

- Laserdata er fra siste skanning av området. Nye bygg eller nye tak kan mangle – appen sier fra når laserdata ikke viser noe bygg.
- Trær som henger over taket skjuler taket under. Arealet tas med, men flaten varsles.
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
