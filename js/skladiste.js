// Špilovi se čuvaju u bazi ovog artifakta na claude.ai, u privatnom delu korisnika (data/users/<id>/): vidi ih samo on,
// sa svakog uređaja na kom je prijavljen. Ni vlasnik artifakta ih ne vidi.
// Gost koji ne sme da upisuje u bazu artifakta (pozvan kao Viewer, ili preko linka) čuva sve isto, ali u svom
// browseru (lokalna-baza.js): ne zauzima bazu vlasnika i ostaje samo na tom uređaju.
//
// Špil:     data/users/<id>/<spilId>                 { naziv, predmet, napravljen, izvor }
// Kartice:  data/users/<id>/<spilId>/kartice/<n>     { kartice: { <idKartice>: { r, pitanje, odgovor, ef, … } } }
// Predmeti: data/users/<id>/podesavanja              { predmeti: [naziv…] } (svi ikad uneti, i kad špila više nema)
// Gradivo:  data/users/<id>/gradivo/knjige/<otisak PDF-a>          { ime, sacuvano, brojStrana, usteda, upozorenje, izbaceno, delova }
//           data/users/<id>/gradivo/knjige/<otisak PDF-a>/tekst/<n> { tekst }  (sređen tekst PDF-a, po 100.000 znakova)
// Ispitna:  data/users/<id>/ispitna/skupovi/<id>     { naziv, predmet, dodato, pitanja: [tekst…] }
// Kartice su u dokumentima po 200 (dokument sme najviše 256 KiB), pa ocena kartice upisuje samo nju.
//
// Ova strana je jedini izvor istine dok je otvorena: svaka izmena prvo menja špilove u memoriji, pa se upisuje u bazu,
// i to jedan upis za drugim po dokumentu. Zato pravljenje kartica, učenje, uvoz i izmena ne gaze jedno drugo.
import { novaKartica } from './ucenje.js';
import { lokalnaBaza } from './lokalna-baza.js';

const PO_DOKUMENTU = 200;
let db = null, korisnik = null;
let spilovi = [];   // [{ id, naziv, predmet, napravljen, izvor, kartice: [{ id, deo, r, pitanje, odgovor, ef, razmak, ponavljanja, sledeci }] }]
let zapamceniPredmeti = [];
let gradivo = [];   // [{ id, ime, sacuvano, brojStrana, usteda, upozorenje, izbaceno, delova }], bez teksta
let skupovi = [];   // ispitna pitanja: [{ id, naziv, predmet, dodato, pitanja }]
const PODESAVANJA = 'podesavanja', GRADIVO = 'gradivo', ISPITNA = 'ispitna', PROBA = 'proba';   // u kolekciji špilova; nisu špilovi
const ZNAKOVA_PO_DOKUMENTU = 100000;   // ćirilica je 2 bajta po znaku, pa dokument ostaje ispod 256 KiB

export class GreskaSkladista extends Error {}
const NEMA_MESTA = 'Baza aplikacije je puna. Izvezi i obriši špil koji ti ne treba, pa pokušaj ponovo.';

// Povezivanje sa bazom: 'nalog' (baza artifakta, privatni deo korisnika), 'browser' (gost: baza u ovom browseru)
// ili false (ni jedno ni drugo nije dostupno).
export async function povezi(claude) {
  if (!claude?.use) return false;
  const [d, u] = await Promise.all([claude.use('db'), claude.use('user')]);
  const id = d && u ? await u.id() : null;
  if (id && await smePisati(d, u, id)) { db = d; korisnik = id; return 'nalog'; }
  try { db = await lokalnaBaza(); } catch { return false; }
  korisnik = 'gost';
  return 'browser';
}

// Da li ovaj korisnik sme da upisuje u svoj deo baze artifakta. Platforma to kaže za članove; za goste ne kaže (null),
// pa odlučuje probni upis: gost bez prava pisanja dobija invalid_argument.
async function smePisati(d, u, id) {
  const moze = await u.can?.('data.write');
  if (moze !== null && moze !== undefined) return moze;
  const proba = d.collection(`data/users/${id}`).doc(PROBA);
  try {
    await proba.set({ vreme: Date.now() });
    await proba.delete().catch(() => {});
    return true;
  } catch (e) {
    if (e?.code === 'invalid_argument') return false;
    throw e;
  }
}

