// Tok aplikacije: PDF → sređen tekst → kartice (Claude, na nalogu korisnika) → špil → učenje.
// Aplikacija radi kao artifakt na claude.ai: Claude-a pita kroz mogućnost „sample“, špilove čuva u bazi artifakta („db“),
// a fajlove daje kroz „downloads“. Otvorena bilo gde drugde (npr. GitHub Pages) samo upućuje na Claude.
import { ocistiDokument, proveraOcr, podeliNaDelove, poglavlja } from './tekst.js';
import { MODELI, model, karticeZaDeo, GreskaClaude } from './claude.js';
import { novaKartica, oceni, redZaUcenje, opisRazmaka, OCENE } from './ucenje.js';
import { povezi, ucitaj, sviSpilovi, nadji, predmeti, napraviSpil, izmeniPredmet, izmeniIzvor, svoGradivo, sacuvajGradivo, procitajGradivo, obrisiGradivo, dodajKartice, sacuvajKarticu, zameniKartice, obrisiSpil, uCsv, izCsv } from './skladiste.js';

const $ = id => document.getElementById(id);
const MAX_TOKENA_PO_DELU = 8000;   // jedan deo = jedan zahtev Claude-u; manji delovi = ujednačenije kartice
const broj = n => n.toLocaleString('sr-RS');
// Srpska množina posle broja: 1, 21… / 2–4, 22–24… / ostalo (i 11–14).
const mnozina = (n, jedan, dva, pet) => `${broj(n)} ${n % 10 === 1 && n % 100 !== 11 ? jedan : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? dva : pet}`;
const deo = n => mnozina(n, 'deo', 'dela', 'delova');   // ostao je 1 deo, 2 dela, 5 delova
const odDelova = n => mnozina(n, 'dela', 'dela', 'delova');   // od 1 dela, 2 dela, 5 delova
const kartica = n => mnozina(n, 'kartica', 'kartice', 'kartica');   // 1 kartica, 2 kartice, 5 kartica, 21 kartica

function poruka(el, tekst, vrsta = '') {
  el.hidden = !tekst;
  el.textContent = tekst || '';
  el.className = 'msg' + (vrsta ? ' ' + vrsta : '');
}

// Kratak otisak teksta (FNV-1a): isti PDF daje isti otisak, pa se prepozna špil čije pravljenje je prekinuto.
function otisak(tekst) {
  let h = 0x811c9dc5;
  for (let i = 0; i < tekst.length; i++) h = Math.imul(h ^ tekst.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36) + '-' + tekst.length.toString(36);
}

// ---------- Veza sa Claude-om ----------

let sample = null, downloads = null, spremno = false;

async function pokreni() {
  const claude = window.claude;
  if (!claude?.use) { vanClaudea(); return; }
  try {
    const [s, d, baza] = await Promise.all([claude.use('sample'), claude.use('downloads'), povezi(claude)]);
    sample = s; downloads = d;
    if (!baza) {
      poruka($('vezaPoruka'), 'Za čuvanje špilova prijavi se na claude.ai i otvori aplikaciju tamo.', 'err');
      sakrijOstalo();
      return;
    }
    await ucitaj();
  } catch (e) {
    poruka($('vezaPoruka'), `Špilovi ne mogu da se učitaju (${e?.code || e?.message || e}). Osveži stranu.`, 'err');
    sakrijOstalo();
    return;
  }
  spremno = true;
  $('veza').hidden = true;
  prikaziGradivo();
  $('preuzmiTekst').hidden = !downloads;
  if (!sample) poruka($('pdfPoruka'), 'Claude nije dostupan u ovom prikazu, pa se kartice ne mogu praviti. Učenje i uvoz CSV-a rade.', 'warn');
  prikaziSpilove();
  osveziDugme();
}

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

// ---------- 1. PDF → sređen tekst ----------

// Pročitan PDF i izbor poglavlja: { ime, pdf (otisak celog teksta), poglavlja: [{ naslov, tekst, tokena, otisak }],
// iskoriscena: Set(otisaka poglavlja koja su već u špilovima), sveVidljivo, izabrana: Set(indeksa), tekst, delovi, tokena,
// otisak (izabranog teksta) }. Tekst, delovi i otisak su samo od izabranih poglavlja. Svaka promena pravi nov objekat, pa pravljenje kartica koje je
// počelo radi sa svojom kopijom: ne smetaju mu ni novi PDF ni drugi izbor poglavlja.
let dokument = null;

