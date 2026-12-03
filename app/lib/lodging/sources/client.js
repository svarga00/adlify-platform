// ============================================================================
// DANUBRA — hľadanie ubytovania: ohľaduplný klient pre jeden zdroj (server)
// ============================================================================
// Každý konektor dostane vlastného klienta a nesmie sa na portál pýtať inak.
// Klient stráži pravidlá pre všetky zdroje (app/lib/lodging/sources.js):
//
//   * najviac 1 požiadavka za 2 sekundy,
//   * najviac 3 stránky výsledkov a 30 detailov na jedno hľadanie,
//   * predstaví sa (User-Agent s kontaktom), čaká najviac 15 s.
//
// Po vyčerpaní limitu vyhodí LimitError — konektor má skončiť s tým, čo má.
// Testy: node app/lib/lodging/sources/client.test.js
// ============================================================================
const S = require('../sources.js');

const UA = 'DANUBRA-Hub/1.0 (+https://danubra.eu; info@danubra.eu)';

class LimitError extends Error {
  constructor(kind) { super(kind === 'page' ? 'Limit stránok výsledkov je vyčerpaný' : 'Limit detailov je vyčerpaný'); this.name = 'LimitError'; this.kind = kind; }
}

/**
 * @param {Object} o { fetch, limits (S.LIMITS), sleep(ms), now(), userAgent }
 * @returns {{ get(url, { kind: 'page' | 'detail', headers }), post(url, body, opts), used() }}
 */
function create({ fetch: f, limits = S.LIMITS, sleep = (ms) => new Promise(r => setTimeout(r, ms)), now = () => Date.now(), userAgent = UA } = {}) {
  const used = { page: 0, detail: 0 };
  let last = null, chain = Promise.resolve();
  const max = { page: limits.maxPages, detail: limits.maxDetails };

  function request(url, { kind = 'page', method = 'GET', headers = {}, body } = {}) {
    if (!max[kind] && max[kind] !== 0) throw new Error(`Neznámy druh požiadavky: ${kind}`);
    if (used[kind] >= max[kind]) return Promise.reject(new LimitError(kind));
    used[kind]++;
    // Požiadavky idú za sebou, s rozostupom — aj keď ich konektor pustí naraz.
    const run = chain.then(async () => {
      if (last != null) { const wait = limits.minGapMs - (now() - last); if (wait > 0) await sleep(wait); }
      last = now();
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const stop = ctrl ? setTimeout(() => ctrl.abort(), limits.timeoutMs) : null;
      try {
        const res = await f(url, { method, body, signal: ctrl && ctrl.signal, redirect: 'follow',
          headers: { 'User-Agent': userAgent, 'Accept-Language': 'de,en;q=0.7', ...headers } });
        if (!res.ok) throw new Error(`Zdroj odpovedal chybou ${res.status}`);
        return res;
      } catch (e) {
        throw new Error(e && e.name === 'AbortError' ? 'Zdroj neodpovedal včas' : (e && e.message) || 'Zdroj neodpovedal');
      } finally { if (stop) clearTimeout(stop); }
    });
    chain = run.catch(() => {});
    return run;
  }

  return {
    get: (url, o) => request(url, { ...(o || {}), method: 'GET' }),
    post: (url, body, o) => request(url, { ...(o || {}), method: 'POST', body }),
    used: () => ({ ...used }),
  };
}

module.exports = { create, LimitError, UA };
