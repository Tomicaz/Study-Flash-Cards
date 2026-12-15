// Tok aplikacije: PDF → gradivo (sređen tekst) → skripta za ispitna pitanja (iz jedne ili više knjiga) → kartice iz
// skripte → učenje. Aplikacija radi kao artifakt na claude.ai: Claude-a pita kroz mogućnost „sample“, sve čuva u bazi
// artifakta („db“), a fajlove daje kroz „downloads“. Otvorena bilo gde drugde (npr. GitHub Pages) samo upućuje na Claude.
import { ocistiDokument, sastaviTekst, proveraOcr, podeliNaDelove, procenaTokena } from './tekst.js';
import { MODELI, model, karticeIzSkripte, izvuciPitanja, izvodZaDeo, napisiOdgovor, GreskaClaude } from './claude.js';
import { procitajFajlove, docxPasusi, docPasusi } from './fajlovi.js';
import { pdfPitanja, pdfSkripta } from './pdf-izvoz.js';
import { porukaZaCet, procitajDopunu } from './most.js';
import { novaKartica, oceni, redZaUcenje, opisRazmaka, OCENE } from './ucenje.js';
import { povezi, ucitaj, sviSpilovi, nadji, predmeti, napraviSpil, izmeniPredmet, izmeniIzvor, rezervnaKopija, vratiKopiju, jeVlasnik, deljeniSpiskovi, noveZaMene, dodajSebi, sviSkupovi, nadjiSkup, sacuvajSkup, obrisiSkup, svoGradivo, sacuvajGradivo, procitajGradivo, obrisiGradivo, izmeniPredmetGradiva, dodajKartice, sacuvajKarticu, zameniKartice, obrisiSpil, uCsv, izCsv,
  GreskaSkladista, sveSkripte, nadjiSkriptu, novaSkripta, izmeniSkriptu, sacuvajIzvod, procitajIzvode, sacuvajOdgovor, procitajOdgovore,
  sacuvajSliku, obrisiSliku, procitajSlike, obrisiSkriptu, sacuvajDopunu } from './skladiste.js';

const $ = id => document.getElementById(id);
const MAX_TOKENA_ZA_BELESKE = 16000;   // skripta: deo gradiva za beleške (izlaz je kratak, pa deo sme da bude veći)
const MAX_TOKENA_ZA_KARTICE = 3000;    // kartice: odgovori iz skripte u jednom zahtevu (izlaz su kartice, pa manje)
const MAX_PITANJA_ZA_KARTICE = 8;
const broj = n => n.toLocaleString('sr-RS');
// Srpska množina posle broja: 1, 21… / 2–4, 22–24… / ostalo (i 11–14).
const mnozina = (n, jedan, dva, pet) => `${broj(n)} ${n % 10 === 1 && n % 100 !== 11 ? jedan : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? dva : pet}`;
const odDelova = n => mnozina(n, 'dela', 'dela', 'delova');   // od 1 dela, 2 dela, 5 delova
const kartica = n => mnozina(n, 'kartica', 'kartice', 'kartica');   // 1 kartica, 2 kartice, 5 kartica, 21 kartica
const nPitanja = n => mnozina(n, 'pitanje', 'pitanja', 'pitanja');   // 1 pitanje, 2 pitanja, 5 pitanja

function poruka(el, tekst, vrsta = '') {
  el.hidden = !tekst;
  el.textContent = tekst || '';
  el.className = 'msg' + (vrsta ? ' ' + vrsta : '');
}

// Dugme za brisanje: prvi klik traži potvrdu („Potvrdi brisanje“, kao u Fakturama), drugi briše. Prozor za potvrdu
// ne radi unutar Claude-a. Bez drugog klika za 4 sekunde dugme se vraća.
function dugmeObrisi(obrisi) {
  const b = Object.assign(document.createElement('button'), { type: 'button', className: 'btn crvena', textContent: 'Obriši' });
  b.addEventListener('click', () => {
    if (b.dataset.potvrda) { obrisi(); return; }
    b.dataset.potvrda = '1';
    b.textContent = 'Potvrdi brisanje';
    setTimeout(() => { if (b.isConnected) { delete b.dataset.potvrda; b.textContent = 'Obriši'; } }, 4000);
  });
  return b;
}

// Red spiska (gradivo, pitanja, skripte, deljeni špilovi): ime, sitan opis i dugmad.
function stavka(ime, opis) {
  const li = document.createElement('li');
  li.className = 'stavka';
  li.innerHTML = '<div class="ime"></div><div class="dugmad"></div>';
  li.querySelector('.ime').append(ime, Object.assign(document.createElement('small'), { textContent: opis }));
  const dugme = (tekst, boja, radnja) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: `btn ${boja}`.trim(), textContent: tekst });
    b.addEventListener('click', () => radnja(b));
    li.querySelector('.dugmad').append(b);
    return b;
  };
  return { li, dugme, dodaj: el => li.querySelector('.dugmad').append(el) };
}

// Kratak otisak teksta (FNV-1a): skripta pamti otisak svog gradiva, pa nastavak prepozna da je gradivo promenjeno.
function otisak(tekst) {
  let h = 0x811c9dc5;
  for (let i = 0; i < tekst.length; i++) h = Math.imul(h ^ tekst.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36) + '-' + tekst.length.toString(36);
}

// ---------- Veza sa Claude-om ----------

let sample = null, downloads = null, spremno = false, limitiSlika = null, gost = false;   // gost: 'browser' ili 'memorija' (vidi povezi)   // limitiSlika: { maxCount, … } ili null

async function pokreni() {
  const claude = window.claude;
  if (!claude?.use) { vanClaudea(); return; }
  try {
    const [s, d, baza] = await Promise.all([claude.use('sample'), claude.use('downloads'), povezi(claude)]);
    sample = s; downloads = d;
    if (!baza) {
      poruka($('vezaPoruka'), 'Ovaj browser ne dozvoljava čuvanje podataka, pa aplikacija ne može da radi. Otvori je na claude.ai u drugom browseru.', 'err');
      sakrijOstalo();
      return;
    }
    gost = baza === 'nalog' ? false : baza;
    await ucitaj();
  } catch (e) {
    poruka($('vezaPoruka'), `Špilovi ne mogu da se učitaju (${e?.code || e?.message || e}). Osveži stranu.`, 'err');
    sakrijOstalo();
    return;
  }
  spremno = true;
  $('veza').hidden = true;
  limitiSlika = sample ? (await sample.limits().catch(() => null))?.images || null : null;
  prikaziSkupove();
  prikaziSkripte();
  $('gostNapomena').hidden = !gost;
  $('gostCuvanje').textContent = gost === 'memorija'
    ? 'Ovaj browser ne dozvoljava čuvanje: ono što napraviš nestaje kad zatvoriš stranu. Pre zatvaranja sačuvaj rezervnu kopiju, ili otvori aplikaciju u drugom browseru.'
    : 'Sve tvoje se čuva samo u ovom browseru, na ovom uređaju. Povremeno sačuvaj rezervnu kopiju.';
  $('vlasnikNapomena').hidden = !jeVlasnik();
  if (!sample) poruka($('skriptaPoruka'), 'Claude nije dostupan u ovom prikazu, pa se skripte i kartice ne mogu praviti. Učenje i uvoz CSV-a rade.', 'warn');
  prikaziSpilove();
  // Otvorena je jedna kartica (kartice.js): Špilovi kad ih ima, inače Gradivo.
  (sviSpilovi().length || deljeniSpiskovi().length ? $('panelSpilovi') : $('panelGradivo')).open = true;
}

const brojU = (id, n) => { $(id).textContent = n ? `(${broj(n)})` : ''; };

function vanClaudea() {
  $('veza').hidden = false;
  $('vezaPoruka').hidden = true;
  $('vanClaudea').hidden = false;
  sakrijOstalo();
}

const sakrijOstalo = () => { for (const el of document.querySelectorAll('main > section:not(#veza)')) el.hidden = true; };

// ---------- Izbor modela (pamti se u ovom browseru) ----------

const izborModela = $('model');
for (const m of MODELI) izborModela.add(new Option(`${m.ime.replace('Claude ', '')}: ${m.opis}`, m.id));   // kratko, da stane na telefonu
izborModela.value = model((() => { try { return localStorage.getItem('fk-model'); } catch { return null; } })()).id;
izborModela.addEventListener('change', () => { try { localStorage.setItem('fk-model', izborModela.value); } catch { /* samo za ovu posetu */ } });

// ---------- 1. Gradivo: PDF → sređen tekst ----------
// Sređen tekst svake knjige se čuva, pa se PDF učitava samo jednom. Iz gradiva se pravi skripta (korak 3).

pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';

// Jedan ili više fajlova odjednom (PDF i Word), redom; greška u jednom ne zaustavlja ostale.
$('pdf').addEventListener('change', async e => {
  const fajlovi = [...e.target.files];
  e.target.value = '';
  if (!fajlovi.length) return;
  const predmet = $('gradivoPredmet').value.trim();
  const napredak = $('citanjeNapredak');
  napredak.hidden = false;
  const sacuvano = [], neuspelo = [], upozorenja = [];
  for (const [n, fajl] of fajlovi.entries()) {
    const redom = fajlovi.length > 1 ? ` (${n + 1} od ${fajlovi.length})` : '';
    poruka($('pdfPoruka'), `Čitam „${fajl.name}“${redom}…`);
    napredak.removeAttribute('value');
    try {
      const ime = fajl.name.toLowerCase();
      const { tekst, opis } = /\.docx?$/.test(ime) ? await procitajWord(fajl)
        : /\.pdf$/.test(ime) || fajl.type === 'application/pdf' ? await procitajPdf(fajl, napredak, redom)
        : (() => { throw new Error('podržani su PDF i Word (.docx i .doc)'); })();
      opis.predmet = predmet;
      poruka($('pdfPoruka'), `Čuvam „${opis.ime}“ u gradivu${redom}…`);
      const id = otisak(tekst);
      await sacuvajGradivo(id, tekst, opis);
      otvoreniFolderi.add(predmetGradiva(svoGradivo().find(g => g.id === id) || opis));
      sacuvano.push(`„${opis.ime}“ (${opisFajla(opis)})`);
      if (opis.izbaceno.length) upozorenja.push(`Iz „${opis.ime}“ izbačeno kao deo bez gradiva: ${opis.izbaceno.map(d => `„${d.naslov}“`).join(', ')}.`);
      if (opis.upozorenje) upozorenja.push(`„${opis.ime}“: ${opis.upozorenje}`);
      prikaziSpilove();   // i spisak predmeta
    } catch (greska) {
      neuspelo.push(`„${fajl.name}“: ${greska instanceof GreskaSkladista ? 'nije sačuvano, ' + greska.message
        : greska?.name === 'PasswordException' ? 'PDF je zaštićen lozinkom; sačuvaj ga bez zaštite' : greska?.message || greska}`);
    }
  }
  napredak.hidden = true;
  const delovi = [
    sacuvano.length ? `Sačuvano u gradivu${predmet ? ` (${predmet})` : ''}: ${sacuvano.join(', ')}.` : '',
    ...upozorenja,
    neuspelo.length ? `Nije učitano: ${neuspelo.join('; ')}.` : '',
  ].filter(Boolean);
  poruka($('pdfPoruka'), delovi.join(' '), neuspelo.length ? (sacuvano.length ? 'warn' : 'err') : upozorenja.some(u => !u.startsWith('Iz ')) ? 'warn' : 'ok');
});

