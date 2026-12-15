// Špilovi se čuvaju u bazi ovog artifakta na claude.ai, u privatnom delu korisnika (data/users/<id>/): vidi ih samo on,
// sa svakog uređaja na kom je prijavljen. Ni vlasnik artifakta ih ne vidi.
// Gost koji ne sme da upisuje u bazu artifakta (pozvan kao Viewer, ili preko linka) čuva sve isto, ali u svom
// browseru (lokalna-baza.js): ne zauzima bazu vlasnika i ostaje samo na tom uređaju. Browser bez IndexedDB-a: u memoriji.
// Pravila baze: van data/users/ piše samo vlasnik; data/users/<id>/ piše svako ko sme da piše (Editor), samo svoj.
//
// Špil:     data/users/<id>/<spilId>                 { naziv, predmet, napravljen, izvor }
//           izvor (špil iz skripte): { skripta: { id, naziv }, grupe: [{ pitanja: [br…] }], delova, gotovo, preskoceno: [br…] };
//           stari špilovi imaju izvor.pdf (iz PDF-a) i izvor.pitanja (iz ispitnih pitanja), ili null (uvoz CSV-a).
// Kartice:  data/users/<id>/<spilId>/kartice/<n>     { kartice: { <idKartice>: { r, pitanje, odgovor, ef, … } } }
// Predmeti: data/users/<id>/podesavanja              { predmeti: [naziv…] } (svi ikad uneti, i kad špila više nema)
// Gradivo:  data/users/<id>/gradivo/knjige/<otisak teksta>          { ime, vrsta: pdf|word, predmet, sacuvano, brojStrana, usteda, upozorenje, izbaceno, delova }
//           data/users/<id>/gradivo/knjige/<otisak PDF-a>/tekst/<n> { tekst }  (sređen tekst PDF-a, po 100.000 znakova)
// Ispitna:  data/users/<id>/ispitna/skupovi/<id>     { naziv, predmet, dodato, pitanja: [tekst…] }
// Skripte:  data/users/<id>/skripte/spisak/<id>      opis skripte za ispit (vidi novaSkripta)
//           …/spisak/<id>/izvodi/<n>                 { beleske: [{ br, beleska }] }  beleške iz n-tog dela gradiva
//           …/spisak/<id>/odgovori/<br>              { ukratko, odgovor, dopuna, slika: { opis, pretraga, url? } | null, van,
//                                                      internet?: { tekst, izvori: [{ naslov, url }] } }  (dopuna iz Claude četa)
//           …/spisak/<id>/slike/<br>                 { podaci: data:image/jpeg…, sirina, visina }  slika koju je dodao korisnik
// Kartice su u dokumentima po 200 (dokument sme najviše 256 KiB), pa ocena kartice upisuje samo nju.
//
// Deljeno: ono što doda VLASNIK aplikacije vide svi kojima je podelio aplikaciju (pravilo baze: deljeno/ čita svako,
// piše samo vlasnik). Ono što dodaju drugi ostaje samo njima.
// deljeno/gradivo/knjige/<id>(/tekst/<n>)    vlasnikovo gradivo (umesto u njegovom privatnom delu)
// deljeno/ispitna/skupovi/<id>               vlasnikova ispitna pitanja
// deljeno/skripte/spisak/<id>(/…)            vlasnikove skripte za ispit
// deljeno/spilovi/spisak/<id>(/kartice/<n>)  ogledalo vlasnikovih špilova BEZ napretka: { naziv, predmet, napravljen,
//                                            delova, pitanja }; gost ga „doda sebi“ i uči sa svojim napretkom.
//
// Ova strana je jedini izvor istine dok je otvorena: svaka izmena prvo menja špilove u memoriji, pa se upisuje u bazu,
// i to jedan upis za drugim po dokumentu. Zato pravljenje kartica, učenje, uvoz i izmena ne gaze jedno drugo.
import { novaKartica } from './ucenje.js';
import { lokalnaBaza, memorijskaBaza } from './lokalna-baza.js';

