// Špilovi se čuvaju samo u ovom browseru (localStorage). Ništa ne ide na server; Claude vidi samo tekst koji mu se pošalje.
import { novaKartica } from './ucenje.js';

// Svi GitHub Pages sajtovi istog naloga (tomicaz.github.io/…) dele isti localStorage, pa imena počinju sa „fk-“
// da se ne sudare sa drugim aplikacijama. Tema i veličina slova su namerno zajedničke (tema.js).
export const K = { spilovi: 'fk-spilovi', kljuc: 'fk-kljuc', model: 'fk-model' };

// Stara imena (pre „fk-“): prenose se jednom. Ključ i model samo ako zaista izgledaju kao naši, da se ne preuzme tuđe.
export function prenesiStaraImena(jeModel) {
  const prenesi = (staro, novo, nase) => {
    try {
      const v = localStorage.getItem(staro);
      if (v === null || !nase(v)) return;
      if (localStorage.getItem(novo) === null) localStorage.setItem(novo, v);
      localStorage.removeItem(staro);
    } catch { /* privatni režim */ }
  };
  prenesi('spilovi-v1', K.spilovi, () => true);
  prenesi('kljuc', K.kljuc, v => v.startsWith('sk-ant-'));
  prenesi('model', K.model, jeModel);
  try {
    const v = sessionStorage.getItem('kljuc');
    if (v?.startsWith('sk-ant-')) { sessionStorage.setItem(K.kljuc, v); sessionStorage.removeItem('kljuc'); }
  } catch { /* privatni režim */ }
}

export function ucitajSpilove() {
  try { return JSON.parse(localStorage.getItem(K.spilovi)) || []; } catch { return []; }
}

export function sacuvajSpilove(spilovi) {
  try { localStorage.setItem(K.spilovi, JSON.stringify(spilovi)); return true; }
  catch { return false; }   // pun prostor (oko 5 MB) ili privatni režim
}

// Svaka izmena polazi od onoga što je u browseru baš sada, pa ne gazi ono što je u međuvremenu sačuvano drugde na strani
// (npr. učenje ili uvoz CSV-a dok Claude pravi kartice). Vraća false ako nije sačuvano (pun prostor).
export function izmeniSpilove(izmena) {
  const spilovi = ucitajSpilove();
  izmena(spilovi);
  return sacuvajSpilove(spilovi);
}

export const noviSpil = naziv => ({ id: crypto.randomUUID?.() || String(Date.now()), naziv, napravljen: Date.now(), kartice: [] });

// ---------- CSV (pitanje;odgovor), kao uvoz u Anki i Quizlet ----------

const polje = s => /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
export const uCsv = kartice => '﻿' + kartice.map(k => `${polje(k.pitanje)};${polje(k.odgovor)}`).join('\r\n') + '\r\n';

// Čita CSV sa ; , ili tabom kao razdvajačem (prepoznaje se po prvom redu); polja pod navodnicima mogu imati nove redove.
export function izCsv(tekst) {
  tekst = tekst.replace(/^﻿/, '');
  const prvi = tekst.split(/\r?\n/, 1)[0];
  const razdvajac = ['\t', ';', ','].find(z => prvi.includes(z)) || ';';
  const redovi = [];
  let red = [], vrednost = '', navodnici = false;
  for (let i = 0; i < tekst.length; i++) {
    const z = tekst[i];
    if (navodnici) {
      if (z === '"' && tekst[i + 1] === '"') { vrednost += '"'; i++; }
      else if (z === '"') navodnici = false;
      else vrednost += z;
    } else if (z === '"' && vrednost === '') navodnici = true;
    else if (z === razdvajac) { red.push(vrednost); vrednost = ''; }
    else if (z === '\n' || z === '\r') {
      if (z === '\r' && tekst[i + 1] === '\n') i++;
      red.push(vrednost); redovi.push(red); red = []; vrednost = '';
    } else vrednost += z;
  }
  if (vrednost !== '' || red.length) { red.push(vrednost); redovi.push(red); }
  return redovi
    .filter(r => r.length >= 2 && r[0].trim() && r[1].trim())
    .map(r => novaKartica(r[0].trim(), r[1].trim()));
}