const spilRef = id => db.collection(`data/users/${korisnik}`).doc(id);
const podesavanjaRef = () => spilRef(PODESAVANJA);
const knjigaRef = id => spilRef(GRADIVO).collection('knjige').doc(id);
const tekstRef = (id, n) => knjigaRef(id).collection('tekst').doc(String(n));
const skupoviRef = () => spilRef(ISPITNA).collection('skupovi');
const deoRef = (id, n) => spilRef(id).collection('kartice').doc(String(n));

// Jedan upis za drugim po dokumentu (baza traži da se upisi u isti dokument ne preklapaju).
const redovi = new Map();
function upisi(ref, radnja) {
  const posao = (redovi.get(ref.path) || Promise.resolve()).catch(() => {}).then(() => pokusaj(radnja));
  redovi.set(ref.path, posao);
  return posao;
}
async function pokusaj(radnja) {
  try { return await radnja(); }
  catch (e) {
    if (e?.code === 'unavailable') {   // prolazna greška: još jednom posle kratke pauze
      await new Promise(r => setTimeout(r, 500 + Math.random() * 1000));
      try { return await radnja(); } catch (e2) { throw greska(e2); }
    }
    throw greska(e);
  }
}
const greska = e => new GreskaSkladista(e?.code === 'quota_exceeded' ? NEMA_MESTA
  : `Čuvanje nije uspelo (${e?.code || e?.message || e}). Proveri vezu i pokušaj ponovo.`);

// Polja kartice za bazu. br: broj ispitnog pitanja; van: odgovor nije iz gradiva. Nedefinisana se ne upisuju.
const polja = k => Object.fromEntries(Object.entries({
  r: k.r, pitanje: k.pitanje, odgovor: k.odgovor, ef: k.ef, razmak: k.razmak, ponavljanja: k.ponavljanja, sledeci: k.sledeci,
  br: k.br, van: k.van,
}).filter(([, v]) => v !== undefined));

export async function ucitaj() {
  const snimak = await db.collection(`data/users/${korisnik}`).get();
  zapamceniPredmeti = snimak.docs.find(d => d.id === PODESAVANJA)?.data().predmeti || [];
  gradivo = (await spilRef(GRADIVO).collection('knjige').get()).docs.map(d => ({ ...d.data(), id: d.id }))
    .sort((a, b) => b.sacuvano - a.sacuvano);
  skupovi = (await skupoviRef().get()).docs.map(d => ({ ...d.data(), id: d.id })).sort((a, b) => b.dodato - a.dodato);
  spilovi = await Promise.all(snimak.docs.filter(d => ![PODESAVANJA, GRADIVO, ISPITNA, PROBA].includes(d.id)).map(async d => {
    const delovi = await spilRef(d.id).collection('kartice').get();
    const kartice = delovi.docs.flatMap(deo => Object.entries(deo.data().kartice || {})
      .map(([id, k]) => ({ ...k, id, deo: Number(deo.id) })));
    kartice.sort((a, b) => a.r - b.r);
    const { naziv, predmet = '', napravljen, izvor = null } = d.data();
    return { id: d.id, naziv, predmet, napravljen, izvor, kartice };
  }));
  spilovi.sort((a, b) => b.napravljen - a.napravljen);
  return spilovi;
}

export const sviSpilovi = () => spilovi;
export const nadji = id => spilovi.find(s => s.id === id);

// Svi predmeti za predlog: zapamćeni i oni iz špilova, abecedno.
export const predmeti = () => [...new Set([...zapamceniPredmeti, ...spilovi.map(s => s.predmet)].filter(Boolean))]
  .sort((a, b) => a.localeCompare(b, 'sr'));

function zapamtiPredmet(predmet) {
  if (!predmet || zapamceniPredmeti.includes(predmet)) return Promise.resolve();
  zapamceniPredmeti = [...zapamceniPredmeti, predmet];
  const lista = zapamceniPredmeti;
  return upisi(podesavanjaRef(), () => podesavanjaRef().set({ predmeti: lista }));
}

// Novi špil (odmah u memoriji, upis u pozadini). izvor: podaci za nastavak pravljenja iz PDF-a, ili null.
export function napraviSpil(naziv, { predmet = '', izvor = null, id = crypto.randomUUID?.() || String(Date.now()), napravljen = Date.now() } = {}) {
  const spil = { id, naziv, predmet, napravljen, izvor, kartice: [] };
  spilovi.unshift(spil);
  const upis = Promise.all([
    upisi(spilRef(spil.id), () => spilRef(spil.id).set({ naziv, predmet, napravljen: spil.napravljen, izvor })),
    zapamtiPredmet(predmet),
  ]);
  return { spil, upis };
}