const PO_DOKUMENTU = 200;
let db = null, korisnik = null;
let spilovi = [];   // [{ id, naziv, predmet, napravljen, izvor, kartice: [{ id, deo, r, pitanje, odgovor, ef, razmak, ponavljanja, sledeci }] }]
let zapamceniPredmeti = [];
let gradivo = [];   // [{ id, ime, predmet, sacuvano, brojStrana, usteda, upozorenje, izbaceno, delova }], bez teksta
let skupovi = [];   // ispitna pitanja: [{ id, naziv, predmet, dodato, pitanja }]
let skripte = [];   // skripte za ispit: opisi, bez odgovora i slika
// Gradivo, skupovi i skripte nose i { deljeno: u deljenom delu baze, moje: korisnik sme da ih menja i briše }.
let zajednicka = null, vlasnik = false;   // baza artifakta (za deljeno) i da li je korisnik vlasnik aplikacije
let deljeniSpilovi = [];   // za ne-vlasnike: vlasnikovi špilovi bez napretka
const PODESAVANJA = 'podesavanja', GRADIVO = 'gradivo', ISPITNA = 'ispitna', SKRIPTE = 'skripte', PROBA = 'proba';   // u kolekciji špilova; nisu špilovi
const ZNAKOVA_PO_DOKUMENTU = 100000;   // ćirilica je 2 bajta po znaku, pa dokument ostaje ispod 256 KiB

export class GreskaSkladista extends Error {}
const NEMA_MESTA = 'Baza aplikacije je puna. Izvezi i obriši špil koji ti ne treba, pa pokušaj ponovo.';

// Povezivanje sa bazom: 'nalog' (baza artifakta, privatni deo korisnika), 'browser' (gost: baza u ovom browseru),
// 'memorija' (gost u browseru koji ne čuva podatke: samo dok je strana otvorena) ili false (nema ni jednog ni drugog).
export async function povezi(claude) {
  if (!claude?.use) return false;
  const [d, u] = await Promise.all([claude.use('db'), claude.use('user')]);
  zajednicka = d;
  vlasnik = !!(d && await u?.isOwner?.());
  const id = d && u ? await u.id() : null;
  if (id && (vlasnik || await smePisati(d, id))) { db = d; korisnik = id; return 'nalog'; }
  korisnik = 'gost';
  try { db = await lokalnaBaza(); return 'browser'; }
  catch { db = memorijskaBaza(); return d ? 'memorija' : false; }
}

