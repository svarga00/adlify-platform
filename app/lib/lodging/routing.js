// ============================================================================
// DANUBRA — hľadanie ubytovania: cesta z ubytovaní na stavbu (matica)
// ============================================================================
// Vzdialenosť po ceste (km) a čas autom (min) zo všetkých ubytovaní na stavbu
// jedným volaním. Poskytovateľ je schovaný za rozhraním:
//
//   RoutingProvider { id, max, async matrix(site, points) → [{ km, minutes } | null] }
//
//   osrm  verejný OSRM (router.project-osrm.org), bez kľúča — predvolený,
//         kým nie je kľúč
//   ors   OpenRouteService, keď je na serveri ORS_API_KEY
//
// Kľúč je len v premennej prostredia na serveri, nikdy v prehliadači.
// Čisté funkcie (adresa dotazu, čítanie odpovede) sú tu kvôli testom; sieť
// dodá volajúci (`fetch`).
//
// Testy: node app/lib/lodging/routing.test.js
// ============================================================================
(function () {
  const OSRM = 'https://router.project-osrm.org/table/v1/driving';
  const ORS = 'https://api.openrouteservice.org/v2/matrix/driving-car';
  const ok = (p) => p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng))
    && Math.abs(Number(p.lat)) <= 90 && Math.abs(Number(p.lng)) <= 180 && !(Number(p.lat) === 0 && Number(p.lng) === 0);
  const c6 = (n) => Number(n).toFixed(6);

  /** Adresa dotazu na OSRM: stavba je bod 0 (cieľ), ubytovania 1…n (štarty). */
  function osrmUrl(site, points) {
    const coords = [site, ...points].map(p => `${c6(p.lng)},${c6(p.lat)}`).join(';');
    const src = points.map((_, i) => i + 1).join(';');
    return `${OSRM}/${coords}?sources=${src}&destinations=0&annotations=distance,duration`;
  }
  const cell = (m, i) => (Array.isArray(m) && Array.isArray(m[i]) ? m[i][0] : null);
  /** Metre a sekundy → { km, minutes }; nedosiahnuteľné miesto = null. */
  function pair(meters, seconds) {
    if (meters == null || seconds == null || !Number.isFinite(Number(meters)) || !Number.isFinite(Number(seconds))) return null;
    return { km: Math.round(Number(meters) / 100) / 10, minutes: Math.round(Number(seconds) / 60) };
  }
  function pickOsrm(json, n) {
    if (!json || json.code !== 'Ok') return null;
    return Array.from({ length: n }, (_, i) => pair(cell(json.distances, i), cell(json.durations, i)));
  }

  /** Telo dotazu na OpenRouteService (súradnice sú [lng, lat]). */
  function orsBody(site, points) {
    return { locations: [site, ...points].map(p => [Number(c6(p.lng)), Number(c6(p.lat))]),
      sources: points.map((_, i) => i + 1), destinations: [0], metrics: ['distance', 'duration'], units: 'm' };
  }
  function pickOrs(json, n) {
    if (!json || !Array.isArray(json.durations)) return null;
    return Array.from({ length: n }, (_, i) => pair(cell(json.distances, i), cell(json.durations, i)));
  }

  /**
   * Poskytovateľ podľa prostredia.
   * @param {Object} o { env (process.env), fetch, userAgent, timeoutMs }
   * @returns {{ id, max, matrix(site, points) }}  matrix vráti pole rovnako dlhé
   *   ako `points`; bod bez súradníc alebo bez cesty je null. Pri výpadku služby
   *   vyhodí chybu — volajúci ju zapíše a výsledky ostanú bez vzdialenosti.
   */
  function provider({ env = {}, fetch: f, userAgent = 'DANUBRA-Hub/1.0', timeoutMs = 20000 } = {}) {
    const key = String(env.ORS_API_KEY || '').trim();
    const id = key ? 'ors' : 'osrm';
    const max = key ? 50 : 90;       // koľko ubytovaní na jedno volanie
    async function call(site, pts) {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const stop = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
      try {
        const res = key
          ? await f(ORS, { method: 'POST', signal: ctrl && ctrl.signal, headers: { Authorization: key, 'Content-Type': 'application/json', 'User-Agent': userAgent },
            body: JSON.stringify(orsBody(site, pts)) })
          : await f(osrmUrl(site, pts), { signal: ctrl && ctrl.signal, headers: { 'User-Agent': userAgent } });
        if (!res.ok) throw new Error(`Služba na trasy neodpovedala (${res.status})`);
        const out = (key ? pickOrs : pickOsrm)(await res.json(), pts.length);
        if (!out) throw new Error('Služba na trasy vrátila nečitateľnú odpoveď');
        return out;
      } catch (e) {
        throw new Error(e && e.name === 'AbortError' ? 'Služba na trasy neodpovedala včas' : (e && e.message) || 'Trasy sa nepodarilo vypočítať');
      } finally { if (stop) clearTimeout(stop); }
    }
    async function matrix(site, points) {
      const out = (points || []).map(() => null);
      if (!ok(site)) return out;
      const idx = (points || []).map((p, i) => (ok(p) ? i : -1)).filter(i => i >= 0);
      for (let at = 0; at < idx.length; at += max) {
        const part = idx.slice(at, at + max);
        const r = await call(site, part.map(i => points[i]));
        part.forEach((i, k) => { out[i] = r[k] || null; });
      }
      return out;
    }
    return { id, max, matrix };
  }

  const API = { OSRM, ORS, osrmUrl, pickOsrm, orsBody, pickOrs, pair, provider, ok };
  if (typeof window !== 'undefined') window.DanubraLodgingRouting = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