function izaberi(dok, izabrana) {
  const tekst = dok.poglavlja.filter((_, i) => izabrana.has(i)).map(p => p.tekst).join('\n');
  const delovi = podeliNaDelove(tekst, MAX_TOKENA_PO_DELU);
  const tokena = [...izabrana].reduce((n, i) => n + dok.poglavlja[i].tokena, 0);
  return { ...dok, izabrana, tekst, delovi, tokena, otisak: otisak(tekst) };
}

pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';

$('pdf').addEventListener('change', async e => {
  const fajl = e.target.files[0];
  e.target.value = '';
  if (!fajl) return;
  dokument = null;
  $('pdfRezultat').hidden = true;
  $('pdfIme').textContent = fajl.name;
  $('pdfIme').classList.remove('prazno');
  poruka($('pdfPoruka'), 'Čitam PDF…');
  if (!kontroler) poruka($('pravljenjePoruka'), '');   // poruka posla koji traje ostaje
  const napredak = $('citanjeNapredak');
  napredak.hidden = false;
  napredak.removeAttribute('value');
  try {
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
      if (i % 20 === 0) poruka($('pdfPoruka'), `Čitam PDF… strana ${i} od ${pdf.numPages}`);
    }
    await pdf.destroy();
    const rez = ocistiDokument(strane);
    const ocr = proveraOcr(rez);
    if (!ocr.ok) { poruka($('pdfPoruka'), ocr.razlog, 'err'); return; }
    const opis = {
      ime: fajl.name.replace(/\.pdf$/i, ''),
      brojStrana: rez.brojStrana,
      usteda: Math.max(0, Math.round((1 - rez.tekst.length / Math.max(1, sirovo)) * 100)),
      upozorenje: rez.prazneStrane.length
        ? `Strane bez teksta (preskočene): ${skratiSpisak(rez.prazneStrane)}. Ako na njima ima gradiva, PDF nije potpuno OCR-ovan.`
        : '',
      izbaceno: rez.izbaceno,
    };
    otvoriTekst(rez.tekst, opis);
    // Sređen tekst ide u gradivo, da sledeći put ne mora PDF.
    const id = dokument.pdf;
    sacuvajGradivo(id, rez.tekst, opis)
      .then(() => { prikaziGradivo(); poruka($('gradivoPoruka'), `„${opis.ime}“ je sačuvano u gradivu.`, 'ok'); })
      .catch(e => poruka($('gradivoPoruka'), `Gradivo nije sačuvano: ${e.message}`, 'err'));
  } catch (greska) {
    const lozinka = greska?.name === 'PasswordException';
    poruka($('pdfPoruka'), lozinka ? 'PDF je zaštićen lozinkom. Sačuvaj ga bez zaštite pa pokušaj ponovo.' : `PDF ne može da se pročita: ${greska?.message || greska}`, 'err');
  } finally {
    napredak.hidden = true;
  }
});

// Prikazuje sređen tekst (iz PDF-a ili iz gradiva) kao dokument za izbor poglavlja i pravljenje kartica.
function otvoriTekst(tekst, opis) {
  dokument = { ime: opis.ime, pdf: otisak(tekst), sveVidljivo: false,
    poglavlja: poglavlja(tekst).map(p => ({ ...p, otisak: otisak(p.tekst) })) };
  $('pdfIme').textContent = opis.ime;
  $('pdfIme').classList.remove('prazno');
  poruka($('pdfPoruka'), opis.upozorenje || 'Tekst je spreman za slanje.', opis.upozorenje ? 'warn' : 'ok');
  $('brStrana').textContent = broj(opis.brojStrana);
  $('ustedeno').textContent = `${opis.usteda}% manje od sirovog teksta`;
  prikaziPoglavlja();
  $('izbaceno').hidden = !opis.izbaceno.length;
  $('izbaceno').textContent = opis.izbaceno.length
    ? `Izbačeno kao deo bez gradiva (ne šalje se): ${opis.izbaceno.map(d => `„${d.naslov}“ (oko ${broj(d.tokena)} tokena)`).join(', ')}.`
    : '';
  nazivRucno = false;
  predloziNaziv();
  // Predmet: kao u poslednjem špilu iz ovog PDF-a, ako ga ima.
  $('predmet').value = sviSpilovi().find(s => izIstogPdf(s, dokument))?.predmet || '';
  $('pdfRezultat').hidden = false;
}