// „7 str.“ za PDF, „Word“ za Word (Word nema pouzdan broj strana).
const opisFajla = g => g.vrsta === 'word' ? 'Word' : `${broj(g.brojStrana)} str.`;

async function procitajPdf(fajl, napredak, redom) {
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await fajl.arrayBuffer()), isEvalSupported: false }).promise;
  const strane = [];
  let sirovo = 0;   // znakova pre sređivanja
  napredak.max = pdf.numPages;
  for (let i = 1; i <= pdf.numPages; i++) {
    const strana = await pdf.getPage(i);
    const sadrzaj = await strana.getTextContent();
    strane.push(sadrzaj.items);
    sirovo += sadrzaj.items.reduce((n, it) => n + (it.str?.length || 0) + 1, 0);
    strana.cleanup();
    napredak.value = i;
    if (i % 20 === 0) poruka($('pdfPoruka'), `Čitam „${fajl.name}“${redom}… strana ${i} od ${pdf.numPages}`);
  }
  await pdf.destroy();
  const rez = ocistiDokument(strane);
  const ocr = proveraOcr(rez);
  if (!ocr.ok) throw new Error(ocr.razlog);
  return { tekst: rez.tekst, opis: {
    ime: fajl.name.replace(/\.pdf$/i, ''), vrsta: 'pdf',
    brojStrana: rez.brojStrana,
    usteda: Math.max(0, Math.round((1 - rez.tekst.length / Math.max(1, sirovo)) * 100)),
    upozorenje: rez.prazneStrane.length
      ? `strane bez teksta (preskočene): ${skratiSpisak(rez.prazneStrane)}. Ako na njima ima gradiva, PDF nije potpuno OCR-ovan.`
      : '',
    izbaceno: rez.izbaceno,
  } };
}

// Word: .docx (ZIP + XML) ili stari .doc (Word 97–2003).
async function procitajWord(fajl) {
  const podaci = await fajl.arrayBuffer();
  const { tekst, izbaceno } = sastaviTekst(/\.doc$/i.test(fajl.name) ? docPasusi(podaci) : await docxPasusi(podaci));
  if (!tekst.trim()) throw new Error('u Word fajlu nema teksta');
  return { tekst, opis: { ime: fajl.name.replace(/\.docx?$/i, ''), vrsta: 'word', brojStrana: null, usteda: 0, upozorenje: '', izbaceno } };
}

// Predmet knjige: upisan uz knjigu; za staro gradivo bez njega, iz skripte (ili starog špila) napravljene iz nje.
const predmetGradiva = g => g.predmet || sveSkripte().find(sk => sk.predmet && sk.gradivo?.some(k => k.id === g.id))?.predmet
  || sviSpilovi().find(s => s.izvor?.pdf === g.id && s.predmet)?.predmet || '';

// Gradivo po predmetima (abecedno, „Bez predmeta“ na kraju); u grupi najnovije prvo.
function poPredmetima(lista) {
  const grupe = new Map();
  for (const g of lista) { const p = predmetGradiva(g); grupe.set(p, [...(grupe.get(p) || []), g]); }
  return [...grupe.keys()].sort((a, b) => !a - !b || a.localeCompare(b, 'sr')).map(p => [p, grupe.get(p)]);
}

// Folderi gradiva: jedan po predmetu. Otvoren ostaje onaj koji je korisnik otvorio (ili u koji je upravo učitao PDF);
// kad je folder jedan, otvoren je.
const otvoreniFolderi = new Set();
const IKONA_FOLDERA = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2.2h8.4A1.5 1.5 0 0 1 21 8.7v9.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/></svg>';
function prikaziGradivo() {
  formaSkripte();
  const lista = svoGradivo();
  brojU('brojGradiva', lista.length);
  const grupe = poPredmetima(lista);
  $('gradivoLista').replaceChildren(...grupe.map(([predmet, knjige]) => {
    const folder = document.createElement('details');
    folder.className = 'folder';
    folder.open = grupe.length === 1 || otvoreniFolderi.has(predmet);
    folder.innerHTML = `<summary>${IKONA_FOLDERA}<span class="ime-foldera"></span><span class="broj"></span></summary><ul class="spilovi"></ul>`;
    folder.querySelector('.ime-foldera').textContent = predmet || 'Bez predmeta';
    folder.querySelector('.broj').textContent = `(${broj(knjige.length)})`;
    // pamti se samo korisnikov klik (i Enter/razmak na naslovu), ne otvaranje iz koda; klik prethodi promeni
    folder.querySelector('summary').addEventListener('click', () => { if (folder.open) otvoreniFolderi.delete(predmet); else otvoreniFolderi.add(predmet); });
    folder.querySelector('ul').append(...knjige.map(redGradiva));
    return folder;
  }));
}

function redGradiva(g) {
  const datum = new Date(g.sacuvano).toLocaleDateString('sr-RS');
  const { li, dugme, dodaj } = stavka(g.ime,
    `${opisFajla(g)}, sačuvano ${datum}${g.moje ? '' : ', od vlasnika aplikacije'}`);
  // Sređen tekst, da se proveri šta Claude dobija.
  if (downloads) dugme('Tekst', '', async b => {
    b.disabled = true;
    try { await preuzmi(`${g.ime}.txt`, await procitajGradivo(g.id), 'text/plain;charset=utf-8', $('pdfPoruka')); }
    catch (e) { poruka($('pdfPoruka'), e.message, 'err'); }
    b.disabled = false;
  });
  // Premeštanje u drugi folder: polje za predmet u istom redu.
  if (g.moje) dugme('Predmet', '', () => {
    const forma = document.createElement('div');
    forma.className = 'red premesti';
    forma.innerHTML = '<input type="text" list="predmetiLista" autocomplete="off" placeholder="Predmet" aria-label="Predmet">'
      + '<button type="button" class="btn plava">Sačuvaj</button><button type="button" class="btn">Odustani</button>';
    const [polje, sacuvaj, odustani] = forma.querySelectorAll('input, button');
    polje.value = predmetGradiva(g);
    li.querySelector('.dugmad').hidden = true;
    li.append(forma);
    polje.focus();
    const potvrdi = () => {
      const predmet = polje.value.trim();
      const upis = izmeniPredmetGradiva(g.id, predmet);   // predmet se menja odmah, upis ide za njim
      otvoreniFolderi.add(predmet);
      prikaziSpilove();
      upis.catch(e => poruka($('pdfPoruka'), e.message, 'err'));
    };
    sacuvaj.addEventListener('click', potvrdi);
    polje.addEventListener('keydown', e => { if (e.key === 'Enter') potvrdi(); if (e.key === 'Escape') prikaziGradivo(); });
    odustani.addEventListener('click', prikaziGradivo);
  });
  // Vlasnikovo gradivo briše samo vlasnik. Skripte iz ove knjige ostaju.
  if (g.moje) dodaj(dugmeObrisi(() => {
    obrisiGradivo(g.id).catch(e => poruka($('pdfPoruka'), e.message, 'err'));
    prikaziGradivo();
  }));
  return li;
}

function skratiSpisak(brojevi) {
  const opsezi = [];
  for (const b of brojevi) {
    const p = opsezi[opsezi.length - 1];
    if (p && b === p[1] + 1) p[1] = b; else opsezi.push([b, b]);
  }
  const tekst = opsezi.map(([a, b]) => a === b ? `${a}` : `${a}–${b}`);
  return tekst.length > 12 ? tekst.slice(0, 12).join(', ') + ' …' : tekst.join(', ');
}

// ---------- 2. Ispitna pitanja ----------

let poslednjiSkup = null;   // id skupa poslednje sačuvanog u ovoj poseti (predlog za skriptu)

function prikaziSkupove() {
  formaSkripte();
  brojU('brojSkupova', sviSkupovi().length);
  $('skupoviLista').replaceChildren(...sviSkupovi().map(sk => {
    const { li, dugme, dodaj } = stavka(sk.naziv, `${sk.predmet ? sk.predmet + ', ' : ''}${nPitanja(sk.pitanja.length)}${sk.moje ? '' : ', od vlasnika aplikacije'}`);
    dugme('Pitanja', 'ljubicasta', () => otvoriSkup(sk));
    if (sk.moje) dodaj(dugmeObrisi(() => {
      if (skupUIzmeni === sk.id) zatvoriSkup();
      obrisiSkup(sk.id).catch(e => poruka($('pitanjaPoruka'), e.message, 'err'));
      prikaziSkupove();
    }));
    return li;
  }));
}

// Pregled i ispravka pitanja pre čuvanja: jedno pitanje po redu.
let skupUIzmeni = null;   // id skupa koji se menja, ili null za nov
function otvoriSkup({ id = null, naziv = '', predmet = '', pitanja = [] }) {
  skupUIzmeni = id;
  $('skupNaziv').value = naziv;
  $('skupPredmet').value = predmet;
  $('skupPitanja').value = pitanja.join('\n');
  brojPitanja();
  $('skupIzmena').hidden = false;
  $('skupPitanja').focus();
}
function zatvoriSkup() { $('skupIzmena').hidden = true; skupUIzmeni = null; }
// Redovi → pitanja, bez rednih brojeva i oznaka na početku (1. / 1) / - / •).
const pitanjaIzPolja = () => $('skupPitanja').value.split('\n')
  .map(r => r.replace(/^\s*(?:\d{1,3}\s*[.)]|[-–•*])\s*/, '').trim()).filter(Boolean);