export function izmeniPredmet(spil, predmet) {
  if (spil.predmet === predmet) return Promise.resolve();
  spil.predmet = predmet;
  return Promise.all([upisi(spilRef(spil.id), () => spilRef(spil.id).update({ predmet })), zapamtiPredmet(predmet)]);
}

export function izmeniIzvor(spil, izvor) {
  spil.izvor = izvor;
  return upisi(spilRef(spil.id), () => spilRef(spil.id).update({ izvor }));
}

// Dodaje kartice na kraj špila. Vraća obećanje upisa.
export function dodajKartice(spil, nove) {
  const izmene = new Map();   // deo → { idKartice: polja }
  let r = spil.kartice.length ? spil.kartice[spil.kartice.length - 1].r + 1 : 0;
  let deo = spil.kartice.length ? Math.max(...spil.kartice.map(k => k.deo)) : 0;
  let uDelu = spil.kartice.filter(k => k.deo === deo).length;
  const postojeci = new Set(spil.kartice.map(k => k.deo));
  for (const n of nove) {
    if (uDelu >= PO_DOKUMENTU) { deo++; uDelu = 0; }
    const k = { ...n, r: r++, deo };
    spil.kartice.push(k);
    uDelu++;
    if (!izmene.has(deo)) izmene.set(deo, {});
    izmene.get(deo)[k.id] = polja(k);
  }
  return Promise.all([...izmene].map(([n, mapa]) => {
    const ref = deoRef(spil.id, n);
    return upisi(ref, () => postojeci.has(n) ? ref.update({ kartice: mapa }) : ref.set({ kartice: mapa }));
  }));
}

// Upisuje jednu karticu (posle ocene).
export function sacuvajKarticu(spil, kartica) {
  const i = spil.kartice.findIndex(k => k.id === kartica.id);
  if (i < 0) return Promise.resolve();
  const k = { ...kartica, deo: spil.kartice[i].deo, r: spil.kartice[i].r };
  spil.kartice[i] = k;
  const ref = deoRef(spil.id, k.deo);
  return upisi(ref, () => ref.update({ kartice: { [k.id]: polja(k) } }));
}

// Zamenjuje sve kartice špila (izmena spiska): delovi se pišu iznova, višak se briše.
export function zameniKartice(spil, kartice) {
  const stariDelova = new Set(spil.kartice.map(k => k.deo)).size ? Math.max(...spil.kartice.map(k => k.deo)) + 1 : 0;
  spil.kartice = kartice.map((k, i) => ({ ...k, r: i, deo: Math.floor(i / PO_DOKUMENTU) }));
  const delova = Math.ceil(spil.kartice.length / PO_DOKUMENTU);
  const poslovi = [];
  for (let n = 0; n < Math.max(delova, stariDelova); n++) {
    const ref = deoRef(spil.id, n);
    if (n >= delova) { poslovi.push(upisi(ref, () => ref.delete())); continue; }
    const mapa = Object.fromEntries(spil.kartice.filter(k => k.deo === n).map(k => [k.id, polja(k)]));
    poslovi.push(upisi(ref, () => ref.set({ kartice: mapa })));
  }
  return Promise.all(poslovi);
}

// ---------- Ispitna pitanja ----------

export const sviSkupovi = () => skupovi;
export const nadjiSkup = id => skupovi.find(s => s.id === id);

// Novi skup (bez id-a) ili izmena postojećeg. Vraća sačuvan skup.
export async function sacuvajSkup({ id = crypto.randomUUID?.() || String(Date.now()), naziv, predmet = '', pitanja, dodato = Date.now() }) {
  const zapis = { naziv, predmet, dodato, pitanja };
  await Promise.all([upisi(skupoviRef().doc(id), () => skupoviRef().doc(id).set(zapis)), zapamtiPredmet(predmet)]);
  const skup = { ...zapis, id };
  skupovi = [skup, ...skupovi.filter(s => s.id !== id)].sort((a, b) => b.dodato - a.dodato);
  return skup;
}

export function obrisiSkup(id) {
  skupovi = skupovi.filter(s => s.id !== id);
  return upisi(skupoviRef().doc(id), () => skupoviRef().doc(id).delete());
}

// ---------- Gradivo ----------

export const svoGradivo = () => gradivo;

