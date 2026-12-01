/* UTM sone 33 (EUREF89 / EPSG:25833) <-> geografiske koordinater (EPSG:4258 ~ WGS84).
 * Krüger-serier til 6. orden (Karney 2011) – millimeternøyaktig innenfor Norge.
 */
(function (root) {
  'use strict';
  const a = 6378137.0;
  const f = 1 / 298.257222101; // GRS80
  const k0 = 0.9996;
  const FE = 500000.0;
  const lon0 = (15 * Math.PI) / 180;
  const n = f / (2 - f);
  const n2 = n * n, n3 = n2 * n, n4 = n3 * n, n5 = n4 * n, n6 = n5 * n;
  const A = (a / (1 + n)) * (1 + n2 / 4 + n4 / 64 + n6 / 256);
  const e = Math.sqrt(f * (2 - f));

  const alpha = [
    n / 2 - (2 * n2) / 3 + (5 * n3) / 16 + (41 * n4) / 180 - (127 * n5) / 288 + (7891 * n6) / 37800,
    (13 * n2) / 48 - (3 * n3) / 5 + (557 * n4) / 1440 + (281 * n5) / 630 - (1983433 * n6) / 1935360,
    (61 * n3) / 240 - (103 * n4) / 140 + (15061 * n5) / 26880 + (167603 * n6) / 181440,
    (49561 * n4) / 161280 - (179 * n5) / 168 + (6601661 * n6) / 7257600,
    (34729 * n5) / 80640 - (3418889 * n6) / 1995840,
    (212378941 * n6) / 319334400,
  ];
  const beta = [
    n / 2 - (2 * n2) / 3 + (37 * n3) / 96 - n4 / 360 - (81 * n5) / 512 + (96199 * n6) / 604800,
    n2 / 48 + n3 / 15 - (437 * n4) / 1440 + (46 * n5) / 105 - (1118711 * n6) / 3870720,
    (17 * n3) / 480 - (37 * n4) / 840 - (209 * n5) / 4480 + (5569 * n6) / 90720,
    (4397 * n4) / 161280 - (11 * n5) / 504 - (830251 * n6) / 7257600,
    (4583 * n5) / 161280 - (108847 * n6) / 3991680,
    (20648693 * n6) / 638668800,
  ];
  const delta = [
    2 * n - (2 * n2) / 3 - 2 * n3 + (116 * n4) / 45 + (26 * n5) / 45 - (2854 * n6) / 675,
    (7 * n2) / 3 - (8 * n3) / 5 - (227 * n4) / 45 + (2704 * n5) / 315 + (2323 * n6) / 945,
    (56 * n3) / 15 - (136 * n4) / 35 - (1262 * n5) / 105 + (73814 * n6) / 2835,
    (4279 * n4) / 630 - (332 * n5) / 35 - (399572 * n6) / 14175,
    (4174 * n5) / 315 - (144838 * n6) / 6237,
    (601676 * n6) / 22275,
  ];

  /** lat/lon i grader -> [E, N] i UTM33 */
  function toUTM(lat, lon) {
    const phi = (lat * Math.PI) / 180;
    const lam = (lon * Math.PI) / 180 - lon0;
    const sphi = Math.sin(phi);
    const t = Math.sinh(Math.atanh(sphi) - e * Math.atanh(e * sphi));
    const xiP = Math.atan2(t, Math.cos(lam));
    const etaP = Math.atanh(Math.sin(lam) / Math.sqrt(1 + t * t));
    let xi = xiP, eta = etaP;
    for (let j = 1; j <= 6; j++) {
      xi += alpha[j - 1] * Math.sin(2 * j * xiP) * Math.cosh(2 * j * etaP);
      eta += alpha[j - 1] * Math.cos(2 * j * xiP) * Math.sinh(2 * j * etaP);
    }
    return [FE + k0 * A * eta, k0 * A * xi];
  }

  /** [E, N] i UTM33 -> [lat, lon] i grader */
  function toLatLon(E, N) {
    const xi = N / (k0 * A);
    const eta = (E - FE) / (k0 * A);
    let xiP = xi, etaP = eta;
    for (let j = 1; j <= 6; j++) {
      xiP -= beta[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
      etaP -= beta[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
    }
    const chi = Math.asin(Math.sin(xiP) / Math.cosh(etaP));
    let phi = chi;
    for (let j = 1; j <= 6; j++) phi += delta[j - 1] * Math.sin(2 * j * chi);
    const lam = lon0 + Math.atan2(Math.sinh(etaP), Math.cos(xiP));
    return [(phi * 180) / Math.PI, (lam * 180) / Math.PI];
  }

  /** Meridiankonvergens (grader): sann asimut = grid-asimut + gamma */
  function convergence(lat, lon) {
    const phi = (lat * Math.PI) / 180;
    const dl = (lon * Math.PI) / 180 - lon0;
    return (Math.atan(Math.tan(dl) * Math.sin(phi)) * 180) / Math.PI;
  }

  const UTM = { toUTM, toLatLon, convergence };
  if (typeof module !== 'undefined' && module.exports) module.exports = UTM;
  else root.UTM = UTM;
})(this);