function brojPitanja() {
  const n = pitanjaIzPolja().length;
  $('skupBroj').textContent = n ? nPitanja(n) : '';
}
$('skupPitanja').addEventListener('input', brojPitanja);
$('skupOdustani').addEventListener('click', zatvoriSkup);
$('pitanjaRucno').addEventListener('click', () => { poruka($('pitanjaPoruka'), ''); otvoriSkup({}); });

$('skupSacuvaj').addEventListener('click', async () => {
  const pitanja = pitanjaIzPolja();
  if (!pitanja.length) { poruka($('pitanjaPoruka'), 'Upiši bar jedno pitanje.', 'err'); return; }
  // Tuđi (vlasnikov) skup se ne menja: izmena se čuva kao korisnikov nov skup.
  const stari = nadjiSkup(skupUIzmeni)?.moje ? nadjiSkup(skupUIzmeni) : null;
  $('skupSacuvaj').disabled = true;
  try {
    const skup = await sacuvajSkup({ ...(stari || {}), naziv: $('skupNaziv').value.trim() || 'Ispitna pitanja', predmet: $('skupPredmet').value.trim(), pitanja });
    zatvoriSkup();
    poslednjiSkup = skup.id;
    $('skriptaSkup').value = '';   // forma skripte prelazi na upravo sačuvana pitanja
    gradivoSkripteRucno = null;
    prikaziSkupove();
    prikaziSpilove();   // predlog predmeta
    poruka($('pitanjaPoruka'), `Sačuvano: „${skup.naziv}“. Skriptu za ova pitanja praviš u koraku 3, a iz nje kartice.`, 'ok');
  } catch (e) { poruka($('pitanjaPoruka'), e.message, 'err'); }
  $('skupSacuvaj').disabled = false;
});

// Fajl(ovi) → tekst i/ili slike → Claude izvlači spisak pitanja → pregled pre čuvanja.
$('pitanjaFajl').addEventListener('change', async e => {
  const fajlovi = [...e.target.files];
  e.target.value = '';
  if (!fajlovi.length) return;
  if (!sample) { poruka($('pitanjaPoruka'), 'Claude nije dostupan u ovom prikazu. Pitanja možeš da upišeš ručno.', 'err'); return; }
  zatvoriSkup();
  poruka($('pitanjaPoruka'), 'Čitam fajl…');
  try {
    const { tekst, slike } = await procitajFajlove(fajlovi);
    if (!tekst && !slike.length) throw new Error('U fajlu nema teksta.');
    if (slike.length && !limitiSlika) throw new Error('Slike ne mogu da se pošalju Claude-u u ovom prikazu. Otvori aplikaciju na claude.ai ili prepiši pitanja ručno.');
    // Slike idu u grupama koliko Claude prima odjednom; tekst ide uz prvu grupu.
    const grupe = [];
    for (let i = 0; i < slike.length; i += limitiSlika?.maxCount || 1) grupe.push(slike.slice(i, i + (limitiSlika?.maxCount || 1)));
    const nadjena = [];
    for (const [n, grupa] of (grupe.length ? grupe : [[]]).entries()) {
      poruka($('pitanjaPoruka'), slike.length ? `Claude čita pitanja sa slika${grupe.length > 1 ? ` (${n + 1} od ${grupe.length})` : ''}…` : 'Claude izdvaja pitanja…');
      nadjena.push(...await izvuciPitanja(sample, { modelId: izborModela.value, tekst: n ? '' : tekst, slike: grupa }));
    }
    if (!nadjena.length) throw new Error('Claude nije pronašao nijedno pitanje u fajlu.');
    otvoriSkup({ naziv: fajlovi[0].name.replace(/\.[^.]+$/, ''), pitanja: nadjena });
    poruka($('pitanjaPoruka'), `Pronađeno: ${nPitanja(nadjena.length)}. Proveri ih, ispravi ako treba i sačuvaj.`, 'ok');
  } catch (greska) {
    poruka($('pitanjaPoruka'), greska.message || String(greska), 'err');
  }
});

// ---------- 3. Skripta za ispit ----------
// Korak 1: iz svakog dela izabranog gradiva Claude izdvaja beleške za pitanja na koja taj deo odgovara. Korak 2: za
// svako pitanje piše ceo odgovor iz njegovih beleški (šta fali, dopisuje iz svog znanja, označeno) i ponekad predloži
// sliku. Posle svakog dela i svakog odgovora sve je sačuvano, pa se posle prekida nastavlja dugmetom „Nastavi“.
// Skripta može da bude iz više knjiga odjednom: njihov tekst se spaja redom kojim su izabrane.
// Kartice se prave samo iz skripte (dugme „Napravi kartice“ kod skripte), vidi niže.

let skriptaKontroler = null;
let gradivoSkripteRucno = null;   // Set id-ova gradiva koje je korisnik sam čekirao, ili null (predlog po predmetu)
let nazivSkripteRucno = false;
const nedovrsenaSkripta = sk => sk.gotovo < sk.delova || sk.odgovoreno.length < sk.pitanja.length;
const maxSlika = sk => Math.max(2, Math.ceil(sk.pitanja.length / 5));
// Predmet skripte: predmet prve izabrane knjige koja ga ima, inače predmet pitanja.
const predmetSkripte = skup => izabranoGradivoSkripte().map(predmetGradiva).find(Boolean) || skup?.predmet || '';
const nazivSkripte = skup => skup ? `Skripta - ${predmetSkripte(skup) || skup.naziv}` : '';
const spisakBrojeva = (lista, jedno, vise) => `${lista.length === 1 ? jedno : vise} ${lista.join(', ')}`;

// Izbor skupa pitanja i gradiva za novu skriptu; gradivo istog predmeta je unapred čekirano.
function formaSkripte() {
  const skupovi = sviSkupovi();
  const bio = $('skriptaSkup').value;
  $('skriptaSkup').replaceChildren(...skupovi.map(sk => new Option(`${sk.naziv} (${broj(sk.pitanja.length)})`, sk.id)));
  $('skriptaSkup').value = nadjiSkup(bio) ? bio : (nadjiSkup(poslednjiSkup) ? poslednjiSkup : skupovi[0]?.id || '');
  $('skriptaBezPitanja').hidden = !!skupovi.length;
  $('skriptaPolja').hidden = !skupovi.length;
  for (const el of document.querySelectorAll('.polje-skripte')) el.hidden = !skupovi.length;   // izbor modela ostaje, za kartice
  const skup = nadjiSkup($('skriptaSkup').value);
  const gradivo = svoGradivo();
  const predlog = new Set(gradivo.filter(g => skup?.predmet && predmetGradiva(g) === skup.predmet).map(g => g.id));
  if (!predlog.size && gradivo.length === 1) predlog.add(gradivo[0].id);
  const izabrano = gradivoSkripteRucno || predlog;
  $('skriptaGradivo').hidden = !gradivo.length;
  const grupe = poPredmetima(gradivo);
  $('skriptaGradivo').replaceChildren(...grupe.flatMap(([predmet, knjige]) => [
    ...(grupe.length > 1 || predmet ? [Object.assign(document.createElement('li'), { className: 'grupa', textContent: predmet || 'Bez predmeta' })] : []),
    ...knjige.map(g => {
      const li = document.createElement('li');
      li.innerHTML = '<label><input type="checkbox"><span></span></label>';
      const c = li.querySelector('input');
      c.value = g.id;
      c.checked = izabrano.has(g.id);
      li.querySelector('span').textContent = `${g.ime} (${opisFajla(g)}${g.moje ? '' : ', od vlasnika aplikacije'})`;
      return li;
    }),
  ]));
  if (!nazivSkripteRucno) $('skriptaNaziv').value = nazivSkripte(skup);
  osveziSkriptuDugme();
}
const izabranoGradivoSkripte = () => [...$('skriptaGradivo').querySelectorAll('input:checked')].map(c => svoGradivo().find(g => g.id === c.value)).filter(Boolean);
function osveziSkriptuDugme() {
  const n = izabranoGradivoSkripte().length;
  $('skriptaGradivoNapomena').textContent = !svoGradivo().length
    ? 'Nema gradiva (učitaj PDF u kartici Gradivo): svi odgovori biće iz Claude-ovog znanja.'
    : n > 1 ? `Izabrano knjiga: ${broj(n)}. Claude čita sve, redom.` : n ? '' : 'Bez gradiva svi odgovori su iz Claude-ovog znanja.';
  $('napraviSkriptu').disabled = !sample || !spremno || !!skriptaKontroler || !nadjiSkup($('skriptaSkup').value);
}
$('skriptaSkup').addEventListener('change', () => { gradivoSkripteRucno = null; formaSkripte(); });
$('skriptaNaziv').addEventListener('input', () => { nazivSkripteRucno = !!$('skriptaNaziv').value.trim(); });
$('skriptaGradivo').addEventListener('change', () => {
  gradivoSkripteRucno = new Set(izabranoGradivoSkripte().map(g => g.id));
  if (!nazivSkripteRucno) $('skriptaNaziv').value = nazivSkripte(nadjiSkup($('skriptaSkup').value));
  osveziSkriptuDugme();
});

// Spojen tekst gradiva skripte, istim redom kao kad je počela.
async function tekstGradiva(knjige) {
  const delovi = [];
  for (const k of knjige) {
    if (!svoGradivo().some(g => g.id === k.id)) throw new GreskaSkladista(`Gradivo „${k.ime}“ više ne postoji, pa beleške ne mogu da se nastave.`);
    delovi.push(await procitajGradivo(k.id));
  }
  return delovi.join('\n');
}

