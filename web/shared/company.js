// ============================================================================
// DANUBRA web — firma (jedno miesto pre oba weby a e-maily z webu)
// ============================================================================
// Názov, sídlo, IČO a register sa na webe opakujú v Impressum, ochrane
// údajov, kontakte, pätičke aj v e-mailoch. Sú tu raz — rovnaké ako
// v appke v Nastavenia → Fakturačné údaje. Pri zmene firmy alebo sídla sa
// mení len tento súbor (a vety o meste v textoch stránok).
// Telefón pre firmy aj pre remeselníkov je jeden: PHONE.
//
// Stráži: web/tests/company.test.js (na webe nesmie ostať stará firma).
// ============================================================================
'use strict';

const COMPANY = Object.freeze({
  name: 'DANUBRA s. r. o.',
  street: 'Ulica Jozefa Adamca 9983/24',
  zip: '917 01',
  city: 'Trnava',
  ico: '57839875',
  dic: '2123321761',
  icdph: 'SK2123321761',
  court: 'Obchodný register Okresného súdu Trnava',
  section: 'Sro',
  file: '64552/T',
  taxDe: '214/633/08265',
});

/** „Ulica Jozefa Adamca 9983/24, 917 01 Trnava" */
const ADDR = `${COMPANY.street}, ${COMPANY.zip} ${COMPANY.city}`;
/** Jediné číslo na oboch weboch a v e-mailoch z webu. */
const PHONE = '+421 910 523 958';
const MAPS = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(ADDR)}`;
const ROUTE = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(ADDR)}`;

module.exports = { COMPANY, ADDR, PHONE, MAPS, ROUTE };