// Čuva sređen tekst PDF-a (isti PDF, isti otisak: zameni se). Tekst se upisuje pre opisa, pa se u spisku pojavljuje
// samo celo sačuvano gradivo.
export async function sacuvajGradivo(id, tekst, opis) {
  const delova = Math.max(1, Math.ceil(tekst.length / ZNAKOVA_PO_DOKUMENTU));
  const { ime, brojStrana, usteda, upozorenje, izbaceno } = opis;
  const zapis = { ime, brojStrana, usteda, upozorenje, izbaceno, sacuvano: Date.now(), delova };
  await Promise.all(Array.from({ length: delova }, (_, n) => {
    const ref = tekstRef(id, n);
    return upisi(ref, () => ref.set({ tekst: tekst.slice(n * ZNAKOVA_PO_DOKUMENTU, (n + 1) * ZNAKOVA_PO_DOKUMENTU) }));
  }));
  await upisi(knjigaRef(id), () => knjigaRef(id).set(zapis));
  gradivo = [{ ...zapis, id }, ...gradivo.filter(g => g.id !== id)];
}

export async function procitajGradivo(id) {
  const g = gradivo.find(x => x.id === id);
  if (!g) throw new GreskaSkladista('Ovo gradivo više ne postoji.');
  try {
    const delovi = await Promise.all(Array.from({ length: g.delova }, (_, n) => tekstRef(id, n).get()));
    if (delovi.some(d => !d.exists)) throw new GreskaSkladista('Tekst ovog gradiva nije ceo. Učitaj PDF ponovo.');
    return delovi.map(d => d.data().tekst).join('');
  } catch (e) { throw e instanceof GreskaSkladista ? e : greska(e); }
}

export function obrisiGradivo(id) {
  const g = gradivo.find(x => x.id === id);
  if (!g) return Promise.resolve();
  gradivo = gradivo.filter(x => x !== g);
  return Promise.all([
    upisi(knjigaRef(id), () => knjigaRef(id).delete()),
    ...Array.from({ length: g.delova }, (_, n) => upisi(tekstRef(id, n), () => tekstRef(id, n).delete())),
  ]);
}

export function obrisiSpil(spil) {
  spilovi = spilovi.filter(s => s !== spil);
  const delova = spil.kartice.length ? Math.max(...spil.kartice.map(k => k.deo)) + 1 : 0;
  return Promise.all([
    ...Array.from({ length: delova }, (_, n) => upisi(deoRef(spil.id, n), () => deoRef(spil.id, n).delete())),
    upisi(spilRef(spil.id), () => spilRef(spil.id).delete()),
  ]);
}

// ---------- Rezervna kopija: sve korisnikovo u jednom JSON-u ----------

const OZNAKA_KOPIJE = 'fles-kartice-rezervna-kopija';

export async function rezervnaKopija() {
  return {
    oznaka: OZNAKA_KOPIJE, verzija: 1, napravljena: Date.now(),
    predmeti: zapamceniPredmeti,
    spilovi: spilovi.map(({ id, naziv, predmet, napravljen, izvor, kartice }) =>
      ({ id, naziv, predmet, napravljen, izvor, kartice: kartice.map(k => ({ id: k.id, ...polja(k) })) })),
    skupovi,
    gradivo: await Promise.all(gradivo.map(async g => ({ ...g, tekst: await procitajGradivo(g.id) }))),
  };
}

// Vraća iz kopije ono čega ovde nema (po id-u); postojeće se ne dira. Vraća koliko je čega vraćeno.
export async function vratiKopiju(kopija) {
  if (kopija?.oznaka !== OZNAKA_KOPIJE) throw new GreskaSkladista('Ovo nije rezervna kopija ove aplikacije.');
  const n = { spilova: 0, gradiva: 0, skupova: 0 };
  for (const p of kopija.predmeti || []) await zapamtiPredmet(p);
  for (const s of kopija.spilovi || []) {
    if (nadji(s.id)) continue;
    const { spil, upis } = napraviSpil(s.naziv, { predmet: s.predmet || '', izvor: s.izvor || null, id: s.id, napravljen: s.napravljen });
    await Promise.all([upis, dodajKartice(spil, [...(s.kartice || [])].sort((a, b) => a.r - b.r))]);
    n.spilova++;
  }
  for (const sk of kopija.skupovi || []) {
    if (nadjiSkup(sk.id)) continue;
    await sacuvajSkup(sk);
    n.skupova++;
  }
  for (const g of kopija.gradivo || []) {
    if (gradivo.some(x => x.id === g.id) || typeof g.tekst !== 'string') continue;
    await sacuvajGradivo(g.id, g.tekst, g);
    n.gradiva++;
  }
  spilovi.sort((a, b) => b.napravljen - a.napravljen);
  return n;
}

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