$('napraviSkriptu').addEventListener('click', async () => {
  const skup = nadjiSkup($('skriptaSkup').value);
  if (!skup || skriptaKontroler || !sample) return;
  const knjige = izabranoGradivoSkripte();
  $('napraviSkriptu').disabled = true;
  poruka($('skriptaPoruka'), 'Pripremam gradivo…');
  try {
    const tekst = knjige.length ? await tekstGradiva(knjige) : '';
    const delova = tekst ? podeliNaDelove(tekst, MAX_TOKENA_ZA_BELESKE).length : 0;
    const sk = await novaSkripta({
      naziv: $('skriptaNaziv').value.trim() || nazivSkripte(skup), predmet: predmetSkripte(skup),
      skup: skup.naziv, pitanja: [...skup.pitanja], gradivo: knjige.map(g => ({ id: g.id, ime: g.ime })), otisak: otisak(tekst), delova,
    });
    nazivSkripteRucno = false;
    prikaziGradivo();   // knjige dobijaju predmet skripte
    prikaziSkripte();
    radiSkriptu(sk);
  } catch (e) {
    poruka($('skriptaPoruka'), e.message || String(e), 'err');
    osveziSkriptuDugme();
  }
});
$('skriptaOtkazi').addEventListener('click', () => skriptaKontroler?.abort());

async function radiSkriptu(sk) {
  skriptaKontroler = new AbortController();
  osveziSkriptuDugme();
  prikaziSkripte();
  $('skriptaOtkazi').hidden = false;
  const napredak = $('skriptaNapredak');
  napredak.hidden = false;
  napredak.max = sk.delova + sk.pitanja.length;
  napredak.value = sk.gotovo + sk.odgovoreno.length;
  const m = model(izborModela.value);
  const preskoceno = [];
  let prekid = null, zamena = false;
  const obrisana = () => !nadjiSkriptu(sk.id) && `Skripta „${sk.naziv}“ je obrisana, pa je pravljenje prekinuto.`;
  const kraj = e => !(e instanceof GreskaClaude) || e.kraj;
  const izvor = sk.gradivo.map(g => g.ime).join(', ');

  // 1. Beleške iz gradiva, deo po deo.
  if (sk.gotovo < sk.delova) {
    let delovi = [];
    try {
      const tekst = await tekstGradiva(sk.gradivo);
      if (otisak(tekst) !== sk.otisak) throw new GreskaSkladista('Gradivo ove skripte je u međuvremenu promenjeno, pa beleške ne mogu da se nastave. Napravi novu skriptu.');
      delovi = podeliNaDelove(tekst, MAX_TOKENA_ZA_BELESKE);
    } catch (e) { prekid = e.message; }
    for (let i = sk.gotovo; !prekid && i < delovi.length; i++) {
      poruka($('skriptaPoruka'), `Claude čita gradivo i izdvaja beleške za pitanja: deo ${broj(i + 1)} od ${broj(delovi.length)}…`);
      let beleske = [];
      try {
        const rez = await izvodZaDeo(sample, { modelId: m.id, deo: delovi[i], izvor, pitanja: sk.pitanja, signal: skriptaKontroler.signal });
        beleske = rez.beleske;
        zamena ||= !rez.izabraniModel;
      } catch (e) {
        if (kraj(e)) { prekid = e.message; break; }
        preskoceno.push(`deo gradiva ${broj(i + 1)}: ${e.message.replace(' Deo je preskočen.', '')}`);
      }
      if ((prekid = obrisana())) break;
      try { await sacuvajIzvod(sk, i, beleske); await izmeniSkriptu(sk, { gotovo: i + 1 }); } catch (e) { prekid = e.message; break; }
      napredak.value = sk.gotovo + sk.odgovoreno.length;
      prikaziSkripte();
    }
  }

  // 2. Odgovori, pitanje po pitanje.
  if (!prekid && !(prekid = obrisana())) {
    let beleske = [];
    try { beleske = await procitajIzvode(sk); } catch (e) { prekid = e.message; }
    for (let br = 1; !prekid && br <= sk.pitanja.length; br++) {
      if (sk.odgovoreno.includes(br)) continue;
      poruka($('skriptaPoruka'), `Claude piše odgovor na pitanje ${broj(br)} od ${broj(sk.pitanja.length)}…`);
      try {
        const { izabraniModel, ...odg } = await napisiOdgovor(sample, {
          modelId: m.id, pitanje: sk.pitanja[br - 1], beleske: beleske.filter(b => b.br === br).map(b => b.beleska),
          slikaDozvoljena: sk.predlozi.length < maxSlika(sk), signal: skriptaKontroler.signal,
        });
        zamena ||= !izabraniModel;
        if ((prekid = obrisana())) break;
        await sacuvajOdgovor(sk, br, odg);
      } catch (e) {
        if (e instanceof GreskaSkladista || kraj(e)) { prekid = e.message; break; }
        preskoceno.push(`pitanje ${broj(br)}: ${e.message.replace(/ (Deo|Pitanje) je preskočen[o]?\./, '').replace(' za ovaj deo', '')}`);
      }
      napredak.value = sk.gotovo + sk.odgovoreno.length;
      prikaziSkripte();
    }
  }

  skriptaKontroler = null;
  $('skriptaOtkazi').hidden = true;
  napredak.hidden = true;
  osveziSkriptuDugme();
  prikaziSkripte();
  const n = sk.pitanja.length;
  const sazetak = `Skripta „${sk.naziv}“: odgovoreno ${broj(sk.odgovoreno.length)} od ${broj(n)}.`
    + (sk.van.length ? ` Za ${spisakBrojeva(sk.van, 'pitanje', 'pitanja')} gradivo nema odgovor, pa je ceo odgovor iz Claude-ovog znanja (označeno).` : '')
    + (sk.dopunjeno.length ? ` Dopuna iz Claude-ovog znanja: ${spisakBrojeva(sk.dopunjeno, 'pitanje', 'pitanja')} (označeno).` : '')
    + (sk.predlozi.length ? ` Claude je predložio ${mnozina(sk.predlozi.length, 'sliku', 'slike', 'slika')}: dodaješ ih dugmetom „Slike“, nije obavezno.` : '')
    + (zamena ? ` ${m.ime} nije bio dostupan za sve poruke, pa je deo uradio drugi Claude model istog nivoa.` : '');
  const ostalo = nadjiSkriptu(sk.id) && nedovrsenaSkripta(sk);
  if (prekid) poruka($('skriptaPoruka'), `${prekid} ${nadjiSkriptu(sk.id) ? sazetak : ''}${ostalo ? ' Urađeno je sačuvano; kasnije klikni „Nastavi“ kod ove skripte.' : ''}`.trim(), 'err');
  else if (preskoceno.length) poruka($('skriptaPoruka'), `${sazetak} Preskočeno: ${preskoceno.join('; ')}. „Nastavi“ ponovo pokušava preskočena pitanja.`, 'warn');
  else poruka($('skriptaPoruka'), `Gotovo. ${sazetak} PDF se pravi dugmetom „PDF“, a kartice dugmetom „Napravi kartice“.`, sk.van.length || sk.dopunjeno.length ? 'warn' : 'ok');
}

// ---- Kartice iz skripte ----
// Odgovori skripte se dele u grupe od nekoliko pitanja i za svaku grupu Claude pravi kartice (claude.js, karticeIzSkripte).
// Špil pamti svoje grupe i koliko ih je urađeno, pa se posle prekida nastavlja dugmetom „Nastavi kartice“. Pitanja bez
// kartica (preskočena, ili odgovorena u skripti posle pravljenja špila) dodaje „Dopuni kartice“.
// izvor špila: { skripta: { id, naziv }, grupe: [{ pitanja: [br…] }], delova, gotovo, preskoceno: [br…] }

const spilSkripte = sk => sviSpilovi().find(s => s.izvor?.skripta?.id === sk.id);
const nazivSpila = sk => /^skripta\b/i.test(sk.naziv) ? sk.naziv.replace(/^skripta/i, 'Kartice') : `Kartice - ${sk.naziv}`;
const nedovrsenSpil = s => s.izvor.gotovo < s.izvor.delova;
// Odgovorena pitanja skripte koja nemaju kartice u gotovom špilu.
function bezKartica(sk, spil) {
  const uGrupama = new Set(spil.izvor.grupe.flatMap(g => g.pitanja));
  return sk.odgovoreno.filter(br => !uGrupama.has(br) || spil.izvor.preskoceno.includes(br));
}

// Odgovori (samo izabrana pitanja) → grupe za Claude-a, redom, do MAX_TOKENA_ZA_KARTICE i MAX_PITANJA_ZA_KARTICE.
function grupeOdgovora(odgovori, brojevi) {
  const grupe = [];
  let tekuca = [], tokena = 0;
  for (const br of [...brojevi].sort((a, b) => a - b)) {
    const o = odgovori[br];
    const t = o ? procenaTokena([o.odgovor, o.dopuna, o.internet?.tekst].filter(Boolean).join('\n')) : 0;
    if (!t) continue;
    if (tekuca.length && (tokena + t > MAX_TOKENA_ZA_KARTICE || tekuca.length >= MAX_PITANJA_ZA_KARTICE)) {
      grupe.push({ pitanja: tekuca });
      tekuca = []; tokena = 0;
    }
    tekuca.push(br); tokena += t;
  }
  if (tekuca.length) grupe.push({ pitanja: tekuca });
  return grupe;
}