// Da li ovaj korisnik sme da upisuje u SVOJ deo baze artifakta (data/users/<id>/). user.can('data.write') to ne kaže:
// on govori o deljenim dokumentima, a njih po pravilu baze piše samo vlasnik. Zato odlučuje probni upis: ko nema pravo
// (Viewer, gost iz druge organizacije) dobija invalid_argument.
async function smePisati(d, id) {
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
const deljenoRef = ime => zajednicka.doc(`deljeno/${ime}`);
const knjigeKol = deljeno => (deljeno ? deljenoRef('gradivo') : spilRef(GRADIVO)).collection('knjige');
const knjigaRef = (id, deljeno) => knjigeKol(deljeno).doc(id);
const tekstRef = (id, n, deljeno) => knjigaRef(id, deljeno).collection('tekst').doc(String(n));
const skupoviKol = deljeno => (deljeno ? deljenoRef('ispitna') : spilRef(ISPITNA)).collection('skupovi');
const skripteKol = deljeno => (deljeno ? deljenoRef('skripte') : spilRef(SKRIPTE)).collection('spisak');
const ogledaloRef = id => deljenoRef('spilovi').collection('spisak').doc(id);
const ogledaloDeoRef = (id, n) => ogledaloRef(id).collection('kartice').doc(String(n));
const deliSe = () => vlasnik && !!zajednicka;   // vlasnikovo ide u deljeni deo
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

const procitajSve = async (kol, dodatno) => (await kol.get()).docs.map(d => ({ ...d.data(), id: d.id, ...dodatno }));

export async function ucitaj() {
  const snimak = await db.collection(`data/users/${korisnik}`).get();
  zapamceniPredmeti = snimak.docs.find(d => d.id === PODESAVANJA)?.data().predmeti || [];
  const privatnoGradivo = await procitajSve(knjigeKol(false), { deljeno: false, moje: true });
  const privatniSkupovi = await procitajSve(skupoviKol(false), { deljeno: false, moje: true });
  const privatneSkripte = await procitajSve(skripteKol(false), { deljeno: false, moje: true });
  let deljenoGradivo = [], deljeniSkupovi = [], deljeneSkripte = [];
  deljeniSpilovi = [];
  if (zajednicka) {
    try {
      deljenoGradivo = await procitajSve(knjigeKol(true), { deljeno: true, moje: vlasnik });
      deljeniSkupovi = await procitajSve(skupoviKol(true), { deljeno: true, moje: vlasnik });
      deljeneSkripte = await procitajSve(skripteKol(true), { deljeno: true, moje: vlasnik });
      if (!vlasnik) deljeniSpilovi = await ucitajOgledala();
    } catch { /* deljeni deo nije dostupan (npr. odjavljen korisnik): radi se bez njega */ }
  }
  gradivo = [...deljenoGradivo, ...privatnoGradivo.filter(g => !deljenoGradivo.some(x => x.id === g.id))]
    .sort((a, b) => b.sacuvano - a.sacuvano);
  skupovi = [...deljeniSkupovi, ...privatniSkupovi.filter(sk => !deljeniSkupovi.some(x => x.id === sk.id))]
    .sort((a, b) => b.dodato - a.dodato);
  skripte = [...deljeneSkripte, ...privatneSkripte].sort((a, b) => b.napravljena - a.napravljena);
  spilovi = await Promise.all(snimak.docs.filter(d => ![PODESAVANJA, GRADIVO, ISPITNA, SKRIPTE, PROBA].includes(d.id)).map(async d => {
    const delovi = await spilRef(d.id).collection('kartice').get();
    const kartice = delovi.docs.flatMap(deo => Object.entries(deo.data().kartice || {})
      .map(([id, k]) => ({ ...k, id, deo: Number(deo.id) })));
    kartice.sort((a, b) => a.r - b.r);
    const { naziv, predmet = '', napravljen, izvor = null } = d.data();
    return { id: d.id, naziv, predmet, napravljen, izvor, kartice };
  }));
  spilovi.sort((a, b) => b.napravljen - a.napravljen);
  if (deliSe()) await uskladiDeljeno();
  return spilovi;
}

// Vlasnik: ono što je pre deljenja bilo u njegovom privatnom delu prelazi u deljeni, a ogledala špilova se usklade.
async function uskladiDeljeno() {
  for (const g of gradivo.filter(g => !g.deljeno)) {
    const tekst = await procitajGradivo(g.id);
    await sacuvajGradivo(g.id, tekst, g);   // vlasniku ide u deljeni deo
    await obrisiGradivoIz({ ...g, deljeno: false });
  }
  for (const sk of skupovi.filter(sk => !sk.deljeno)) {
    await sacuvajSkup(sk);
    await upisi(skupoviKol(false).doc(sk.id), () => skupoviKol(false).doc(sk.id).delete());
  }
  const ogledala = await procitajSve(deljenoRef('spilovi').collection('spisak'));
  for (const s of spilovi) if (s.kartice.length && !ogledala.some(o => o.id === s.id)) zakaziOgledalo(s, 0);
  for (const o of ogledala) if (!nadji(o.id)) await upisiOgledalo({ id: o.id, kartice: [] }, o.delova || 0);
}

// ---------- Ogledala vlasnikovih špilova (za goste) ----------

const zakazana = new Map();
// Posle izmene špila ogledalo se upisuje sa malim zakašnjenjem, jednom za niz izmena (npr. dok Claude pravi kartice).
function zakaziOgledalo(spil, posle = 1500) {
  if (!deliSe()) return;
  clearTimeout(zakazana.get(spil.id));
  zakazana.set(spil.id, setTimeout(() => {
    zakazana.delete(spil.id);
    ogledaloRef(spil.id).get().then(st => upisiOgledalo(spil, st.exists ? st.data().delova || 0 : 0)).catch(() => {});
  }, posle));
}

// Kartice bez napretka, po 200 u dokumentu; obrisan ili prazan špil briše ogledalo.
async function upisiOgledalo(spil, stariDelova) {
  const ziv = nadji(spil.id) && spil.kartice.length;
  const delova = ziv ? Math.ceil(spil.kartice.length / PO_DOKUMENTU) : 0;
  const javno = k => Object.fromEntries(Object.entries({ r: k.r, pitanje: k.pitanje, odgovor: k.odgovor, br: k.br, van: k.van })
    .filter(([, v]) => v !== undefined));
  const poslovi = [];
  for (let n = 0; n < Math.max(delova, stariDelova); n++) {
    const ref = ogledaloDeoRef(spil.id, n);
    if (n >= delova) { poslovi.push(upisi(ref, () => ref.delete())); continue; }
    const mapa = Object.fromEntries(spil.kartice.slice(n * PO_DOKUMENTU, (n + 1) * PO_DOKUMENTU).map(k => [k.id, javno(k)]));
    poslovi.push(upisi(ref, () => ref.set({ kartice: mapa })));
  }
  await Promise.all(poslovi);
  const ref = ogledaloRef(spil.id);
  if (!ziv) { await upisi(ref, () => ref.delete()); return; }
  const p = spil.izvor?.pitanja;
  await upisi(ref, () => ref.set({ naziv: spil.naziv, predmet: spil.predmet, napravljen: spil.napravljen, delova,
    pitanja: p ? { naziv: p.naziv, lista: p.lista, odgovori: p.odgovori || {}, van: p.van || [] } : null }));
}

async function ucitajOgledala() {
  const lista = await procitajSve(deljenoRef('spilovi').collection('spisak'));
  return (await Promise.all(lista.map(async o => {
    const delovi = await procitajSve(ogledaloRef(o.id).collection('kartice'));
    const kartice = delovi.flatMap(d => Object.entries(d.kartice || {}).map(([id, k]) => ({ ...k, id }))).sort((a, b) => a.r - b.r);
    return { ...o, kartice };
  }))).filter(o => o.kartice.length).sort((a, b) => b.napravljen - a.napravljen);
}

export const jeVlasnik = () => deliSe();
export const deljeniSpiskovi = () => deljeniSpilovi;
const idKopije = deljeni => `od-${deljeni.id}`;

// Koliko kartica vlasnikovog špila korisnik još nema (null: nije ga dodao sebi).
export function noveZaMene(deljeni) {
  const s = nadji(idKopije(deljeni));
  if (!s) return null;
  const imam = new Set(s.kartice.map(k => k.id));
  return deljeni.kartice.filter(k => !imam.has(k.id)).length;
}

// Vlasnikov špil → korisnikov, sa njegovim (novim) napretkom; ponovo: dodaju se samo kartice kojih nema. Vraća broj dodatih.
export async function dodajSebi(deljeni) {
  const id = idKopije(deljeni);
  const pitanja = deljeni.pitanja && { ...deljeni.pitanja, pokrivena: Object.keys(deljeni.pitanja.odgovori || {}).map(Number), dopunjeno: true };
  let spil = nadji(id);
  if (!spil) {
    const novi = napraviSpil(deljeni.naziv, { predmet: deljeni.predmet || '', izvor: pitanja ? { pitanja } : null, id });
    spil = novi.spil;
    await novi.upis;
  } else if (pitanja) await izmeniIzvor(spil, { ...spil.izvor, pitanja });
  const imam = new Set(spil.kartice.map(k => k.id));
  const nove = deljeni.kartice.filter(k => !imam.has(k.id)).map(k => ({
    ...novaKartica(k.pitanje, k.odgovor), id: k.id, ...(k.br ? { br: k.br } : {}), ...(k.van ? { van: true } : {}),
  }));
  await dodajKartice(spil, nove);
  return nove.length;
}

export const sviSpilovi = () => spilovi;
export const nadji = id => spilovi.find(s => s.id === id);

// Svi predmeti za predlog: zapamćeni i oni iz špilova, gradiva, ispitnih pitanja i skripti (i vlasnikovih), abecedno.
export const predmeti = () => [...new Set([...zapamceniPredmeti, ...[...spilovi, ...gradivo, ...skupovi, ...skripte].map(x => x.predmet)]
  .filter(Boolean))]
  .sort((a, b) => a.localeCompare(b, 'sr'));

function zapamtiPredmet(predmet) {
  if (!predmet || zapamceniPredmeti.includes(predmet)) return Promise.resolve();
  zapamceniPredmeti = [...zapamceniPredmeti, predmet];
  const lista = zapamceniPredmeti;
  return upisi(podesavanjaRef(), () => podesavanjaRef().set({ predmeti: lista }));
}

// Novi špil (odmah u memoriji, upis u pozadini). izvor: podaci za nastavak pravljenja iz skripte, ili null.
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
  zakaziOgledalo(spil);
  return Promise.all([upisi(spilRef(spil.id), () => spilRef(spil.id).update({ predmet })), zapamtiPredmet(predmet)]);
}

