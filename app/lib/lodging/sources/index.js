// ============================================================================
// DANUBRA — hľadanie ubytovania: konektory zdrojov (server)
// ============================================================================
// Nový zdroj = nový súbor v tomto priečinku s rozhraním
//   { id, label, async search(q, client) → RawListing[] }
// a riadok tu. Zvyšok (limity, cache, normalizácia, vzdialenosti) sa nemení.
// Zapnutý je len zdroj, ktorý má v sources.js `active: true`.
// ============================================================================
const S = require('../sources.js');

const CONNECTORS = {
  osm: require('./osm.js'),
};

/** Konektory pre vybrané zdroje (len zapnuté a napísané). */
function forIds(ids) {
  return S.pick(ids).map(id => CONNECTORS[id]).filter(Boolean);
}

module.exports = { CONNECTORS, forIds };