async function napraviKartice(sk) {
  if (skriptaKontroler || !sample) return;
  skriptaKontroler = new AbortController();
  osveziSkriptuDugme();
  prikaziSkripte();
  $('skriptaOtkazi').hidden = false;
  const napredak = $('skriptaNapredak');
  const m = model(izborModela.value);
  let spil = spilSkripte(sk), odgovori = {}, prekid = null, zamena = false, napravljeno = 0;
  const preskoceno = [];
  const obrisan = () => !nadji(spil.id) && `Špil „${spil.naziv}“ je obrisan, pa je pravljenje kartica prekinuto.`;
  poruka($('skriptaPoruka'), 'Čitam odgovore iz skripte…');
  try {
    odgovori = await procitajOdgovore(sk);
    if (!spil) {
      const grupe = grupeOdgovora(odgovori, sk.odgovoreno);
      if (!grupe.length) throw new GreskaSkladista('Skripta još nema nijedan odgovor, pa kartice ne mogu da se naprave.');
      const novi = napraviSpil(nazivSpila(sk), { predmet: sk.predmet || '',
        izvor: { skripta: { id: sk.id, naziv: sk.naziv }, grupe, delova: grupe.length, gotovo: 0, preskoceno: [] } });
      spil = novi.spil;
      prikaziSpilove();
      await novi.upis;
    } else if (!nedovrsenSpil(spil)) {   // dopuna: nove grupe za pitanja bez kartica
      const nove = grupeOdgovora(odgovori, bezKartica(sk, spil));
      const izNovih = new Set(nove.flatMap(g => g.pitanja));
      await izmeniIzvor(spil, { ...spil.izvor, grupe: [...spil.izvor.grupe, ...nove], delova: spil.izvor.delova + nove.length,
        preskoceno: spil.izvor.preskoceno.filter(br => !izNovih.has(br)) });
    }
  } catch (e) { prekid = e.message || String(e); }

  if (spil && !prekid) {
    napredak.hidden = false;
    napredak.max = spil.izvor.delova;
    napredak.value = spil.izvor.gotovo;
  }
  for (let i = spil?.izvor.gotovo ?? 0; !prekid && i < (spil?.izvor.delova ?? 0); i++) {
    if ((prekid = obrisan())) break;
    const brojevi = spil.izvor.grupe[i].pitanja.filter(br => odgovori[br]);
    poruka($('skriptaPoruka'), `Claude pravi kartice iz skripte: deo ${broj(i + 1)} od ${broj(spil.izvor.delova)}${napravljeno ? `, do sada ${kartica(napravljeno)}` : ''}…`);
    let nove = [];
    try {
      const rez = await karticeIzSkripte(sample, { modelId: m.id, signal: skriptaKontroler.signal,
        stavke: brojevi.map(br => ({ br, pitanje: sk.pitanja[br - 1], odgovor: odgovori[br] })) });
      zamena ||= !rez.izabraniModel;
      nove = rez.kartice.sort((a, b) => a.br - b.br)
        .map(k => ({ ...novaKartica(k.pitanje, k.odgovor), br: k.br, ...(k.van || sk.van.includes(k.br) ? { van: true } : {}) }));
    } catch (e) {
      if (!(e instanceof GreskaClaude) || e.kraj) { prekid = e.message; break; }
    }
    const bez = brojevi.filter(br => !nove.some(k => k.br === br));
    preskoceno.push(...bez);
    if ((prekid = obrisan())) break;
    try {
      await Promise.all([dodajKartice(spil, nove),
        izmeniIzvor(spil, { ...spil.izvor, gotovo: i + 1, preskoceno: [...new Set([...spil.izvor.preskoceno, ...bez])].sort((a, b) => a - b) })]);
    } catch (e) { prekid = e.message; break; }
    napravljeno += nove.length;
    napredak.value = i + 1;
    prikaziSpilove();
  }

  skriptaKontroler = null;
  $('skriptaOtkazi').hidden = true;
  napredak.hidden = true;
  // Prazan špil se briše, osim ako ima još posla za nastavak.
  if (spil && nadji(spil.id) && !spil.kartice.length && (!spil.izvor.gotovo || !nedovrsenSpil(spil))) await obrisiSpil(spil).catch(() => {});
  const ziv = spil && nadji(spil.id);
  osveziSkriptuDugme();
  prikaziSkripte();
  prikaziSpilove();
  const van = ziv ? spil.kartice.filter(k => k.van).length : 0;
  const sazetak = (ziv ? `U špilu „${spil.naziv}“: ${kartica(spil.kartice.length)}.` : 'Nije napravljena nijedna kartica.')
    + (van ? ` Kartica iz dela odgovora koji nije iz gradiva: ${broj(van)}; označene su, proveri ih.` : '')
    + (preskoceno.length ? ` Bez kartica: ${spisakBrojeva([...new Set(preskoceno)].sort((a, b) => a - b), 'pitanje', 'pitanja')}; ponovo ih pokušava „Dopuni kartice“.` : '')
    + (zamena ? ` ${m.ime} nije bio dostupan za sve delove, pa je deo kartica napravio drugi Claude model istog nivoa.` : '');
  if (prekid) poruka($('skriptaPoruka'), `${prekid}${spil ? ' ' + sazetak : ''}${ziv && nedovrsenSpil(spil) ? ' Urađeno je sačuvano; kasnije klikni „Nastavi kartice“ kod ove skripte.' : ''}`, 'err');
  else poruka($('skriptaPoruka'), `Gotovo. ${sazetak} Kartice su u koraku 4, Špilovi.`, preskoceno.length || van ? 'warn' : 'ok');
}

function prikaziSkripte() {
  if (!spremno) return;
  brojU('brojSkripti', sveSkripte().length);
  $('skripteLista').replaceChildren(...sveSkripte().map(sk => {
    const spil = spilSkripte(sk);
    const { li, dugme, dodaj } = stavka(sk.naziv, [sk.predmet, `odgovoreno ${broj(sk.odgovoreno.length)} od ${broj(sk.pitanja.length)}`,
      sk.gradivo.length > 1 ? `iz ${mnozina(sk.gradivo.length, 'knjige', 'knjige', 'knjiga')}` : '',
      sk.predlozi.length ? `slike ${broj(sk.slike.length)} od ${broj(sk.predlozi.length)}` : '',
      sk.internet?.length ? `sa interneta ${broj(sk.internet.length)}` : '',
      nedovrsenaSkripta(sk) ? 'nije završena' : '', spil ? `kartice u špilu „${spil.naziv}“` : '',
      sk.moje ? '' : 'od vlasnika aplikacije'].filter(Boolean).join(', '));
    const zauzeto = !!skriptaKontroler;
    if (downloads && sk.odgovoreno.length) dugme('PDF', 'tirkizna', b => izveziSkriptu(sk, b));
    // Kartice: svako pravi svoj špil, i iz vlasnikove skripte.
    const dopuna = spil && !nedovrsenSpil(spil) ? bezKartica(sk, spil).length : 0;
    const kartice = !sample || !sk.odgovoreno.length ? '' : !spil ? 'Napravi kartice' : nedovrsenSpil(spil) ? 'Nastavi kartice'
      : dopuna ? `Dopuni kartice (${broj(dopuna)})` : '';
    if (kartice) dugme(kartice, 'zelena', () => napraviKartice(sk)).disabled = zauzeto;
    if (sk.moje && sk.odgovoreno.length) dugme('Dopuni sa interneta', 'zelena', () => otvoriMost(sk));
    if (sk.moje && sk.predlozi.length) dugme(`Slike (${broj(sk.slike.length)}/${broj(sk.predlozi.length)})`, 'plava', () => otvoriSlike(sk));
    if (sk.moje && sample && nedovrsenaSkripta(sk)) dugme('Nastavi', 'zelena', () => { if (!skriptaKontroler) radiSkriptu(sk); }).disabled = zauzeto;
    // Špil kartica iz skripte ostaje i kad se skripta obriše.
    if (sk.moje) dodaj(dugmeObrisi(() => {
      if (slikeZa === sk.id) zatvoriSlike();
      if (mostZa === sk.id) zatvoriMost();
      obrisiSkriptu(sk.id).catch(e => poruka($('skriptaPoruka'), e.message, 'err'));
      prikaziGradivo();
      prikaziSkripte();
    }));
    return li;
  }));
}

async function izveziSkriptu(sk, dugme) {
  dugme.disabled = true;
  poruka($('skriptaPoruka'), 'Pravim PDF…');
  try {
    const [odgovori, slike] = await Promise.all([procitajOdgovore(sk), procitajSlike(sk)]);
    const stavke = sk.pitanja.map((pitanje, i) => {
      const odg = odgovori[i + 1] || null;
      const sl = slike[i + 1];
      return { br: i + 1, pitanje, odgovor: odg, slika: sl && odg ? { ...sl, opis: odg.slika?.opis || '' } : null };
    });
    const blob = await pdfSkripta({ naslov: sk.naziv, predmet: sk.predmet, skup: sk.skup, gradivo: sk.gradivo.map(g => g.ime),
      datum: new Date(sk.napravljena).toLocaleDateString('sr-RS'), stavke });
    poruka($('skriptaPoruka'), '');
    await preuzmi(`${/skripta/i.test(sk.naziv) ? sk.naziv : sk.naziv + ' - skripta za ispit'}.pdf`, blob, 'application/pdf', $('skriptaPoruka'));
  } catch (e) { poruka($('skriptaPoruka'), `PDF nije napravljen: ${e.message || e}`, 'err'); }
  dugme.disabled = false;
}

// ---- Dopuna sa interneta preko Claude četa (vidi most.js) ----

