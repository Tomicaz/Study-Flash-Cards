// Tok aplikacije: PDF → sređen tekst → kartice (Claude, na nalogu korisnika) → špil → učenje.
// Aplikacija radi kao artifakt na claude.ai: Claude-a pita kroz mogućnost „sample“, špilove čuva u bazi artifakta („db“),
// a fajlove daje kroz „downloads“. Otvorena bilo gde drugde (npr. GitHub Pages) samo upućuje na Claude.
import { ocistiDokument, proveraOcr, podeliNaDelove, poglavlja } from './tekst.js';
import { MODELI, model, karticeZaDeo, dopuniOdgovore, izvuciPitanja, izvodZaDeo, napisiOdgovor, GreskaClaude } from './claude.js';
import { procitajFajlove } from './fajlovi.js';
import { pdfPitanja, pdfSkripta } from './pdf-izvoz.js';
import { porukaZaCet, procitajDopunu } from './most.js';
import { novaKartica, oceni, redZaUcenje, opisRazmaka, OCENE } from './ucenje.js';
import { povezi, ucitaj, sviSpilovi, nadji, predmeti, napraviSpil, izmeniPredmet, izmeniIzvor, rezervnaKopija, vratiKopiju, jeVlasnik, deljeniSpiskovi, noveZaMene, dodajSebi, sviSkupovi, nadjiSkup, sacuvajSkup, obrisiSkup, svoGradivo, sacuvajGradivo, procitajGradivo, obrisiGradivo, dodajKartice, sacuvajKarticu, zameniKartice, obrisiSpil, uCsv, izCsv,
  GreskaSkladista, sveSkripte, nadjiSkriptu, novaSkripta, izmeniSkriptu, sacuvajIzvod, procitajIzvode, sacuvajOdgovor, procitajOdgovore,
  sacuvajSliku, obrisiSliku, procitajSlike, obrisiSkriptu, sacuvajDopunu } from './skladiste.js';

const $ = id => document.getElementById(id);
const MAX_TOKENA_PO_DELU = 8000;   // jedan deo = jedan zahtev Claude-u; manji delovi = ujednačenije kartice
const MAX_TOKENA_ZA_BELESKE = 16000;   // skripta: deo gradiva za beleške (izlaz je kratak, pa deo sme da bude veći)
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

let sample = null, downloads = null, spremno = false, limitiSlika = null, gost = false;   // gost: čuva u browseru   // limitiSlika: { maxCount, … } ili null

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
    gost = baza === 'browser';
    await ucitaj();
  } catch (e) {
    poruka($('vezaPoruka'), `Špilovi ne mogu da se učitaju (${e?.code || e?.message || e}). Osveži stranu.`, 'err');
    sakrijOstalo();
    return;
  }
  spremno = true;
  $('veza').hidden = true;
  limitiSlika = sample ? (await sample.limits().catch(() => null))?.images || null : null;
  prikaziGradivo();
  prikaziSkupove();
  prikaziSkripte();
  $('preuzmiTekst').hidden = !downloads;
  $('gostNapomena').hidden = !gost;
  $('vlasnikNapomena').hidden = !jeVlasnik();
  if (jeVlasnik()) {
    $('gradivoNapomena').textContent = 'Sređen tekst svakog učitanog PDF-a se čuva ovde, na tvom Claude nalogu, i vide ga svi kojima podeliš aplikaciju.';
    $('cuvanjeNapomena').textContent = 'Kartice i napredak se čuvaju na tvom Claude nalogu, pa su isti na svakom uređaju. Kartice (bez napretka) vide i oni kojima podeliš aplikaciju. Izvoz u CSV (pitanje;odgovor) služi za prenos u Anki ili Quizlet, a rezervna kopija čuva sve: špilove sa napretkom, gradivo, ispitna pitanja i skripte.';
  }
  if (gost) {
    $('gradivoNapomena').textContent = 'Sređen tekst svakog PDF-a koji učitaš čuva se ovde, samo u ovom browseru; vidiš ga samo ti.';
    $('cuvanjeNapomena').textContent = 'Kartice i napredak se čuvaju samo u ovom browseru; ne vidi ih niko drugi. Izvoz u CSV (pitanje;odgovor) služi za prenos u Anki ili Quizlet, a rezervna kopija čuva sve: špilove sa napretkom, gradivo, ispitna pitanja i skripte.';
  }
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
  $('izbaceno').hidden = !opis.izbaceno.length;
  $('izbaceno').textContent = opis.izbaceno.length
    ? `Izbačeno kao deo bez gradiva (ne šalje se): ${opis.izbaceno.map(d => `„${d.naslov}“ (oko ${broj(d.tokena)} tokena)`).join(', ')}.`
    : '';
  // Predmet: kao u poslednjem špilu iz ovog PDF-a, ako ga ima. Ispitna pitanja: skup istog predmeta, inače onaj koji
  // je u ovoj poseti poslednji sačuvan ili izabran. Oboje pre poglavlja i naziva, jer od njih zavise.
  $('predmet').value = sviSpilovi().find(s => izIstogPdf(s, dokument))?.predmet || '';
  izaberiSkup(sviSkupovi().find(sk => sk.predmet && sk.predmet === $('predmet').value)?.id || poslednjiSkup || '');
  nazivRucno = false;
  prikaziPoglavlja();
  $('pdfRezultat').hidden = false;
}