// ---------- Gradivo: sačuvani sređeni tekstovi ----------

function prikaziGradivo() {
  const lista = svoGradivo();
  $('gradivo').hidden = !lista.length;
  $('gradivoLista').replaceChildren(...lista.map(g => {
    const li = document.createElement('li');
    li.className = 'stavka';
    li.innerHTML = '<div class="ime"></div><div class="dugmad"></div>';
    const predmet = sviSpilovi().find(s => s.izvor?.pdf === g.id && s.predmet)?.predmet;
    const datum = new Date(g.sacuvano).toLocaleDateString('sr-RS');
    li.querySelector('.ime').append(g.ime, Object.assign(document.createElement('small'), {
      textContent: `${predmet ? predmet + ', ' : ''}${broj(g.brojStrana)} str., sačuvano ${datum}`,
    }));
    const otvori = Object.assign(document.createElement('button'), { type: 'button', className: 'btn plava', textContent: 'Otvori' });
    otvori.addEventListener('click', async () => {
      otvori.disabled = true;
      poruka($('gradivoPoruka'), `Otvaram „${g.ime}“…`);
      try {
        otvoriTekst(await procitajGradivo(g.id), g);
        poruka($('gradivoPoruka'), '');
        $('pdfRezultat').scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch (e) { poruka($('gradivoPoruka'), e.message, 'err'); }
      otvori.disabled = false;
    });
    // Brisanje traži drugi klik (prozor za potvrdu ne radi unutar Claude-a). Špilovi ostaju.
    const obrisi = Object.assign(document.createElement('button'), { type: 'button', className: 'btn crvena', textContent: 'Obriši' });
    obrisi.addEventListener('click', () => {
      if (!obrisi.dataset.potvrda) {
        obrisi.dataset.potvrda = '1';
        obrisi.textContent = 'Sigurno obriši?';
        setTimeout(() => { if (obrisi.isConnected) { delete obrisi.dataset.potvrda; obrisi.textContent = 'Obriši'; } }, 4000);
        return;
      }
      obrisiGradivo(g.id).catch(e => poruka($('gradivoPoruka'), e.message, 'err'));
      prikaziGradivo();
    });
    li.querySelector('.dugmad').append(otvori, obrisi);
    return li;
  }));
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

// Da li je špil napravljen iz ovog PDF-a. Špilovi pre izbora poglavlja pamte samo otisak poslatog teksta.
const izIstogPdf = (s, dok) => !!s.izvor && (s.izvor.pdf ? s.izvor.pdf === dok.pdf : s.izvor.otisak === dok.pdf);

// Poglavlja ovog PDF-a koja su već u nekom špilu, i nedovršenom (njega nastavlja „Nastavi“). Kad se špil obriše,
// njegova poglavlja se opet nude.
function iskoriscena(dok) {
  const sva = new Set();
  for (const s of sviSpilovi().filter(s => izIstogPdf(s, dok))) {
    for (const o of s.izvor.poglavlja || dok.poglavlja.map(p => p.otisak)) sva.add(o);
  }
  return sva;
}

// Spisak poglavlja sa kvadratićima. Već iskorišćena se ne prikazuju (osim na „Prikaži“); izabrana su sva prikazana.
function prikaziPoglavlja() {
  if (!dokument) return;
  const iskor = iskoriscena(dokument);
  const vidljiva = [...dokument.poglavlja.keys()].filter(i => dokument.sveVidljivo || !iskor.has(dokument.poglavlja[i].otisak));
  dokument = izaberi({ ...dokument, iskoriscena: iskor }, new Set(vidljiva.filter(i => !iskor.has(dokument.poglavlja[i].otisak))));
  const skrivenih = dokument.poglavlja.filter(p => iskor.has(p.otisak)).length;
  $('izborPoglavlja').hidden = dokument.poglavlja.length < 2 && !skrivenih;
  $('skrivenaPoglavlja').hidden = !skrivenih;
  $('skrivenaPoglavljaTekst').textContent = skrivenih === dokument.poglavlja.length
    ? 'Sva poglavlja ovog PDF-a su već u špilovima.'
    : `Već iskorišćenih poglavlja: ${broj(skrivenih)}${dokument.sveVidljivo ? ' (označena su)' : ' (sakrivena su)'}.`;
  $('prikaziSkrivena').textContent = dokument.sveVidljivo ? 'Sakrij ih' : 'Prikaži ih';
  $('poglavlja').replaceChildren(...vidljiva.map(i => {
    const p = dokument.poglavlja[i];
    const li = document.createElement('li');
    const label = document.createElement('label');
    const cek = Object.assign(document.createElement('input'), { type: 'checkbox', checked: dokument.izabrana.has(i) });
    cek.dataset.i = i;
    label.append(cek, Object.assign(document.createElement('span'), { textContent: p.naslov || 'Uvod (pre prvog naslova)' }),
      Object.assign(document.createElement('small'), { textContent: iskor.has(p.otisak) ? 'već u špilu' : `oko ${broj(p.tokena)} tokena` }));
    li.append(label);
    return li;
  }));
  osveziIzbor();
}

// Naziv špila prati izbor dok ga korisnik ne promeni: ceo PDF → ime PDF-a; deo → ime i prvo izabrano poglavlje.
let nazivRucno = false;
$('nazivSpila').addEventListener('input', () => { nazivRucno = true; });
function predloziNaziv() {
  if (nazivRucno || !dokument?.izabrana) return;
  const izabrana = [...dokument.izabrana].sort((a, b) => a - b);
  const ceo = izabrana.length === dokument.poglavlja.length;
  const prvo = dokument.poglavlja[izabrana[0]]?.naslov;
  $('nazivSpila').value = ceo || !prvo ? dokument.ime
    : `${dokument.ime}: ${prvo}${izabrana.length > 1 ? ` i još ${broj(izabrana.length - 1)}` : ''}`;
}

function osveziIzbor() {
  predloziNaziv();
  $('brDelova').textContent = broj(dokument.delovi.length);
  $('brTokena').textContent = 'oko ' + broj(dokument.tokena);
  $('ocistenTekst').value = dokument.tekst;
  $('izabranoPoglavlja').textContent = `Izabrano: ${broj(dokument.izabrana.size)} od ${broj($('poglavlja').children.length)}`;
  osveziDugme();
}

function promeniIzbor(izabrana) {
  dokument = izaberi(dokument, izabrana);
  for (const cek of $('poglavlja').querySelectorAll('input')) cek.checked = izabrana.has(Number(cek.dataset.i));
  osveziIzbor();
}

const prikazana = () => [...$('poglavlja').querySelectorAll('input')].map(c => Number(c.dataset.i));
$('poglavlja').addEventListener('change', e => {
  const izabrana = new Set(dokument.izabrana);
  const i = Number(e.target.dataset.i);
  if (e.target.checked) izabrana.add(i); else izabrana.delete(i);
  promeniIzbor(izabrana);
});
$('svaPoglavlja').addEventListener('click', () => promeniIzbor(new Set(prikazana())));
$('nijednoPoglavlje').addEventListener('click', () => promeniIzbor(new Set()));
$('prikaziSkrivena').addEventListener('click', () => {
  dokument = { ...dokument, sveVidljivo: !dokument.sveVidljivo };
  prikaziPoglavlja();
});

// Nedovršen špil iz ovog PDF-a; nastavlja se sa svojim poglavljima, bez obzira na to šta je sada izabrano.
function nedovrsen(dok) {
  return dok && sviSpilovi().find(s => (izIstogPdf(s, dok) || s.izvor?.otisak === dok.otisak) && s.izvor.gotovo < s.izvor.delova);
}

// Tekst i delovi za nastavak špila: ista poglavlja kao kad je počeo. null ako se tekst ne poklapa (drugi PDF).
function posaoZaSpil(dok, spil) {
  if (spil.izvor.otisak === dok.otisak) return dok;
  const o = spil.izvor.poglavlja;
  const posao = izaberi(dok, new Set([...dok.poglavlja.keys()].filter(i => !o || o.includes(dok.poglavlja[i].otisak))));
  return posao.otisak === spil.izvor.otisak ? posao : null;
}

$('preuzmiTekst').addEventListener('click', () => {
  if (dokument) preuzmi(`${dokument.ime}.txt`, dokument.tekst, 'text/plain;charset=utf-8', $('pdfPoruka'));
});

// ---------- Pravljenje kartica ----------

let kontroler = null;

function osveziDugme() {
  const stari = !kontroler && nedovrsen(dokument);
  $('napravi').disabled = !dokument?.delovi.length || !sample || !spremno || !!kontroler;
  $('nastavi').hidden = !stari || !sample;
  if (stari) $('nastavi').textContent = `Nastavi špil „${stari.naziv}“ od dela ${broj(stari.izvor.gotovo + 1)} od ${broj(stari.izvor.delova)}`;
}

$('napravi').addEventListener('click', () => {
  if (!dokument?.delovi.length || kontroler) return;
  const dok = dokument;
  const izvor = {
    pdf: dok.pdf, poglavlja: [...dok.izabrana].map(i => dok.poglavlja[i].otisak),
    otisak: dok.otisak, delova: dok.delovi.length, gotovo: 0, gustina: $('gustina').value,
  };
  const { spil, upis } = napraviSpil($('nazivSpila').value.trim() || dok.ime, { predmet: $('predmet').value.trim(), izvor });
  upis.catch(e => poruka($('spiloviPoruka'), e.message, 'err'));
  prikaziSpilove();
  napravi(dok, spil);
});

$('nastavi').addEventListener('click', () => {
  const spil = nedovrsen(dokument);
  if (!spil || kontroler) return;
  const posao = posaoZaSpil(dokument, spil);
  if (posao) napravi(posao, spil);
  else poruka($('pravljenjePoruka'), 'Tekst ovog PDF-a se ne poklapa sa onim od kog je špil počeo, pa ne može da se nastavi.', 'err');
});

// Pravi kartice deo po deo, od prvog neurađenog dela špila. Posle svakog dela kartice i napredak su sačuvani, pa se
// posle prekida (ograničenje korišćenja, zatvorena strana) nastavlja istim PDF-om, dugmetom „Nastavi“.
async function napravi(dok, spil) {
  kontroler = new AbortController();
  osveziDugme();
  $('otkazi').hidden = false;
  const napredak = $('pravljenjeNapredak');
  napredak.hidden = false;
  napredak.max = dok.delovi.length;
  napredak.value = spil.izvor.gotovo;
  const preskoceni = [];
  const m = model(izborModela.value);
  // napravljeno: u ovom prolazu (za poruku o napretku); zamena: neki deo nije napravio izabrani model
  let napravljeno = 0, prekid = null, zamena = false;
  const obrisan = () => !nadji(spil.id) && `Špil „${spil.naziv}“ je obrisan, pa je pravljenje prekinuto.`;
  for (let i = spil.izvor.gotovo; i < dok.delovi.length; i++) {
    if ((prekid = obrisan())) break;
    poruka($('pravljenjePoruka'), `Claude pravi kartice: deo ${broj(i + 1)} od ${broj(dok.delovi.length)}${napravljeno ? `, do sada ${kartica(napravljeno)}` : ''}…`);
    let nove = [];
    try {
      const rez = await karticeZaDeo(sample, { modelId: m.id, gustina: spil.izvor.gustina, deo: dok.delovi[i], izvor: dok.ime, signal: kontroler.signal });
      nove = rez.kartice.map(k => novaKartica(k.pitanje, k.odgovor));
      zamena ||= !rez.izabraniModel;
    } catch (e) {
      if (!(e instanceof GreskaClaude) || e.kraj) { prekid = e.message; break; }
      preskoceni.push(`deo ${broj(i + 1)}: ${e.message}`);
    }
    if ((prekid = obrisan())) break;
    try {
      await Promise.all([dodajKartice(spil, nove), izmeniIzvor(spil, { ...spil.izvor, gotovo: i + 1 })]);
    } catch (e) { prekid = e.message; break; }
    napravljeno += nove.length;
    napredak.value = i + 1;
    prikaziSpilove();
  }
  kontroler = null;
  $('otkazi').hidden = true;
  napredak.hidden = true;
  // Prazan špil se briše, osim ako ima još delova za nastavak.
  const ostalo = spil.izvor.gotovo < spil.izvor.delova;
  if (nadji(spil.id) && !spil.kartice.length && (!spil.izvor.gotovo || !ostalo)) await obrisiSpil(spil).catch(() => {});
  prikaziSpilove();
  prikaziPoglavlja();   // poglavlja ovog špila su sada iskorišćena (ili opet slobodna, ako je špil obrisan)
  osveziDugme();
  const sazetak = (spil.kartice.length ? `U špilu „${spil.naziv}“: ${kartica(spil.kartice.length)}.` : 'Nije napravljena nijedna kartica.')
    + (zamena ? ` ${m.ime} nije bio dostupan za sve delove, pa je deo kartica napravio drugi Claude model istog nivoa.` : '');
  if (prekid) {
    const dalje = nadji(spil.id) && ostalo ? ` Ostalo je još ${deo(spil.izvor.delova - spil.izvor.gotovo)}: kasnije ponovo izaberi isti PDF i klikni „Nastavi“.` : '';
    poruka($('pravljenjePoruka'), `${prekid} ${sazetak}${dalje}`, 'err');
  } else if (preskoceni.length) poruka($('pravljenjePoruka'), `Gotovo. ${sazetak} Preskočeno: ${preskoceni.join(' ')}`, spil.kartice.length ? 'warn' : 'err');
  else poruka($('pravljenjePoruka'), `Gotovo. ${sazetak}`, 'ok');
}

$('otkazi').addEventListener('click', () => kontroler?.abort());

// ---------- 2. Špilovi ----------

// Špilovi grupisani po predmetu (abecedno, „Bez predmeta“ na kraju); u grupi najnoviji prvi.
function prikaziSpilove() {
  if (!spremno) return;
  prikaziGradivo();   // predmet gradiva dolazi iz njegovih špilova
  $('predmetiLista').replaceChildren(...predmeti().map(p => new Option(p)));
  const spilovi = sviSpilovi();
  const lista = $('spilovi');
  lista.replaceChildren();
  if (!spilovi.length) {
    const li = document.createElement('li');
    li.className = 'prazno';
    li.textContent = 'Još nema špilova. Napravi ih iz PDF-a ili uvezi CSV.';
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

function redSpila(s) {
  const danas = redZaUcenje(s.kartice).length;
  const li = document.createElement('li');
  li.className = 'spil';
  li.innerHTML = '<div class="ime"></div><div class="dugmad"></div>';
  const nedovrseno = s.izvor && s.izvor.gotovo < s.izvor.delova ? `, napravljeno iz ${broj(s.izvor.gotovo)} od ${odDelova(s.izvor.delova)} PDF-a` : '';
  li.querySelector('.ime').append(s.naziv, Object.assign(document.createElement('small'), {
    textContent: `${kartica(s.kartice.length)}, za ponavljanje sada: ${broj(danas)}${nedovrseno}`,
  }));
  const dugme = (tekst, boja, radnja, iskljuceno = false) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: `btn ${boja}`, textContent: tekst, disabled: iskljuceno });
    b.addEventListener('click', () => radnja(b));
    li.querySelector('.dugmad').append(b);
  };
  dugme('Uči', 'zelena', () => pocniUcenje(s.id), !danas);
  dugme('Kartice', 'plava', () => otvoriIzmenu(s.id));
  if (downloads) dugme('Izvezi CSV', '', () => preuzmi(`${s.naziv}.csv`, uCsv(s.kartice), 'text/csv;charset=utf-8', $('spiloviPoruka')));
  // Brisanje traži drugi klik (prozor za potvrdu ne radi unutar Claude-a).
  dugme('Obriši', 'crvena', b => {
    if (!b.dataset.potvrda) {
      b.dataset.potvrda = '1';
      b.textContent = 'Sigurno obriši?';
      setTimeout(() => { if (b.isConnected) { delete b.dataset.potvrda; b.textContent = 'Obriši'; } }, 4000);
      return;
    }
    if (izmenaId === s.id) { $('izmena').hidden = true; izmenaId = null; }
    if (ucenje?.spilId === s.id) zavrsiUcenje();
    obrisiSpil(s).catch(e => poruka($('spiloviPoruka'), e.message, 'err'));
    prikaziSpilove();
    if (!kontroler) prikaziPoglavlja();   // poglavlja obrisanog špila se opet nude
    osveziDugme();
  });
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

// Fajl za korisnika (CSV, tekst) kroz Claude-ovo preuzimanje; korisnik ga potvrđuje.
async function preuzmi(ime, sadrzaj, tip, el) {
  if (!downloads) return;
  try {
    await downloads.save({ filename: ime.replace(/[\\/:*?"<>|]/g, '_'), data: new Blob([sadrzaj], { type: tip }) });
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

let ucenje = null;   // { spilId, trenutna, uradjeno }

function pocniUcenje(spilId) {
  ucenje = { spilId, uradjeno: 0 };
  $('ucenje').hidden = false;
  sledecaKartica();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function sledecaKartica() {
  const s = nadji(ucenje.spilId);
  const red = s ? redZaUcenje(s.kartice) : [];
  $('ucenjeNaslov').textContent = `Učenje: ${s?.naziv || ''}`;
  if (!red.length) {
    $('ucenjePitanje').textContent = ucenje.uradjeno ? `Gotovo za sada. Ponovljeno: ${broj(ucenje.uradjeno)}.` : 'Nema kartica za ponavljanje.';
    $('ucenjeOdgovor').hidden = true;
    $('prikaziRed').hidden = true;
    $('ocene').hidden = true;
    $('ucenjeStanje').textContent = '';
    ucenje.trenutna = null;
    prikaziSpilove();
    return;
  }
  ucenje.trenutna = red[0];
  $('ucenjePitanje').textContent = red[0].pitanje;
  $('ucenjeOdgovor').textContent = red[0].odgovor;
  $('ucenjeOdgovor').hidden = true;
  $('prikaziRed').hidden = false;
  $('ocene').hidden = true;
  $('ucenjeStanje').textContent = `Preostalo: ${broj(red.length)}`;
  $('prikaziOdgovor').focus({ preventScroll: true });
}

function prikaziOdgovor() {
  if (!ucenje?.trenutna) return;
  $('ucenjeOdgovor').hidden = false;
  $('prikaziRed').hidden = true;
  const ocene = $('ocene');
  ocene.replaceChildren(...OCENE.map((o, i) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: `btn ${o.boja}` });
    b.append(`${i + 1}. ${o.naziv}`, Object.assign(document.createElement('small'), { textContent: opisRazmaka(ucenje.trenutna, o.ocena) }));
    b.addEventListener('click', () => oceniTrenutnu(o.ocena));
    return b;
  }));
  ocene.hidden = false;
}

function oceniTrenutnu(ocena) {
  if (!ucenje?.trenutna || $('ocene').hidden) return;
  const s = nadji(ucenje.spilId);
  if (s) sacuvajKarticu(s, oceni(ucenje.trenutna, ocena)).catch(e => poruka($('spiloviPoruka'), e.message, 'err'));
  ucenje.uradjeno++;
  sledecaKartica();
}

$('prikaziOdgovor').addEventListener('click', prikaziOdgovor);
function zavrsiUcenje() { $('ucenje').hidden = true; ucenje = null; prikaziSpilove(); }
$('zavrsiUcenje').addEventListener('click', zavrsiUcenje);
// Tastatura: razmak prikazuje odgovor, 1–4 ocenjuju.
document.addEventListener('keydown', e => {
  if (!ucenje || $('ucenje').hidden || e.target.closest('input, textarea, select')) return;
  if (e.key === ' ' && !$('prikaziRed').hidden) { e.preventDefault(); prikaziOdgovor(); }
  else if (/^[1-4]$/.test(e.key) && !$('ocene').hidden) oceniTrenutnu(OCENE[Number(e.key) - 1].ocena);
});

pokreni();
// Kartice dospevaju dok je strana otvorena: spisak špilova (broj za ponavljanje, dugme „Uči“) se osvežava svakog minuta.
setInterval(() => { if (!document.hidden) prikaziSpilove(); }, 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) prikaziSpilove(); });