let mostZa = null;   // id skripte koja se dopunjuje
async function otvoriMost(sk) {
  zatvoriSlike();
  mostZa = sk.id;
  $('skriptaMost').hidden = false;
  $('skriptaMostNaslov').textContent = `Dopuna sa interneta: ${sk.naziv}`;
  $('mostOdgovor').value = '';
  $('mostPoruka').value = '';
  try {
    const odgovori = await procitajOdgovore(sk);
    if (mostZa !== sk.id) return;
    $('mostPoruka').value = porukaZaCet(sk, odgovori, maxSlika(sk));
    $('skriptaMost').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (e) { poruka($('skriptaPoruka'), e.message, 'err'); }
}
function zatvoriMost() { $('skriptaMost').hidden = true; mostZa = null; }
$('mostZatvori').addEventListener('click', zatvoriMost);
$('mostKopiraj').addEventListener('click', async () => {
  const tekst = $('mostPoruka').value;
  if (!tekst) return;
  try {
    await navigator.clipboard.writeText(tekst);
    poruka($('skriptaPoruka'), 'Poruka je kopirana. Otvori Claude čet, uključi pretragu interneta i nalepi je.', 'ok');
  } catch {
    $('mostPorukaDetalji').open = true;
    $('mostPoruka').focus();
    $('mostPoruka').select();
    poruka($('skriptaPoruka'), 'Kopiranje nije dozvoljeno u ovom prikazu: poruka je označena ispod, kopiraj je ručno.', 'warn');
  }
});
$('mostUbaci').addEventListener('click', async () => {
  const sk = nadjiSkriptu(mostZa);
  if (!sk) return;
  $('mostUbaci').disabled = true;
  try {
    const dopuna = procitajDopunu($('mostOdgovor').value, sk);
    await sacuvajDopunu(sk, dopuna);
    zatvoriMost();
    prikaziSkripte();
    const brojevi = dopuna.dopune.map(d => d.br).sort((a, b) => a - b);
    poruka($('skriptaPoruka'), [
      brojevi.length ? `Sa interneta su dopunjena ${brojevi.length === 1 ? 'pitanje' : 'pitanja'} ${brojevi.join(', ')}; u PDF-u su u zelenom okviru, sa izvorima.` : '',
      dopuna.slike.length ? `Predloženo slika: ${broj(dopuna.slike.length)}; dodaješ ih dugmetom „Slike“.` : '',
    ].filter(Boolean).join(' '), 'ok');
  } catch (e) { poruka($('skriptaPoruka'), e.message || String(e), 'err'); }
  $('mostUbaci').disabled = false;
});

// ---- Slike: Claude predloži, korisnik doda (aplikacija u Claude-u ne može sama da preuzme sliku sa interneta) ----

let slikeZa = null;   // id skripte čije se slike menjaju
async function otvoriSlike(sk) {
  zatvoriMost();
  slikeZa = sk.id;
  $('skriptaSlike').hidden = false;
  $('skriptaSlikeNaslov').textContent = `Slike: ${sk.naziv}`;
  $('skriptaSlikeLista').replaceChildren();
  try {
    const [odgovori, slike] = await Promise.all([procitajOdgovore(sk), procitajSlike(sk)]);
    if (slikeZa !== sk.id) return;
    $('skriptaSlikeLista').replaceChildren(...sk.predlozi.filter(br => odgovori[br]?.slika).map(br => redSlike(sk, br, odgovori[br].slika, slike[br])));
    $('skriptaSlike').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (e) { poruka($('skriptaPoruka'), e.message, 'err'); }
}
function zatvoriSlike() { $('skriptaSlike').hidden = true; slikeZa = null; }
$('skriptaSlikeZatvori').addEventListener('click', zatvoriSlike);

function redSlike(sk, br, predlog, slika) {
  const li = document.createElement('li');
  li.className = 'stavka';
  li.innerHTML = '<div class="ime"></div><div class="dugmad"></div>';
  if (slika) li.prepend(Object.assign(document.createElement('img'), { src: slika.podaci, alt: predlog.opis }));
  li.querySelector('.ime').append(`${br}. ${predlog.opis}`, Object.assign(document.createElement('small'), { textContent: sk.pitanja[br - 1] }));
  // Predlog iz četa ima tačnu adresu slike; Claude iz aplikacije samo pojam za pretragu.
  const trazi = Object.assign(document.createElement('a'), {
    className: 'btn', textContent: predlog.url ? 'Otvori sliku' : 'Potraži', target: '_blank', rel: 'noopener',
    href: predlog.url || `https://commons.wikimedia.org/w/index.php?search=${encodeURIComponent(predlog.pretraga)}&title=Special:MediaSearch&type=image`,
  });
  const dodaj = document.createElement('label');
  dodaj.className = 'filebtn plava';
  dodaj.append(slika ? 'Zameni' : 'Dodaj sliku', Object.assign(document.createElement('input'), { type: 'file', accept: 'image/jpeg,image/png,image/webp,image/gif' }));
  dodaj.querySelector('input').addEventListener('change', async e => {
    const fajl = e.target.files[0];
    e.target.value = '';
    if (!fajl) return;
    try {
      poruka($('skriptaPoruka'), 'Dodajem sliku…');
      await sacuvajSliku(sk, br, await pripremiSliku(fajl));
      poruka($('skriptaPoruka'), `Slika je dodata uz pitanje ${br}.`, 'ok');
      prikaziSkripte();
      otvoriSlike(sk);
    } catch (greska) { poruka($('skriptaPoruka'), greska.message || String(greska), 'err'); }
  });
  li.querySelector('.dugmad').append(trazi, dodaj);
  if (slika) {
    const ukloni = Object.assign(document.createElement('button'), { type: 'button', className: 'btn crvena', textContent: 'Ukloni' });
    ukloni.addEventListener('click', async () => {
      try { await obrisiSliku(sk, br); prikaziSkripte(); otvoriSlike(sk); } catch (greska) { poruka($('skriptaPoruka'), greska.message, 'err'); }
    });
    li.querySelector('.dugmad').append(ukloni);
  }
  return li;
}

// Slika → JPEG (data URL) koji staje u jedan dokument baze: najviše 1200 px, smanjuje se dok ne bude ispod ~190 KB.
async function pripremiSliku(fajl) {
  let bitmapa;
  try { bitmapa = await createImageBitmap(fajl); } catch { throw new Error('Ova slika ne može da se pročita. Probaj JPG ili PNG.'); }
  let strana = Math.min(1200, Math.max(bitmapa.width, bitmapa.height));
  for (let pokusaj = 0; pokusaj < 6; pokusaj++) {
    const k = strana / Math.max(bitmapa.width, bitmapa.height);
    const c = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(bitmapa.width * k)), height: Math.max(1, Math.round(bitmapa.height * k)) });
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bitmapa, 0, 0, c.width, c.height);
    for (const kvalitet of [0.85, 0.72, 0.6]) {
      const podaci = c.toDataURL('image/jpeg', kvalitet);
      if (podaci.length < 190000) return { podaci, sirina: c.width, visina: c.height };
    }
    strana = Math.round(strana * 0.75);
  }
  throw new Error('Slika je prevelika. Probaj manju.');
}

// ---------- 4. Špilovi ----------

// Špilovi grupisani po predmetu (abecedno, „Bez predmeta“ na kraju); u grupi najnoviji prvi.
function prikaziSpilove() {
  if (!spremno) return;
  prikaziGradivo();   // predmet gradiva dolazi iz skripti i starih špilova
  $('predmetiLista').replaceChildren(...predmeti().map(p => new Option(p)));
  const spilovi = sviSpilovi();
  brojU('brojSpilova', spilovi.length);
  const lista = $('spilovi');
  lista.replaceChildren();
  prikaziDeljeneSpilove();
  if (!spilovi.length) {
    const li = document.createElement('li');
    li.className = 'prazno';
    li.textContent = 'Još nema špilova. Napravi ih iz skripte (korak 3) ili uvezi CSV.';
    lista.append(li);
    return;
  }
  const grupe = new Map();
  for (const s of spilovi) grupe.set(s.predmet || '', [...(grupe.get(s.predmet || '') || []), s]);
  const redosled = [...grupe.keys()].sort((a, b) => !a - !b || a.localeCompare(b, 'sr'));
  for (const predmet of redosled) {
    if (redosled.length > 1 || predmet) lista.append(Object.assign(document.createElement('li'), { className: 'grupa', textContent: predmet || 'Bez predmeta' }));
    for (const s of grupe.get(predmet)) lista.append(redSpila(s));
  }
}

// Vlasnikovi špilovi (za ostale): „Dodaj sebi“ pravi korisnikov špil sa njegovim napretkom; posle se dodaju samo nove kartice.
function prikaziDeljeneSpilove() {
  const lista = deljeniSpiskovi();
  $('odVlasnika').hidden = !lista.length;
  $('odVlasnikaLista').replaceChildren(...lista.map(d => {
    const { li, dodaj } = stavka(d.naziv, [d.predmet, kartica(d.kartice.length), d.pitanja && `ispitna pitanja „${d.pitanja.naziv}“`].filter(Boolean).join(', '));
    const nove = noveZaMene(d);
    const b = Object.assign(document.createElement('button'), {
      type: 'button', className: `btn ${nove === 0 ? '' : 'zelena'}`.trim(), disabled: nove === 0,
      textContent: nove === null ? 'Dodaj sebi' : nove ? `Dodaj nove (${broj(nove)})` : 'Dodato',
    });
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        const n = await dodajSebi(d);
        poruka($('spiloviPoruka'), `Dodato u tvoje špilove: ${kartica(n)} iz „${d.naziv}“.`, 'ok');
      } catch (e) { poruka($('spiloviPoruka'), e.message, 'err'); }
      prikaziSpilove();
    });
    dodaj(b);
    return li;
  }));
}

function redSpila(s) {
  const danas = redZaUcenje(s.kartice).length;
  const li = document.createElement('li');
  li.className = 'spil';
  li.innerHTML = '<div class="ime"></div><div class="dugmad"></div>';
  // Špil iz skripte, ili stari špil napravljen direktno iz PDF-a (pre skripti; uči se isto, ali se više ne nastavlja).
  const iz = s.izvor?.skripta ? 'skripte' : 'PDF-a';
  const delimicno = s.izvor && s.izvor.gotovo < s.izvor.delova ? `, napravljeno iz ${broj(s.izvor.gotovo)} od ${odDelova(s.izvor.delova)} ${iz}` : '';
  const poreklo = s.izvor?.skripta ? `, iz skripte „${s.izvor.skripta.naziv}“` : s.izvor?.pitanja ? `, iz ispitnih pitanja „${s.izvor.pitanja.naziv}“` : '';
  li.querySelector('.ime').append(s.naziv, Object.assign(document.createElement('small'), {
    textContent: `${kartica(s.kartice.length)}, za ponavljanje sada: ${broj(danas)}${delimicno}${poreklo}`,
  }));
  const dugme = (tekst, boja, radnja, iskljuceno = false) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: `btn ${boja}`.trim(), textContent: tekst, disabled: iskljuceno });
    b.addEventListener('click', () => radnja(b));
    li.querySelector('.dugmad').append(b);
  };
  dugme('Uči', 'zelena', () => pocniUcenje(s.id), !danas);
  dugme('Kartice', 'plava', () => otvoriIzmenu(s.id));
  if (downloads) dugme('Izvezi CSV', '', () => preuzmi(`${s.naziv}.csv`, uCsv(s.kartice), 'text/csv;charset=utf-8', $('spiloviPoruka')));
  if (downloads && s.izvor?.pitanja) dugme('Pitanja i odgovori (PDF)', '', b => izveziPdf(s, b));
  li.querySelector('.dugmad').append(dugmeObrisi(() => {
    if (izmenaId === s.id) { $('izmena').hidden = true; izmenaId = null; }
    if (ucenje?.spilId === s.id) zavrsiUcenje();
    obrisiSpil(s).catch(e => poruka($('spiloviPoruka'), e.message, 'err'));
    prikaziSpilove();
    prikaziSkripte();   // kod skripte se opet nudi „Napravi kartice“
  }));
  return li;
}