export function izmeniIzvor(spil, izvor) {
  spil.izvor = izvor;
  zakaziOgledalo(spil);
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
  if (nove.length) zakaziOgledalo(spil);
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
  zakaziOgledalo(spil);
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

// Novi skup (bez id-a) ili izmena postojećeg. Vlasnikov ide u deljeni deo. Vraća sačuvan skup.
export async function sacuvajSkup({ id = crypto.randomUUID?.() || String(Date.now()), naziv, predmet = '', pitanja, dodato = Date.now() }) {
  const zapis = { naziv, predmet, dodato, pitanja };
  const deljeno = deliSe();
  const ref = skupoviKol(deljeno).doc(id);
  await Promise.all([upisi(ref, () => ref.set(zapis)), zapamtiPredmet(predmet)]);
  const skup = { ...zapis, id, deljeno, moje: true };
  skupovi = [skup, ...skupovi.filter(s => s.id !== id)].sort((a, b) => b.dodato - a.dodato);
  return skup;
}

export function obrisiSkup(id) {
  const sk = nadjiSkup(id);
  if (!sk?.moje) return Promise.resolve();
  skupovi = skupovi.filter(s => s !== sk);
  const ref = skupoviKol(sk.deljeno).doc(id);
  return upisi(ref, () => ref.delete());
}

// ---------- Skripte za ispit ----------

export const sveSkripte = () => skripte;
export const nadjiSkriptu = id => skripte.find(s => s.id === id);
const skriptaRef = sk => skripteKol(sk.deljeno).doc(sk.id);
const podRef = (sk, kol, id) => skriptaRef(sk).collection(kol).doc(String(id));

// Nova skripta; vlasnikova ide u deljeni deo. pitanja: kopija spiska (skripta ne zavisi od kasnijih izmena skupa).
// gradivo: [{ id, ime }]; otisak i delova: spojen tekst gradiva i broj delova za korak beleški; gotovo: urađeni delovi;
// odgovoreno, van (ceo odgovor iz Claude-ovog znanja), dopunjeno (deo odgovora iz njegovog znanja), predlozi (pitanja
// sa predlogom slike), slike (pitanja sa dodatom slikom) i internet (pitanja sa dopunom sa interneta): brojevi pitanja.
export async function novaSkripta({ id = crypto.randomUUID?.() || String(Date.now()), naziv, predmet = '', skup, pitanja, gradivo: knjige, otisak, delova,
  napravljena = Date.now(), gotovo = 0, odgovoreno = [], van = [], dopunjeno = [], predlozi = [], slike = [], internet = [] }) {
  const zapis = { naziv, predmet, skup, pitanja, gradivo: knjige, otisak, delova, napravljena, gotovo, odgovoreno, van, dopunjeno, predlozi, slike, internet };
  const sk = { ...zapis, id, deljeno: deliSe(), moje: true };
  await Promise.all([upisi(skriptaRef(sk), () => skriptaRef(sk).set(zapis)), zapamtiPredmet(predmet)]);
  skripte = [sk, ...skripte.filter(x => x.id !== id)];
  return sk;
}

export function izmeniSkriptu(sk, izmene) {
  Object.assign(sk, izmene);
  return upisi(skriptaRef(sk), () => skriptaRef(sk).update(izmene));
}

export function sacuvajIzvod(sk, n, beleske) {
  const ref = podRef(sk, 'izvodi', n);
  return upisi(ref, () => ref.set({ beleske }));
}
export async function procitajIzvode(sk) {
  try { return (await procitajSve(skriptaRef(sk).collection('izvodi'))).flatMap(d => d.beleske || []); }
  catch (e) { throw greska(e); }
}

// Odgovor na pitanje br: upis odgovora, pa opisa skripte (spisak odgovorenih), da opis nikad ne prijavi nepostojeći.
export async function sacuvajOdgovor(sk, br, odg) {
  const ref = podRef(sk, 'odgovori', br);
  await upisi(ref, () => ref.set(odg));
  const dodaj = (lista, da) => da ? [...new Set([...lista, br])].sort((a, b) => a - b) : lista.filter(x => x !== br);
  await izmeniSkriptu(sk, { odgovoreno: dodaj(sk.odgovoreno, true), van: dodaj(sk.van, odg.van), dopunjeno: dodaj(sk.dopunjeno, !!odg.dopuna),
    predlozi: dodaj(sk.predlozi, !!odg.slika) });
}
export async function procitajOdgovore(sk) {
  try { return Object.fromEntries((await procitajSve(skriptaRef(sk).collection('odgovori'))).map(({ id, ...o }) => [Number(id), o])); }
  catch (e) { throw greska(e); }
}

// Dopuna iz Claude četa: tekst i izvori uz odgovor (pitanje bez odgovora dobija samo nju), predlozi slika sa adresom.
export async function sacuvajDopunu(sk, { dopune, slike: predloziSlika }) {
  const odgovoreno = new Set(sk.odgovoreno), internet = new Set(sk.internet || []), predlozi = new Set(sk.predlozi);
  for (const d of dopune) {
    const ref = podRef(sk, 'odgovori', d.br);
    const internetPolje = { tekst: d.tekst, izvori: d.izvori };
    if (odgovoreno.has(d.br)) await upisi(ref, () => ref.update({ internet: internetPolje }));
    else await upisi(ref, () => ref.set({ ukratko: [], odgovor: '', dopuna: '', slika: null, van: false, internet: internetPolje }));
    odgovoreno.add(d.br);
    internet.add(d.br);
  }
  for (const sl of predloziSlika) {
    if (!odgovoreno.has(sl.br)) continue;
    const ref = podRef(sk, 'odgovori', sl.br);
    await upisi(ref, () => ref.update({ slika: { opis: sl.opis, pretraga: sl.opis, url: sl.url } }));
    predlozi.add(sl.br);
  }
  const redom = skup => [...skup].sort((a, b) => a - b);
  await izmeniSkriptu(sk, { odgovoreno: redom(odgovoreno), internet: redom(internet), predlozi: redom(predlozi) });
}

export async function sacuvajSliku(sk, br, slika) {
  const ref = podRef(sk, 'slike', br);
  await upisi(ref, () => ref.set(slika));
  await izmeniSkriptu(sk, { slike: [...new Set([...sk.slike, br])].sort((a, b) => a - b) });
}
export async function obrisiSliku(sk, br) {
  const ref = podRef(sk, 'slike', br);
  await upisi(ref, () => ref.delete());
  await izmeniSkriptu(sk, { slike: sk.slike.filter(x => x !== br) });
}
export async function procitajSlike(sk) {
  try { return Object.fromEntries((await procitajSve(skriptaRef(sk).collection('slike'))).map(({ id, ...s }) => [Number(id), s])); }
  catch (e) { throw greska(e); }
}

export async function obrisiSkriptu(id) {
  const sk = nadjiSkriptu(id);
  if (!sk?.moje) return;
  skripte = skripte.filter(x => x !== sk);
  const poslovi = [];
  for (const kol of ['izvodi', 'odgovori', 'slike']) {
    const docs = await procitajSve(skriptaRef(sk).collection(kol)).catch(() => []);
    for (const d of docs) { const ref = podRef(sk, kol, d.id); poslovi.push(upisi(ref, () => ref.delete())); }
  }
  await Promise.all(poslovi);
  await upisi(skriptaRef(sk), () => skriptaRef(sk).delete());
}

// ---------- Gradivo ----------

export const svoGradivo = () => gradivo;

// Čuva sređen tekst PDF-a (isti PDF, isti otisak: zameni se); vlasnikov ide u deljeni deo. Ako vlasnik već deli isto
// gradivo, drugi korisnik ga ne čuva ponovo. Tekst se upisuje pre opisa, pa se u spisku pojavljuje samo celo gradivo.
// Predmet (folder u spisku): iz opisa, a kad ga nema, ostaje predmet već sačuvanog istog PDF-a.
export async function sacuvajGradivo(id, tekst, opis) {
  const deljeno = deliSe();
  if (!deljeno && gradivo.some(g => g.id === id && g.deljeno)) return;
  const delova = Math.max(1, Math.ceil(tekst.length / ZNAKOVA_PO_DOKUMENTU));
  const { ime, vrsta = 'pdf', brojStrana = null, usteda = 0, upozorenje = '', izbaceno = [] } = opis;
  const predmet = opis.predmet || gradivo.find(g => g.id === id)?.predmet || '';
  const zapis = { ime, vrsta, predmet, brojStrana, usteda, upozorenje, izbaceno, sacuvano: Date.now(), delova };
  await zapamtiPredmet(predmet);
  await Promise.all(Array.from({ length: delova }, (_, n) => {
    const ref = tekstRef(id, n, deljeno);
    return upisi(ref, () => ref.set({ tekst: tekst.slice(n * ZNAKOVA_PO_DOKUMENTU, (n + 1) * ZNAKOVA_PO_DOKUMENTU) }));
  }));
  await upisi(knjigaRef(id, deljeno), () => knjigaRef(id, deljeno).set(zapis));
  gradivo = [{ ...zapis, id, deljeno, moje: true }, ...gradivo.filter(g => g.id !== id)];
}

// Premešta knjigu u folder drugog predmeta (samo svoje gradivo).
export async function izmeniPredmetGradiva(id, predmet) {
  const g = gradivo.find(x => x.id === id);
  if (!g?.moje || g.predmet === predmet) return;
  g.predmet = predmet;
  await Promise.all([upisi(knjigaRef(g.id, g.deljeno), () => knjigaRef(g.id, g.deljeno).update({ predmet })), zapamtiPredmet(predmet)]);
}

export async function procitajGradivo(id) {
  const g = gradivo.find(x => x.id === id);
  if (!g) throw new GreskaSkladista('Ovo gradivo više ne postoji.');
  try {
    const delovi = await Promise.all(Array.from({ length: g.delova }, (_, n) => tekstRef(id, n, g.deljeno).get()));
    if (delovi.some(d => !d.exists)) throw new GreskaSkladista('Tekst ovog gradiva nije ceo. Učitaj fajl ponovo.');
    return delovi.map(d => d.data().tekst).join('');
  } catch (e) { throw e instanceof GreskaSkladista ? e : greska(e); }
}

export function obrisiGradivo(id) {
  const g = gradivo.find(x => x.id === id);
  if (!g?.moje) return Promise.resolve();
  gradivo = gradivo.filter(x => x !== g);
  return obrisiGradivoIz(g);
}
const obrisiGradivoIz = g => Promise.all([
  upisi(knjigaRef(g.id, g.deljeno), () => knjigaRef(g.id, g.deljeno).delete()),
  ...Array.from({ length: g.delova }, (_, n) => upisi(tekstRef(g.id, n, g.deljeno), () => tekstRef(g.id, n, g.deljeno).delete())),
]);

export function obrisiSpil(spil) {
  spilovi = spilovi.filter(s => s !== spil);
  zakaziOgledalo(spil, 0);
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
    skupovi: skupovi.filter(sk => sk.moje).map(({ deljeno, moje, ...sk }) => sk),
    gradivo: await Promise.all(gradivo.filter(g => g.moje).map(async ({ deljeno, moje, ...g }) => ({ ...g, tekst: await procitajGradivo(g.id) }))),
    skripte: await Promise.all(skripte.filter(sk => sk.moje).map(async sk => {
      const { deljeno, moje, ...opis } = sk;
      const [izvodi, odgovori, slike] = await Promise.all([
        procitajSve(skriptaRef(sk).collection('izvodi')), procitajOdgovore(sk), procitajSlike(sk)]);
      return { ...opis, izvodi: izvodi.map(({ id, beleske }) => ({ n: Number(id), beleske })), odgovori, podaciSlika: slike };
    })),
  };
}

// Vraća iz kopije ono čega ovde nema (po id-u); postojeće se ne dira. Vraća koliko je čega vraćeno.
export async function vratiKopiju(kopija) {
  if (kopija?.oznaka !== OZNAKA_KOPIJE) throw new GreskaSkladista('Ovo nije rezervna kopija ove aplikacije.');
  const n = { spilova: 0, gradiva: 0, skupova: 0, skripti: 0 };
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
  for (const { izvodi = [], odgovori = {}, podaciSlika = {}, ...opis } of kopija.skripte || []) {
    if (nadjiSkriptu(opis.id) || !Array.isArray(opis.pitanja)) continue;
    const sk = await novaSkripta(opis);
    await Promise.all([
      ...izvodi.map(i => sacuvajIzvod(sk, i.n, i.beleske)),
      ...Object.entries(odgovori).map(([br, o]) => { const ref = podRef(sk, 'odgovori', br); return upisi(ref, () => ref.set(o)); }),
      ...Object.entries(podaciSlika).map(([br, sl]) => { const ref = podRef(sk, 'slike', br); return upisi(ref, () => ref.set(sl)); }),
    ]);
    n.skripti++;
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
