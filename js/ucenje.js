// Učenje sa ponavljanjem u razmacima, algoritam SM-2 (SuperMemo 2, P. Woźniak, 1987), kakav koristi i Anki.
// Svaka kartica pamti: faktor lakoće (ef), razmak u danima, broj uspešnih ponavljanja zaredom i kad je sledeća.
// Ocene: 1 Opet (nisam znao), 3 Teško, 4 Dobro, 5 Lako.

export const DAN = 24 * 60 * 60 * 1000;
export const OCENE = [
  { ocena: 1, naziv: 'Opet', boja: 'crvena' },
  { ocena: 3, naziv: 'Teško', boja: 'narandzasta' },
  { ocena: 4, naziv: 'Dobro', boja: 'zelena' },
  { ocena: 5, naziv: 'Lako', boja: 'plava' },
];
const OPET_ZA = 10 * 60 * 1000;   // kartica na koju je odgovor bio „Opet“ vraća se za 10 minuta, u istoj sesiji

export const novaKartica = (pitanje, odgovor) => ({
  id: (crypto.randomUUID?.() || String(Date.now() + Math.random())),
  pitanje, odgovor, ef: 2.5, razmak: 0, ponavljanja: 0, sledeci: 0,
});

// Vraća novu karticu (ne menja staru) posle odgovora sa ocenom 1–5.
export function oceni(kartica, ocena, sada = Date.now()) {
  let { ef, razmak, ponavljanja } = kartica;
  if (ocena < 3) {
    ponavljanja = 0;
    razmak = 0;
  } else {
    ponavljanja += 1;
    if (ponavljanja === 1) razmak = ocena === 5 ? 4 : 1;   // lako: nova kartica odmah za 4 dana, kao u Anki-ju
    else {
      razmak = ponavljanja === 2 ? 6 : Math.round(razmak * ef);
      if (ocena === 5) razmak = Math.round(razmak * 1.3);   // lako: 30% duži razmak (Anki „easy bonus“)
    }
    if (ocena === 3) razmak = Math.max(1, Math.round(razmak * 0.8));   // teško: malo kraći razmak nego čist SM-2
  }
  ef = Math.max(1.3, ef + (0.1 - (5 - ocena) * (0.08 + (5 - ocena) * 0.02)));
  const sledeci = razmak === 0 ? sada + OPET_ZA : sada + razmak * DAN;
  return { ...kartica, ef: Math.round(ef * 100) / 100, razmak, ponavljanja, sledeci };
}

export const zaUcenje = (kartice, sada = Date.now()) => kartice.filter(k => k.sledeci <= sada).sort((a, b) => a.sledeci - b.sledeci);

// Red za učenje: dospele kartice, a kad njih nema, one koje dospevaju u narednih 20 minuta (kartice na koje je odgovor
// bio „Opet“). Tako se sesija ne završava dok se i one ne ponove, kao u Anki-ju („learn ahead limit“).
export const UNAPRED = 20 * 60 * 1000;
export function redZaUcenje(kartice, sada = Date.now()) {
  const red = zaUcenje(kartice, sada);
  return red.length ? red : zaUcenje(kartice, sada + UNAPRED);
}

// Tekst za dugme: posle koliko vremena se kartica vraća ako se izabere ta ocena.
export function opisRazmaka(kartica, ocena, sada = Date.now()) {
  const ms = oceni(kartica, ocena, sada).sledeci - sada;
  if (ms < DAN) return `${Math.round(ms / 60000)} min`;
  const dana = Math.round(ms / DAN);
  if (dana < 31) return dana === 1 ? '1 dan' : `${dana} dana`;
  const meseci = Math.round(dana / 30);
  return meseci < 12 ? `${meseci} mes.` : `${Math.round(dana / 365 * 10) / 10} god.`;
}

// Učenje kao niz kartica preko celog ekrana (prevlačenje gore-dole): sledeća kartica u nizu je prva iz reda za učenje
// koja već ne stoji u nizu neocenjena (preskočena ili trenutna). Ocenjena kartica može ponovo doći (npr. posle „Opet“).
export function sledecaUNizu(kartice, uNizu, sada = Date.now()) {
  return redZaUcenje(kartice, sada).find(k => !uNizu.has(k.id)) || null;
}