$('uvozCsv').addEventListener('change', async e => {
  const fajl = e.target.files[0];
  e.target.value = '';
  if (!fajl || !spremno) return;
  const kartice = izCsv(await fajl.text());
  if (!kartice.length) { poruka($('spiloviPoruka'), 'U fajlu nema kartica. Očekuje se red „pitanje;odgovor“ (može i zarez ili tab).', 'err'); return; }
  const { spil, upis } = napraviSpil(fajl.name.replace(/\.(csv|tsv|txt)$/i, ''));
  const kraj = Promise.all([upis, dodajKartice(spil, kartice)]);
  prikaziSpilove();
  try {
    await kraj;
    poruka($('spiloviPoruka'), `Uvezeno: ${kartica(kartice.length)}.`, 'ok');
  } catch (greska) { poruka($('spiloviPoruka'), greska.message, 'err'); }
});

// Rezervna kopija: sve korisnikovo u jednom JSON fajlu, i vraćanje (samo ono čega ovde nema).
// Gde preuzimanje fajlova nije dozvoljeno (npr. gost samo za gledanje), kopija ide u clipboard, pa se nalepi u belešku.
$('kopijaIzvoz').addEventListener('click', async () => {
  try {
    const tekst = JSON.stringify(await rezervnaKopija());
    if (downloads) {
      const datum = new Date().toLocaleDateString('sv');   // GGGG-MM-DD
      await preuzmi(`Fles kartice kopija ${datum}.json`, tekst, 'application/json', $('spiloviPoruka'));
    } else {
      await navigator.clipboard.writeText(tekst);
      poruka($('spiloviPoruka'), 'Rezervna kopija je kopirana. Nalepi je u belešku ili fajl i sačuvaj; vraća se pod „Vrati iz kopije nalepljenog teksta“.', 'ok');
    }
  } catch (e) { poruka($('spiloviPoruka'), `Kopija nije napravljena: ${e.message || e}`, 'err'); }
});

$('kopijaUvoz').addEventListener('change', async e => {
  const fajl = e.target.files[0];
  e.target.value = '';
  if (fajl && spremno) vratiIzTeksta(await fajl.text());
});
$('kopijaVrati').addEventListener('click', () => { if (spremno && $('kopijaTekst').value.trim()) vratiIzTeksta($('kopijaTekst').value); });

async function vratiIzTeksta(tekst) {
  poruka($('spiloviPoruka'), 'Vraćam iz kopije…');
  try {
    let kopija;
    try { kopija = JSON.parse(tekst); } catch { throw new Error('Ovo nije rezervna kopija ove aplikacije.'); }
    const n = await vratiKopiju(kopija);
    $('kopijaTekst').value = '';
    prikaziSpilove();
    prikaziSkupove();
    prikaziSkripte();
    const delovi = [n.spilova && `špilova: ${broj(n.spilova)}`, n.gradiva && `gradiva: ${broj(n.gradiva)}`, n.skupova && `skupova pitanja: ${broj(n.skupova)}`, n.skripti && `skripti: ${broj(n.skripti)}`].filter(Boolean);
    poruka($('spiloviPoruka'), delovi.length ? `Vraćeno iz kopije: ${delovi.join(', ')}.` : 'Sve iz kopije već postoji ovde; ništa nije dodato.', 'ok');
  } catch (greska) { poruka($('spiloviPoruka'), greska.message, 'err'); }
}

// Stari špil iz ispitnih pitanja (pre skripti): PDF sa pitanjima i celim odgovorima (bez celog odgovora: kartice tog pitanja).
async function izveziPdf(s, dugme) {
  const p = s.izvor.pitanja;
  dugme.disabled = true;
  poruka($('spiloviPoruka'), 'Pravim PDF…');
  try {
    const stavke = p.lista.map((pitanje, i) => ({
      br: i + 1, pitanje,
      odgovor: (p.odgovori?.[i + 1] || []).join('\n\n'),
      van: (p.van || []).includes(i + 1),
      kartice: s.kartice.filter(k => k.br === i + 1),
    }));
    const odgovoreno = stavke.filter(x => x.odgovor || x.kartice.length).length;
    const podnaslov = [s.predmet, `ispitna pitanja „${p.naziv}“`, `odgovoreno ${odgovoreno} od ${p.lista.length}`,
      new Date().toLocaleDateString('sr-RS')].filter(Boolean).join(' · ');
    const blob = await pdfPitanja({ naslov: s.naziv, podnaslov, stavke });
    poruka($('spiloviPoruka'), '');
    await preuzmi(`${s.naziv} - pitanja i odgovori.pdf`, blob, 'application/pdf', $('spiloviPoruka'));
  } catch (e) { poruka($('spiloviPoruka'), `PDF nije napravljen: ${e.message || e}`, 'err'); }
  dugme.disabled = false;
}

// Fajl za korisnika (CSV, tekst, kopija, PDF) kroz Claude-ovo preuzimanje; korisnik ga potvrđuje. Ime: samo slova,
// brojevi, razmak i . _ - (dvotačka postaje crtica).
async function preuzmi(ime, sadrzaj, tip, el) {
  if (!downloads) return;
  const cisto = ime.replace(/:/g, ' -').replace(/[^\p{L}\p{N} ._-]/gu, ' ').replace(/\s+/g, ' ').trim();
  try {
    await downloads.save({ filename: cisto, data: sadrzaj instanceof Blob ? sadrzaj : new Blob([sadrzaj], { type: tip }) });
  } catch (e) {
    if (e?.code !== 'cancelled' && e?.code !== 'declined') poruka(el, `Fajl nije sačuvan (${e?.code || e?.message || e}).`, 'err');
  }
}

// ---------- Izmena kartica ----------

let izmenaId = null;
let prikazane = new Set();   // kartice koje su bile u spisku kad je otvoren; one koje Claude doda posle toga se ne diraju

function otvoriIzmenu(id) {
  const s = nadji(id);
  if (!s) return;
  izmenaId = id;
  prikazane = new Set(s.kartice.map(k => k.id));
  $('izmenaPredmet').value = s.predmet;
  $('izmenaNaslov').textContent = `Kartice: ${s.naziv}`;
  $('izmenaLista').replaceChildren(...s.kartice.map(redIzmene));
  $('izmena').hidden = false;
  $('izmena').scrollIntoView({ behavior: 'smooth' });
}

function redIzmene(k) {
  const li = document.createElement('li');
  li.dataset.id = k.id;
  const polje = (vrednost, naziv) => Object.assign(document.createElement('textarea'), { value: vrednost, ariaLabel: naziv });
  const obrisi = Object.assign(document.createElement('button'), { type: 'button', className: 'btn crvena', textContent: 'Obriši' });
  obrisi.addEventListener('click', () => li.remove());
  li.append(polje(k.pitanje, 'Pitanje'), polje(k.odgovor, 'Odgovor'), obrisi);
  return li;
}

$('izmenaDodaj').addEventListener('click', () => {
  const li = redIzmene(novaKartica('', ''));
  $('izmenaLista').prepend(li);
  li.querySelector('textarea').focus();
});
$('izmenaZatvori').addEventListener('click', () => { $('izmena').hidden = true; izmenaId = null; });
$('izmenaSacuvaj').addEventListener('click', () => {
  const s = nadji(izmenaId);
  if (!s) poruka($('spiloviPoruka'), 'Ovaj špil je u međuvremenu obrisan.', 'err');
  else {
    // Napredak u učenju se uzima iz špila sada (ako je kartica ocenjena dok je spisak bio otvoren), a tekst iz spiska.
    // Kartice koje je Claude dodao dok je spisak bio otvoren ostaju na kraju.
    const sada = new Map(s.kartice.map(k => [k.id, k]));
    const izSpiska = [...$('izmenaLista').children].map(li => {
      const [p, o] = li.querySelectorAll('textarea');
      const k = sada.get(li.dataset.id) || novaKartica('', '');
      return { ...k, id: li.dataset.id, pitanje: p.value.trim(), odgovor: o.value.trim() };
    }).filter(k => k.pitanje && k.odgovor);
    Promise.all([
      zameniKartice(s, [...izSpiska, ...s.kartice.filter(k => !prikazane.has(k.id))]),
      izmeniPredmet(s, $('izmenaPredmet').value.trim()),
    ]).catch(e => poruka($('spiloviPoruka'), e.message, 'err'));
  }
  $('izmena').hidden = true;
  izmenaId = null;
  prikaziSpilove();
});

// ---------- Učenje ----------
// Preko celog ekrana, kao Instagram Reels: kartice stoje jedna ispod druge, svaka visoka kao ekran. Na dnu niza je
// kartica koja se uči: prvo prevlačenje nagore (točkić, strelica nadole, razmak) prikazuje njen odgovor, a na sledeću
// se prelazi tek ocenom (jedno od četiri dugmeta ili 1–4), koja karticu čuva i sama dodaje i prikazuje sledeću.
// Nagore se vide već ocenjene kartice, sa ocenom.

let ucenje = null;   // { spilId, slajdovi: [{ el, kartica, stanje: 'novo' | 'okrenuta' | 'ocenjena' | 'kraj' }], trenutni, uradjeno }
const glatko = () => matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';

function pocniUcenje(spilId) {
  ucenje = { spilId, slajdovi: [], trenutni: 0, uradjeno: 0 };
  poruka($('ucenjePoruka'), '');
  $('ucenjeNiz').replaceChildren();
  $('ucenje').hidden = false;
  document.documentElement.classList.add('ucenje-otvoreno');   // strana ispod se ne pomera
  $('ucenjeNiz').scrollTop = 0;
  dodajSledecu();
  oznaciTrenutni();
  $('ucenjeNiz').focus({ preventScroll: true });
}

function zavrsiUcenje() {
  $('ucenje').hidden = true;
  document.documentElement.classList.remove('ucenje-otvoreno');
  ucenje = null;
  prikaziSpilove();
}

// Na dno niza dolazi prva kartica iz reda za učenje, ili „Gotovo“ kad je nema.
function dodajSledecu() {
  const s = nadji(ucenje.spilId);
  const k = s ? redZaUcenje(s.kartice)[0] : null;
  const sl = { el: document.createElement('article'), kartica: k, stanje: k ? 'novo' : 'kraj' };
  ucenje.slajdovi.push(sl);
  $('ucenjeNiz').append(sl.el);
  nacrtaj(sl);
  stanjeUcenja();
}

