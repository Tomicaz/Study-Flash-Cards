// Špilovi se čuvaju samo u ovom browseru (localStorage). Ništa ne ide na server; Claude vidi samo tekst koji mu se pošalje.
import { novaKartica } from './ucenje.js';

const KLJUC = 'spilovi-v1';

export function ucitajSpilove() {
  try { return JSON.parse(localStorage.getItem(KLJUC)) || []; } catch { return []; }
}

export function sacuvajSpilove(spilovi) {
  try { localStorage.setItem(KLJUC, JSON.stringify(spilovi)); return true; }
  catch { return false; }   // pun prostor (oko 5 MB) ili privatni režim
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