// ---------- Gradivo: sačuvani sređeni tekstovi ----------

function prikaziGradivo() {
  formaSkripte();
  const lista = svoGradivo();
  $('gradivo').hidden = !lista.length;
  $('gradivoLista').replaceChildren(...lista.map(g => {
    const li = document.createElement('li');
    li.className = 'stavka';
    li.innerHTML = '<div class="ime"></div><div class="dugmad"></div>';
    const predmet = sviSpilovi().find(s => s.izvor?.pdf === g.id && s.predmet)?.predmet;
    const datum = new Date(g.sacuvano).toLocaleDateString('sr-RS');
    li.querySelector('.ime').append(g.ime, Object.assign(document.createElement('small'), {
      textContent: `${predmet ? predmet + ', ' : ''}${broj(g.brojStrana)} str., sačuvano ${datum}${g.moje ? '' : ', od vlasnika aplikacije'}`,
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
    li.querySelector('.dugmad').append(otvori, ...(g.moje ? [obrisi] : []));   // vlasnikovo gradivo briše samo vlasnik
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
// njegova poglavlja se opet nude. Špilovi iz ispitnih pitanja ne troše poglavlja.
function iskoriscena(dok) {
  const sva = new Set();
  for (const s of sviSpilovi().filter(s => izIstogPdf(s, dok) && !s.izvor.pitanja)) {
    for (const o of s.izvor.poglavlja || dok.poglavlja.map(p => p.otisak)) sva.add(o);
  }
  return sva;
}

// Spisak poglavlja sa kvadratićima. Već iskorišćena se ne prikazuju (osim na „Prikaži“); izabrana su sva prikazana.
function prikaziPoglavlja() {
  if (!dokument) return;
  const iskor = izabraniSkup() ? new Set() : iskoriscena(dokument);   // za ispitna pitanja se pretražuje celo gradivo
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
  const skup = izabraniSkup();
  if (skup) { $('nazivSpila').value = `${dokument.ime}: ${skup.naziv}`; return; }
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
// Špil je nedovršen dok ima neurađenih delova, ili (iz ispitnih pitanja) dok nije urađena dopuna van gradiva.
const nedovrseno = izvor => izvor.gotovo < izvor.delova || izvor.pitanja?.dopunjeno === false;
function nedovrsen(dok) {
  return dok && sviSpilovi().find(s => (izIstogPdf(s, dok) || s.izvor?.otisak === dok.otisak) && nedovrseno(s.izvor));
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
  if (stari) $('nastavi').textContent = stari.izvor.gotovo < stari.izvor.delova
    ? `Nastavi špil „${stari.naziv}“ od dela ${broj(stari.izvor.gotovo + 1)} od ${broj(stari.izvor.delova)}`
    : `Dovrši špil „${stari.naziv}“: odgovori van gradiva`;
}

$('napravi').addEventListener('click', () => {
  if (!dokument?.delovi.length || kontroler) return;
  const dok = dokument;
  const skup = izabraniSkup();
  const izvor = {
    pdf: dok.pdf, poglavlja: [...dok.izabrana].map(i => dok.poglavlja[i].otisak),
    otisak: dok.otisak, delova: dok.delovi.length, gotovo: 0, gustina: $('gustina').value,
    // Kopija pitanja: nastavak radi i ako se skup posle izmeni ili obriše. pokrivena: brojevi pitanja sa karticama.
    // odgovori: { br: [delovi celog odgovora] }; van: pitanja čiji je odgovor iz Claude-ovog znanja; dopunjeno: urađena dopuna.
    pitanja: skup ? { naziv: skup.naziv, lista: skup.pitanja, pokrivena: [], odgovori: {}, van: [], dopunjeno: false } : null,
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
  const lista = spil.izvor.pitanja?.lista || [];
  // napravljeno: u ovom prolazu (za poruku o napretku); zamena: neki deo nije napravio izabrani model
  let napravljeno = 0, prekid = null, zamena = false;
  const obrisan = () => !nadji(spil.id) && `Špil „${spil.naziv}“ je obrisan, pa je pravljenje prekinuto.`;

  // Kartice (i celi odgovori) jednog poziva → upis u špil zajedno sa napretkom.
  const upisi = async (rez, izmene, van = false) => {
    const nove = [...rez.kartice].sort((a, b) => (a.br || 0) - (b.br || 0))
      .map(k => ({ ...novaKartica(k.pitanje, k.odgovor), ...(k.br ? { br: k.br } : {}), ...(van ? { van: true } : {}) }));
    let pitanja = spil.izvor.pitanja;
    if (pitanja) {
      const odgovori = { ...pitanja.odgovori };
      for (const o of rez.odgovori) odgovori[o.br] = [...(odgovori[o.br] || []), o.odgovor];
      const pokrivena = [...new Set([...pitanja.pokrivena, ...rez.kartice.map(k => k.br), ...rez.odgovori.map(o => o.br)])].sort((a, b) => a - b);
      pitanja = { ...pitanja, odgovori, pokrivena, ...(izmene.pitanja || {}) };
    }
    await Promise.all([dodajKartice(spil, nove), izmeniIzvor(spil, { ...spil.izvor, ...izmene, pitanja })]);
    napravljeno += nove.length;
    prikaziSpilove();
  };

  for (let i = spil.izvor.gotovo; i < dok.delovi.length; i++) {
    if ((prekid = obrisan())) break;
    poruka($('pravljenjePoruka'), `Claude pravi kartice: deo ${broj(i + 1)} od ${broj(dok.delovi.length)}${napravljeno ? `, do sada ${kartica(napravljeno)}` : ''}…`);
    let rez = { kartice: [], odgovori: [] };
    try {
      rez = await karticeZaDeo(sample, { modelId: m.id, gustina: spil.izvor.gustina, deo: dok.delovi[i], izvor: dok.ime, pitanja: lista, signal: kontroler.signal });
      zamena ||= !rez.izabraniModel;
    } catch (e) {
      if (!(e instanceof GreskaClaude) || e.kraj) { prekid = e.message; break; }
      preskoceni.push(`deo ${broj(i + 1)}: ${e.message}`);
    }
    if ((prekid = obrisan())) break;
    try { await upisi(rez, { gotovo: i + 1 }); } catch (e) { prekid = e.message; break; }
    napredak.value = i + 1;
  }

  // Ispitna pitanja bez odgovora u gradivu: odgovara Claude iz svog znanja (kartice i odgovori su označeni).
  let dopunjena = [];
  if (!prekid && spil.izvor.pitanja?.dopunjeno === false && !(prekid = obrisan())) {
    const bez = lista.map((tekst, i) => ({ br: i + 1, tekst })).filter(p => !spil.izvor.pitanja.pokrivena.includes(p.br));
    try {
      let rez = { kartice: [], odgovori: [] };
      if (bez.length) {
        poruka($('pravljenjePoruka'), `Za ${bez.length === 1 ? 'pitanje' : 'pitanja'} ${bez.map(p => p.br).join(', ')} gradivo nema odgovor; Claude odgovara iz svog znanja…`);
        rez = await dopuniOdgovore(sample, { modelId: m.id, pitanja: bez, brojPitanja: lista.length, signal: kontroler.signal });
        zamena ||= !rez.izabraniModel;
        dopunjena = [...new Set([...rez.kartice.map(k => k.br), ...rez.odgovori.map(o => o.br)])].sort((a, b) => a - b);
      }
      if (!(prekid = obrisan())) {
        await upisi(rez, { pitanja: { van: [...new Set([...spil.izvor.pitanja.van, ...dopunjena])], dopunjeno: true } }, true);
      }
    } catch (e) {
      if (e instanceof GreskaClaude && !e.kraj) {   // odbijeno ili neispravno: bez dopune, ali špil je gotov
        preskoceni.push(`odgovori van gradiva: ${e.message.replace(' Deo je preskočen.', '')}`);
        await izmeniIzvor(spil, { ...spil.izvor, pitanja: { ...spil.izvor.pitanja, dopunjeno: true } }).catch(() => {});
      } else prekid = e.message;
    }
  }

  kontroler = null;
  $('otkazi').hidden = true;
  napredak.hidden = true;
  // Prazan špil se briše, osim ako ima još posla za nastavak.
  if (nadji(spil.id) && !spil.kartice.length && (!spil.izvor.gotovo || !nedovrseno(spil.izvor))) await obrisiSpil(spil).catch(() => {});
  const ostalo = nadji(spil.id) && nedovrseno(spil.izvor);
  prikaziSpilove();
  prikaziPoglavlja();   // poglavlja ovog špila su sada iskorišćena (ili opet slobodna, ako je špil obrisan)
  osveziDugme();
  const p = spil.izvor.pitanja;
  const bez = ostalo || !p ? [] : lista.map((_, i) => i + 1).filter(br => !p.pokrivena.includes(br));
  const van = p?.van || [];
  const sazetak = (spil.kartice.length ? `U špilu „${spil.naziv}“: ${kartica(spil.kartice.length)}.` : 'Nije napravljena nijedna kartica.')
    + (lista.length && spil.kartice.length && !ostalo ? ` Odgovoreno ispitnih pitanja: ${broj(lista.length - bez.length)} od ${broj(lista.length)}.` : '')
    + (van.length && !ostalo ? ` Za ${van.length === 1 ? 'pitanje' : 'pitanja'} ${van.join(', ')} odgovor nije nađen u gradivu, pa ga je napisao Claude iz svog znanja; te kartice su označene, proveri ih.` : '')
    + (bez.length && spil.kartice.length ? ` Bez odgovora: ${bez.length === 1 ? 'pitanje' : 'pitanja'} ${bez.join(', ')}.` : '')
    + (zamena ? ` ${m.ime} nije bio dostupan za sve delove, pa je deo kartica napravio drugi Claude model istog nivoa.` : '');
  if (prekid) {
    const dalje = ostalo ? (spil.izvor.gotovo < spil.izvor.delova
      ? ` Ostalo je još ${deo(spil.izvor.delova - spil.izvor.gotovo)}: kasnije ponovo izaberi isti PDF i klikni „Nastavi“.`
      : ' Ostali su odgovori van gradiva: kasnije ponovo izaberi isti PDF i klikni „Dovrši“.') : '';
    poruka($('pravljenjePoruka'), `${prekid} ${sazetak}${dalje}`, 'err');
  } else if (preskoceni.length) poruka($('pravljenjePoruka'), `Gotovo. ${sazetak} Preskočeno: ${preskoceni.join(' ')}`, spil.kartice.length ? 'warn' : 'err');
  else poruka($('pravljenjePoruka'), `Gotovo. ${sazetak}`, van.length || bez.length ? 'warn' : 'ok');
}

$('otkazi').addEventListener('click', () => kontroler?.abort());

// ---------- 2. Ispitna pitanja ----------

const izabraniSkup = () => nadjiSkup($('izborSkupa').value) || null;
let poslednjiSkup = null;   // id skupa poslednje sačuvanog ili izabranog u ovoj poseti

// Izbor u koraku 1: „celo gradivo“ ili skup ispitnih pitanja. Bez skupa se bira gustina, sa skupom ne.
function osveziIzborSkupa() {
  const bio = $('izborSkupa').value;
  $('izborSkupa').replaceChildren(new Option('Celog izabranog gradiva', ''),
    ...sviSkupovi().map(sk => new Option(`Ispitnih pitanja: ${sk.naziv} (${broj(sk.pitanja.length)})`, sk.id)));
  $('izborSkupa').value = nadjiSkup(bio) ? bio : '';
  $('gustinaPolje').hidden = !!izabraniSkup();
}
// Izbor skupa; prazan predmet špila preuzima predmet skupa.
function izaberiSkup(id) {
  $('izborSkupa').value = nadjiSkup(id) ? id : '';
  $('gustinaPolje').hidden = !!izabraniSkup();
  if (!$('predmet').value.trim() && izabraniSkup()?.predmet) $('predmet').value = izabraniSkup().predmet;
}
$('izborSkupa').addEventListener('change', () => {
  poslednjiSkup = $('izborSkupa').value || null;
  izaberiSkup($('izborSkupa').value);
  prikaziPoglavlja();   // sa pitanjima se nude i već iskorišćena poglavlja
});

function prikaziSkupove() {
  osveziIzborSkupa();
  formaSkripte();
  $('skupoviLista').replaceChildren(...sviSkupovi().map(sk => {
    const li = document.createElement('li');
    li.className = 'stavka';
    li.innerHTML = '<div class="ime"></div><div class="dugmad"></div>';
    li.querySelector('.ime').append(sk.naziv, Object.assign(document.createElement('small'), {
      textContent: `${sk.predmet ? sk.predmet + ', ' : ''}${broj(sk.pitanja.length)} ${sk.pitanja.length % 10 === 1 && sk.pitanja.length % 100 !== 11 ? 'pitanje' : 'pitanja'}${sk.moje ? '' : ', od vlasnika aplikacije'}`,
    }));
    const dugme = (tekst, boja, radnja) => {
      const b = Object.assign(document.createElement('button'), { type: 'button', className: `btn ${boja}`, textContent: tekst });
      b.addEventListener('click', () => radnja(b));
      li.querySelector('.dugmad').append(b);
    };
    dugme('Pitanja', 'ljubicasta', () => otvoriSkup(sk));
    if (sk.moje) dugme('Obriši', 'crvena', b => {
      if (!b.dataset.potvrda) {
        b.dataset.potvrda = '1';
        b.textContent = 'Sigurno obriši?';
        setTimeout(() => { if (b.isConnected) { delete b.dataset.potvrda; b.textContent = 'Obriši'; } }, 4000);
        return;
      }
      if (skupUIzmeni === sk.id) zatvoriSkup();
      obrisiSkup(sk.id).catch(e => poruka($('pitanjaPoruka'), e.message, 'err'));
      prikaziSkupove();
      prikaziPoglavlja();
    });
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
  $('skupBroj').textContent = n ? `${broj(n)} ${n % 10 === 1 && n % 100 !== 11 ? 'pitanje' : 'pitanja'}` : '';
}
$('skupPitanja').addEventListener('input', brojPitanja);
$('skupOdustani').addEventListener('click', zatvoriSkup);
$('pitanjaRucno').addEventListener('click', () => { poruka($('pitanjaPoruka'), ''); otvoriSkup({ predmet: $('predmet').value.trim() }); });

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
    prikaziSkupove();
    prikaziSpilove();   // predlog predmeta
    if (dokument && !kontroler) { izaberiSkup(skup.id); prikaziPoglavlja(); }
    poruka($('pitanjaPoruka'), `Sačuvano: „${skup.naziv}“. Kartice će se praviti iz ovih pitanja; to se menja u koraku 1, u polju „Kartice iz“.`, 'ok');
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
    const pitanja = [];
    for (const [n, grupa] of (grupe.length ? grupe : [[]]).entries()) {
      poruka($('pitanjaPoruka'), slike.length ? `Claude čita pitanja sa slika${grupe.length > 1 ? ` (${n + 1} od ${grupe.length})` : ''}…` : 'Claude izdvaja pitanja…');
      pitanja.push(...await izvuciPitanja(sample, { modelId: izborModela.value, tekst: n ? '' : tekst, slike: grupa }));
    }
    if (!pitanja.length) throw new Error('Claude nije pronašao nijedno pitanje u fajlu.');
    otvoriSkup({ naziv: fajlovi[0].name.replace(/\.[^.]+$/, ''), predmet: $('predmet').value.trim(), pitanja });
    poruka($('pitanjaPoruka'), `Pronađeno ${broj(pitanja.length)} ${pitanja.length % 10 === 1 && pitanja.length % 100 !== 11 ? 'pitanje' : 'pitanja'}. Proveri ih, ispravi ako treba i sačuvaj.`, 'ok');
  } catch (greska) {
    poruka($('pitanjaPoruka'), greska.message || String(greska), 'err');
  }
});

// ---------- 3. Skripta za ispit ----------
// Korak 1: iz svakog dela izabranog gradiva Claude izdvaja beleške za pitanja na koja taj deo odgovara. Korak 2: za
// svako pitanje piše ceo odgovor iz njegovih beleški (šta fali, dopisuje iz svog znanja, označeno) i ponekad predloži
// sliku. Posle svakog dela i svakog odgovora sve je sačuvano, pa se posle prekida nastavlja dugmetom „Nastavi“.

let skriptaKontroler = null;
let gradivoSkripteRucno = null;   // Set id-ova gradiva koje je korisnik sam čekirao, ili null (predlog po predmetu)
let nazivSkripteRucno = false;
const nedovrsenaSkripta = sk => sk.gotovo < sk.delova || sk.odgovoreno.length < sk.pitanja.length;
const maxSlika = sk => Math.max(2, Math.ceil(sk.pitanja.length / 5));
const predmetGradiva = g => sviSpilovi().find(s => s.izvor?.pdf === g.id && s.predmet)?.predmet || '';
// Predmet skripte: predmet knjige od koje su pravljene kartice (prva izabrana koja ga ima), inače predmet pitanja.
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
  const skup = nadjiSkup($('skriptaSkup').value);
  const gradivo = svoGradivo();
  const predlog = new Set(gradivo.filter(g => skup?.predmet && predmetGradiva(g) === skup.predmet).map(g => g.id));
  if (!predlog.size && gradivo.length === 1) predlog.add(gradivo[0].id);
  const izabrano = gradivoSkripteRucno || predlog;
  $('skriptaGradivo').hidden = !gradivo.length;
  $('skriptaGradivo').replaceChildren(...gradivo.map(g => {
    const li = document.createElement('li');
    li.innerHTML = '<label><input type="checkbox"><span></span></label>';
    const c = li.querySelector('input');
    c.value = g.id;
    c.checked = izabrano.has(g.id);
    const p = predmetGradiva(g);
    li.querySelector('span').textContent = `${g.ime} (${broj(g.brojStrana)} str.${p ? ', ' + p : ''}${g.moje ? '' : ', od vlasnika aplikacije'})`;
    return li;
  }));
  if (!nazivSkripteRucno) $('skriptaNaziv').value = nazivSkripte(skup);
  osveziSkriptuDugme();
}
const izabranoGradivoSkripte = () => [...$('skriptaGradivo').querySelectorAll('input:checked')].map(c => svoGradivo().find(g => g.id === c.value)).filter(Boolean);
function osveziSkriptuDugme() {
  const n = izabranoGradivoSkripte().length;
  $('skriptaGradivoNapomena').textContent = !svoGradivo().length
    ? 'Nema sačuvanog gradiva: učitaj PDF u koraku 1. Bez gradiva svi odgovori su iz Claude-ovog znanja.'
    : n ? '' : 'Nije izabrano gradivo: svi odgovori biće iz Claude-ovog znanja (označeni).';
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
  else poruka($('skriptaPoruka'), `Gotovo. ${sazetak} PDF se pravi dugmetom „PDF“.`, sk.van.length || sk.dopunjeno.length ? 'warn' : 'ok');
}

function prikaziSkripte() {
  if (!spremno) return;
  $('skripteLista').replaceChildren(...sveSkripte().map(sk => {
    const li = document.createElement('li');
    li.className = 'stavka';
    li.innerHTML = '<div class="ime"></div><div class="dugmad"></div>';
    const n = sk.pitanja.length;
    li.querySelector('.ime').append(sk.naziv, Object.assign(document.createElement('small'), {
      textContent: [sk.predmet, `odgovoreno ${broj(sk.odgovoreno.length)} od ${broj(n)}`,
        sk.predlozi.length ? `slike ${broj(sk.slike.length)} od ${broj(sk.predlozi.length)}` : '',
        sk.internet?.length ? `sa interneta ${broj(sk.internet.length)}` : '',
        nedovrsenaSkripta(sk) ? 'nije završena' : '', sk.moje ? '' : 'od vlasnika aplikacije'].filter(Boolean).join(', '),
    }));
    const dugme = (tekst, boja, radnja) => {
      const b = Object.assign(document.createElement('button'), { type: 'button', className: `btn ${boja}`, textContent: tekst });
      b.addEventListener('click', () => radnja(b));
      li.querySelector('.dugmad').append(b);
      return b;
    };
    if (downloads && sk.odgovoreno.length) dugme('PDF', 'tirkizna', b => izveziSkriptu(sk, b));
    if (sk.moje && sk.odgovoreno.length) dugme('Dopuni sa interneta', 'zelena', () => otvoriMost(sk));
    if (sk.moje && sk.predlozi.length) dugme(`Slike (${broj(sk.slike.length)}/${broj(sk.predlozi.length)})`, 'plava', () => otvoriSlike(sk));
    if (sk.moje && sample && nedovrsenaSkripta(sk)) dugme('Nastavi', 'zelena', () => { if (!skriptaKontroler) radiSkriptu(sk); }).disabled = !!skriptaKontroler;
    if (sk.moje) dugme('Obriši', 'crvena', b => {
      if (!b.dataset.potvrda) {
        b.dataset.potvrda = '1';
        b.textContent = 'Sigurno obriši?';
        setTimeout(() => { if (b.isConnected) { delete b.dataset.potvrda; b.textContent = 'Obriši'; } }, 4000);
        return;
      }
      if (slikeZa === sk.id) zatvoriSlike();
      if (mostZa === sk.id) zatvoriMost();
      obrisiSkriptu(sk.id).catch(e => poruka($('skriptaPoruka'), e.message, 'err'));
      prikaziSkripte();
    });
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
  prikaziGradivo();   // predmet gradiva dolazi iz njegovih špilova
  $('predmetiLista').replaceChildren(...predmeti().map(p => new Option(p)));
  const spilovi = sviSpilovi();
  const lista = $('spilovi');
  lista.replaceChildren();
  prikaziDeljeneSpilove();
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

// Vlasnikovi špilovi (za ostale): „Dodaj sebi“ pravi korisnikov špil sa njegovim napretkom; posle se dodaju samo nove kartice.
function prikaziDeljeneSpilove() {
  const lista = deljeniSpiskovi();
  $('odVlasnika').hidden = !lista.length;
  $('odVlasnikaLista').replaceChildren(...lista.map(d => {
    const li = document.createElement('li');
    li.className = 'stavka';
    li.innerHTML = '<div class="ime"></div><div class="dugmad"></div>';
    li.querySelector('.ime').append(d.naziv, Object.assign(document.createElement('small'), {
      textContent: [d.predmet, kartica(d.kartice.length), d.pitanja && `ispitna pitanja „${d.pitanja.naziv}“`].filter(Boolean).join(', '),
    }));
    const nove = noveZaMene(d);
    const b = Object.assign(document.createElement('button'), {
      type: 'button', className: `btn ${nove === 0 ? '' : 'zelena'}`, disabled: nove === 0,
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
    li.querySelector('.dugmad').append(b);
    return li;
  }));
}

function redSpila(s) {
  const danas = redZaUcenje(s.kartice).length;
  const li = document.createElement('li');
  li.className = 'spil';
  li.innerHTML = '<div class="ime"></div><div class="dugmad"></div>';
  const delimicno = s.izvor && s.izvor.gotovo < s.izvor.delova ? `, napravljeno iz ${broj(s.izvor.gotovo)} od ${odDelova(s.izvor.delova)} PDF-a` : '';
  li.querySelector('.ime').append(s.naziv, Object.assign(document.createElement('small'), {
    textContent: `${kartica(s.kartice.length)}, za ponavljanje sada: ${broj(danas)}${delimicno}${s.izvor?.pitanja ? `, iz ispitnih pitanja „${s.izvor.pitanja.naziv}“` : ''}`,
  }));
  const dugme = (tekst, boja, radnja, iskljuceno = false) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: `btn ${boja}`, textContent: tekst, disabled: iskljuceno });
    b.addEventListener('click', () => radnja(b));
    li.querySelector('.dugmad').append(b);
  };
  dugme('Uči', 'zelena', () => pocniUcenje(s.id), !danas);
  dugme('Kartice', 'plava', () => otvoriIzmenu(s.id));
  if (downloads) dugme('Izvezi CSV', '', () => preuzmi(`${s.naziv}.csv`, uCsv(s.kartice), 'text/csv;charset=utf-8', $('spiloviPoruka')));
  if (downloads && s.izvor?.pitanja) dugme('Pitanja i odgovori (PDF)', '', b => izveziPdf(s, b));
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
    if (dokument && !kontroler) prikaziPoglavlja();
    prikaziSkripte();
    const delovi = [n.spilova && `špilova: ${broj(n.spilova)}`, n.gradiva && `gradiva: ${broj(n.gradiva)}`, n.skupova && `skupova pitanja: ${broj(n.skupova)}`, n.skripti && `skripti: ${broj(n.skripti)}`].filter(Boolean);
    poruka($('spiloviPoruka'), delovi.length ? `Vraćeno iz kopije: ${delovi.join(', ')}.` : 'Sve iz kopije već postoji ovde; ništa nije dodato.', 'ok');
  } catch (greska) { poruka($('spiloviPoruka'), greska.message, 'err'); }
}

// PDF sa svim ispitnim pitanjima špila i njihovim celim odgovorima (bez celog odgovora: kartice tog pitanja).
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
    $('ucenjeVan').hidden = true;
    $('ucenjeStanje').textContent = '';
    ucenje.trenutna = null;
    prikaziSpilove();
    return;
  }
  ucenje.trenutna = red[0];
  $('ucenjeVan').hidden = !red[0].van;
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