// „Gotovo“ na dnu postaje kartica kad neka dospe dok je učenje otvoreno (npr. kartica sa „Opet“ posle 10 minuta).
function osveziKraj() {
  const sl = ucenje.slajdovi.at(-1);
  const s = nadji(ucenje.spilId);
  const k = sl.stanje === 'kraj' && s ? redZaUcenje(s.kartice)[0] : null;
  if (k) { Object.assign(sl, { kartica: k, stanje: 'novo' }); nacrtaj(sl); }
  stanjeUcenja();
}

function oznaciTrenutni() {
  const sl = ucenje.slajdovi[ucenje.trenutni];
  ucenje.slajdovi.forEach((x, i) => x.el.classList.toggle('trenutni', i === ucenje.trenutni));
  // Fokus ostao na dugmetu kartice koja je otišla sa ekrana: tastatura (razmak, 1–4) važi za karticu na ekranu.
  if (document.activeElement?.closest('.slajd') && !sl.el.contains(document.activeElement)) $('ucenjeNiz').focus({ preventScroll: true });
}

function stanjeUcenja() {
  const s = nadji(ucenje.spilId);
  $('ucenjeNaslov').textContent = s?.naziv || 'Učenje';
  const delovi = [`Preostalo: ${broj(s ? redZaUcenje(s.kartice).length : 0)}`];
  if (ucenje.uradjeno) delovi.push(`ponovljeno: ${broj(ucenje.uradjeno)}`);
  $('ucenjeStanje').textContent = delovi.join(', ');
}

// Tekst kao element: [klasa, tekst] ili [klasa, tekst za dodir, tekst za miš] (vidi se onaj koji odgovara uređaju).
function natpis(klasa, dodir, mis) {
  const el = Object.assign(document.createElement(mis ? 'p' : 'div'), { className: klasa });
  if (!mis) el.textContent = dodir;
  else el.append(Object.assign(document.createElement('span'), { className: 'dodir', textContent: dodir }),
    Object.assign(document.createElement('span'), { className: 'mis', textContent: mis }));
  return el;
}

function nacrtaj(sl) {
  const el = sl.el, k = sl.kartica;
  el.className = `slajd ${sl.stanje}` + (ucenje.slajdovi.indexOf(sl) === ucenje.trenutni ? ' trenutni' : '');
  const lice = Object.assign(document.createElement('div'), { className: 'kartica' });
  const dole = Object.assign(document.createElement('div'), { className: 'dole' });
  el.replaceChildren(lice, dole);
  if (sl.stanje === 'kraj') {
    lice.append(natpis('pitanje', ucenje.uradjeno ? `Gotovo za sada. Ponovljeno: ${broj(ucenje.uradjeno)}.` : 'Nema kartica za ponavljanje.'));
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'btn zelena', textContent: 'Završi učenje' });
    b.addEventListener('click', zavrsiUcenje);
    dole.append(b);
    return;
  }
  if (k.van) lice.append(natpis('oznaka-van', 'Odgovor nije iz gradiva (napisao ga je Claude): proveri ga.'));
  lice.append(natpis('pitanje', k.pitanje));
  if (sl.stanje === 'novo') {
    lice.addEventListener('click', () => prikaziOdgovor(sl));   // i dodir na karticu prikazuje odgovor
    dole.append(natpis('uputstvo', 'Prevuci nagore za odgovor', 'Točkić, strelica ↓ ili razmak za odgovor'));
    return;
  }
  lice.append(natpis('odgovor', k.odgovor));
  if (sl.stanje === 'okrenuta') {
    const ocene = Object.assign(document.createElement('div'), { className: 'ocene' });
    ocene.append(...OCENE.map((o, i) => {
      const b = Object.assign(document.createElement('button'), { type: 'button', className: `btn ${o.boja}`, textContent: `${i + 1}. ${o.naziv}` });
      b.append(Object.assign(document.createElement('small'), { textContent: opisRazmaka(k, o.ocena) }));
      b.addEventListener('click', () => oceniSlajd(sl, o.ocena));
      return b;
    }));
    dole.append(ocene, natpis('uputstvo', 'Oceni karticu da pređeš na sledeću'));
  } else dole.append(natpis('ocenjeno', sl.opisOcene), natpis('uputstvo', 'Prevuci nagore za sledeću', 'Točkić, strelica ↓ ili razmak za sledeću'));
}

function prikaziOdgovor(sl) {
  if (sl?.stanje !== 'novo') return;
  sl.stanje = 'okrenuta';
  nacrtaj(sl);
}

function oceniSlajd(sl, ocena) {
  if (sl?.stanje !== 'okrenuta') return;
  const s = nadji(ucenje.spilId);
  sl.opisOcene = `Ocena: ${OCENE.find(o => o.ocena === ocena).naziv}. Ponovo za ${opisRazmaka(sl.kartica, ocena)}.`;
  if (s) sacuvajKarticu(s, oceni(sl.kartica, ocena)).catch(e => poruka($('ucenjePoruka'), e.message, 'err'));
  sl.stanje = 'ocenjena';
  ucenje.uradjeno++;
  // Kliknuto dugme nestaje: tastatura dalje važi za niz. Sledeća kartica se doda ispod, a dolazi tek pokretom nadole.
  if (!document.activeElement || document.activeElement === document.body || sl.el.contains(document.activeElement)) $('ucenjeNiz').focus({ preventScroll: true });
  nacrtaj(sl);
  dodajSledecu();
}

// Pokret nadole (prevlačenje nagore, točkić, strelica): na kartici koja se uči prikazuje odgovor, a dok nije ocenjena
// ne vodi dalje, nego podseća na ocene; na ocenjenoj kartici vodi na sledeću.
function dalje() {
  const sl = ucenje.slajdovi[ucenje.trenutni];
  if (sl.stanje === 'novo') prikaziOdgovor(sl);
  else if (sl.stanje === 'okrenuta') {
    const ocene = sl.el.querySelector('.ocene');
    ocene.classList.remove('podseti');
    void ocene.offsetWidth;   // animacija ispočetka i kad se ponovi
    ocene.classList.add('podseti');
  } else idiNa(ucenje.trenutni + 1);
}

function idiNa(i) {
  if (!ucenje || i < 0 || i >= ucenje.slajdovi.length) return;
  const niz = $('ucenjeNiz');
  niz.scrollTo({ top: i * niz.clientHeight, behavior: glatko() });   // svaki slajd je visok kao niz
}

// Koji je slajd na ekranu: posle svakog pomeranja niza (prevlačenje, točkić, strelice).
$('ucenjeNiz').addEventListener('scroll', () => {
  if (!ucenje) return;
  const niz = $('ucenjeNiz');
  const i = Math.min(ucenje.slajdovi.length - 1, Math.max(0, Math.round(niz.scrollTop / niz.clientHeight)));
  if (i !== ucenje.trenutni) { ucenje.trenutni = i; oznaciTrenutni(); }
}, { passive: true });

// Dugačak tekst na kartici se prvo pomera sam: pokret ide kartici dok ona u tom smeru ima još teksta.
const karticaSePomera = (cilj, dole) => {
  const lice = cilj.closest?.('.kartica');
  return !!lice && (dole ? lice.scrollTop + lice.clientHeight < lice.scrollHeight - 1 : lice.scrollTop > 0);
};

// Telefon: niz pomera sam pregledač (ranije kartice), a kartica koja se uči je poslednja, pa ispod nje nema kuda;
// prevlačenje nagore na njoj je zato „dalje“ (odgovor, ili podsetnik na ocene).
const dodir = { y: null };
$('ucenjeNiz').addEventListener('touchstart', e => {
  const niz = $('ucenjeNiz');
  const naDnu = ucenje && ucenje.trenutni === ucenje.slajdovi.length - 1 && niz.scrollTop + niz.clientHeight >= niz.scrollHeight - 2;
  dodir.y = naDnu && e.touches.length === 1 && !karticaSePomera(e.target, true) ? e.touches[0].clientY : null;
}, { passive: true });
$('ucenjeNiz').addEventListener('touchend', e => {
  if (dodir.y === null || !ucenje) return;
  if (dodir.y - e.changedTouches[0].clientY > 40) dalje();
  dodir.y = null;
}, { passive: true });

// Točkić miša i dodirna tabla na računaru: jedan pokret (ili jedan zamah po tabli, sa inercijom) je jedan korak;
// sledeći pokret važi posle kratke pauze (150 ms bez pomeraka). Pregledač bi sam pomerio niz za samo deo ekrana.
const tockic = { zbir: 0, zakljucan: false, tajmer: 0 };
$('ucenjeNiz').addEventListener('wheel', e => {
  if (!ucenje || e.ctrlKey || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;   // ctrl: uvećanje strane
  if (karticaSePomera(e.target, e.deltaY > 0)) return;
  e.preventDefault();
  clearTimeout(tockic.tajmer);
  tockic.tajmer = setTimeout(() => { tockic.zakljucan = false; tockic.zbir = 0; }, 150);   // inercija šalje pomerake na ~16 ms
  if (tockic.zakljucan) return;
  tockic.zbir += e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1);
  if (Math.abs(tockic.zbir) < 40) return;
  tockic.zakljucan = true;
  if (tockic.zbir > 0) dalje(); else idiNa(ucenje.trenutni - 1);
}, { passive: false });

$('zavrsiUcenje').addEventListener('click', zavrsiUcenje);
// Tastatura: strelica nadole, PageDown, razmak i Enter su „dalje“, strelica nagore i PageUp vode na raniju karticu,
// 1–4 ocenjuju, Escape završava učenje.
document.addEventListener('keydown', e => {
  if (!ucenje || $('ucenje').hidden || e.target.closest('input, textarea, select') || e.ctrlKey || e.metaKey || e.altKey) return;
  const naDugmetu = e.target.closest('button');
  if (['ArrowDown', 'PageDown', ' '].includes(e.key) || (e.key === 'Enter' && !naDugmetu)) { e.preventDefault(); dalje(); }
  else if (e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); idiNa(ucenje.trenutni - 1); }
  else if (/^[1-4]$/.test(e.key)) oceniSlajd(ucenje.slajdovi[ucenje.trenutni], OCENE[Number(e.key) - 1].ocena);
  else if (e.key === 'Escape') zavrsiUcenje();
});

pokreni();
// Kartice dospevaju dok je strana otvorena: spisak špilova (broj za ponavljanje, dugme „Uči“) se osvežava svakog minuta.
setInterval(() => { if (!document.hidden) { prikaziSpilove(); if (ucenje) osveziKraj(); } }, 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) prikaziSpilove(); });
