// Tok aplikacije: ključ → PDF → sređen tekst → kartice (Claude) → špil → učenje.
import { ocistiDokument, proveraOcr, podeliNaDelove, procenaTokena } from './tekst.js';
import { MODELI, klijent, karticeZaDeo, procenaCene, cena, GreskaClaude, posaljiBatch, stanjeBatcha, otkaziBatch, rezultatiBatcha, BATCH_POPUST } from './claude.js';
import { novaKartica, oceni, zaUcenje, opisRazmaka, OCENE } from './ucenje.js';
import { ucitajSpilove, sacuvajSpilove, noviSpil, uCsv, izCsv } from './skladiste.js';

const $ = id => document.getElementById(id);
const MAX_TOKENA_PO_DELU = 8000;   // manji delovi = ujednačenije kartice i manja šteta ako jedan deo ne uspe
const dolari = d => d < 0.01 ? 'manje od 0,01 $' : `oko ${d.toLocaleString('sr-RS', { maximumFractionDigits: 2 })} $`;
const broj = n => n.toLocaleString('sr-RS');

function poruka(el, tekst, vrsta = '') {
  el.hidden = !tekst;
  el.textContent = tekst || '';
  el.className = 'msg' + (vrsta ? ' ' + vrsta : '');
}

// ---------- 1. Ključ i model ----------

const kljuc = $('kljuc'), zapamti = $('zapamtiKljuc'), izborModela = $('model');
for (const m of MODELI) izborModela.add(new Option(`${m.naziv} (${m.ulaz} $ / ${m.izlaz} $)`, m.id));
izborModela.value = localStorage.getItem('model') || MODELI[0].id;
if (!izborModela.value) izborModela.value = MODELI[0].id;
kljuc.value = localStorage.getItem('kljuc') || sessionStorage.getItem('kljuc') || '';
zapamti.checked = !!localStorage.getItem('kljuc');

function sacuvajKljuc() {
  const v = kljuc.value.trim();
  sessionStorage.setItem('kljuc', v);
  if (zapamti.checked && v) localStorage.setItem('kljuc', v);
  else localStorage.removeItem('kljuc');
}
let kucanje = null;
kljuc.addEventListener('input', () => {
  sacuvajKljuc();
  osveziDugme();
  clearTimeout(kucanje);
  kucanje = setTimeout(proveriBatcheve, 800);   // stanje poslova na čekanju, kad se ključ unese
});
zapamti.addEventListener('change', sacuvajKljuc);
izborModela.addEventListener('change', () => { localStorage.setItem('model', izborModela.value); prikaziProcenu(); });
const nacin = $('nacin');
nacin.value = localStorage.getItem('nacin') || 'batch';
nacin.addEventListener('change', () => { localStorage.setItem('nacin', nacin.value); prikaziProcenu(); });

// ---------- 2. PDF → sređen tekst ----------

let dokument = null;   // { ime, tekst, delovi, tokena, sirovihTokena }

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
  poruka($('pravljenjePoruka'), '');
  const napredak = $('citanjeNapredak');
  napredak.hidden = false;
  napredak.removeAttribute('value');
  try {
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await fajl.arrayBuffer()), isEvalSupported: false }).promise;
    const strane = [];
    let sirovo = 0;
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
    const delovi = podeliNaDelove(rez.tekst, MAX_TOKENA_PO_DELU);
    dokument = {
      ime: fajl.name.replace(/\.pdf$/i, ''),
      tekst: rez.tekst, delovi,
      tokena: procenaTokena(rez.tekst),
      sirovihTokena: Math.ceil(sirovo / 3),
    };
    const upozorenje = rez.prazneStrane.length
      ? `Strane bez teksta (preskočene): ${skratiSpisak(rez.prazneStrane)}. Ako na njima ima gradiva, PDF nije potpuno OCR-ovan.`
      : '';
    poruka($('pdfPoruka'), upozorenje || 'PDF je pročitan. Tekst je spreman za slanje.', upozorenje ? 'warn' : 'ok');
    $('brStrana').textContent = broj(rez.brojStrana);
    $('brDelova').textContent = broj(delovi.length);
    $('brTokena').textContent = 'oko ' + broj(dokument.tokena);
    const usteda = Math.max(0, Math.round((1 - dokument.tokena / Math.max(1, dokument.sirovihTokena)) * 100));
    $('ustedeno').textContent = `${usteda}% manje od sirovog teksta`;
    $('ocistenTekst').value = rez.tekst;
    $('izbaceno').hidden = !rez.izbaceno.length;
    $('izbaceno').textContent = rez.izbaceno.length
      ? `Izbačeno kao deo bez gradiva (ne šalje se): ${rez.izbaceno.map(d => `„${d.naslov}“ (oko ${broj(procenaTokena('x'.repeat(d.znakova)))} tokena)`).join(', ')}.`
      : '';
    $('nazivSpila').value = dokument.ime;
    prikaziProcenu();
    $('pdfRezultat').hidden = false;
    osveziDugme();
  } catch (greska) {
    const lozinka = greska?.name === 'PasswordException';
    poruka($('pdfPoruka'), lozinka ? 'PDF je zaštićen lozinkom. Sačuvajte ga bez zaštite pa pokušajte ponovo.' : `PDF ne može da se pročita: ${greska?.message || greska}`, 'err');
  } finally {
    napredak.hidden = true;
  }
});

function skratiSpisak(brojevi) {
  const opsezi = [];
  for (const b of brojevi) {
    const p = opsezi[opsezi.length - 1];
    if (p && b === p[1] + 1) p[1] = b; else opsezi.push([b, b]);
  }
  const tekst = opsezi.map(([a, b]) => a === b ? `${a}` : `${a}–${b}`);
  return tekst.length > 12 ? tekst.slice(0, 12).join(', ') + ' …' : tekst.join(', ');
}

function prikaziProcenu() {
  if (!dokument) return;
  const popust = nacin.value === 'batch' ? BATCH_POPUST : 1;
  $('procenaCene').textContent = dolari(procenaCene(izborModela.value, dokument.tokena, dokument.delovi.length, popust));
}

$('preuzmiTekst').addEventListener('click', () => {
  if (!dokument) return;
  preuzmi(`${dokument.ime}.txt`, dokument.tekst, 'text/plain;charset=utf-8');
});

// ---------- Pravljenje kartica ----------

let kontroler = null;

function osveziDugme() {
  $('napravi').disabled = !dokument || !kljuc.value.trim() || !!kontroler;
  $('napravi').title = !kljuc.value.trim() ? 'Najpre unesite API ključ (korak 1).' : '';
}

$('napravi').addEventListener('click', async () => {
  if (!dokument || kontroler) return;
  if (nacin.value === 'batch') return posaljiNaCekanje();
  const api = klijent(kljuc.value.trim());
  const modelId = izborModela.value;
  const spilovi = ucitajSpilove();
  const spil = noviSpil($('nazivSpila').value.trim() || dokument.ime);
  spilovi.unshift(spil);
  kontroler = new AbortController();
  osveziDugme();
  $('otkazi').hidden = false;
  const napredak = $('pravljenjeNapredak');
  napredak.hidden = false;
  napredak.max = dokument.delovi.length;
  napredak.value = 0;
  const potrosnja = { ulaz: 0, izlaz: 0 };
  const preskoceni = [];
  let prekid = null;
  for (let i = 0; i < dokument.delovi.length; i++) {
    poruka($('pravljenjePoruka'), `Claude pravi kartice: deo ${i + 1} od ${dokument.delovi.length}${spil.kartice.length ? `, do sada ${broj(spil.kartice.length)} kartica` : ''}…`);
    try {
      const rez = await karticeZaDeo(api, { modelId, gustina: $('gustina').value, deo: dokument.delovi[i], izvor: dokument.ime, signal: kontroler.signal });
      spil.kartice.push(...rez.kartice.map(k => novaKartica(k.pitanje, k.odgovor)));
      potrosnja.ulaz += rez.potrosnja.ulaz; potrosnja.izlaz += rez.potrosnja.izlaz;
    } catch (e) {
      if (e.potrosnja) { potrosnja.ulaz += e.potrosnja.ulaz; potrosnja.izlaz += e.potrosnja.izlaz; }
      if (!(e instanceof GreskaClaude) || e.kraj) { prekid = e.message; break; }
      preskoceni.push(`deo ${i + 1}: ${e.message}`);
    }
    // Čuva se posle svakog dela: ako se prekine (greška, zatvoren tab), napravljene kartice ostaju.
    if (spil.kartice.length) sacuvajSpilove(spilovi);
    napredak.value = i + 1;
  }
  kontroler = null;
  $('otkazi').hidden = true;
  napredak.hidden = true;
  osveziDugme();
  if (!spil.kartice.length) spilovi.shift();
  sacuvajSpilove(spilovi);
  prikaziSpilove();
  const potroseno = `Potrošeno ${broj(potrosnja.ulaz)} + ${broj(potrosnja.izlaz)} tokena, ${dolari(cena(modelId, potrosnja))}.`;
  const sazetak = `Napravljeno ${broj(spil.kartice.length)} kartica u špilu „${spil.naziv}“. ${potroseno}`;
  if (prekid) poruka($('pravljenjePoruka'), `${prekid} ${spil.kartice.length ? sazetak : potroseno}`, 'err');
  else if (preskoceni.length) poruka($('pravljenjePoruka'), `${sazetak} Preskočeno: ${preskoceni.join(' ')}`, 'warn');
  else poruka($('pravljenjePoruka'), sazetak, 'ok');
});

$('otkazi').addEventListener('click', () => kontroler?.abort());

// ---------- Batch: upola cene, kartice stižu kasnije ----------
// Poslati poslovi se pamte u browseru; stanje se proverava kad se strana otvori i svakog minuta dok je otvorena.
// Anthropic čuva rezultate 29 dana, pa se kartice mogu preuzeti i ako se strana zatvori pre kraja.

const POSLOVI = 'batch-poslovi';
const ucitajPoslove = () => { try { return JSON.parse(localStorage.getItem(POSLOVI)) || []; } catch { return []; } };
const sacuvajPoslove = p => localStorage.setItem(POSLOVI, JSON.stringify(p));

async function posaljiNaCekanje() {
  const dugme = $('napravi');
  dugme.disabled = true;
  poruka($('pravljenjePoruka'), `Šaljem ${broj(dokument.delovi.length)} delova…`);
  try {
    const modelId = izborModela.value;
    const batch = await posaljiBatch(klijent(kljuc.value.trim()), { modelId, gustina: $('gustina').value, delovi: dokument.delovi, izvor: dokument.ime });
    sacuvajPoslove([...ucitajPoslove(), { id: batch.id, modelId, naziv: $('nazivSpila').value.trim() || dokument.ime, delova: dokument.delovi.length, poslat: Date.now() }]);
    poruka($('pravljenjePoruka'), 'Poslato. Kartice obično stižu za nekoliko minuta do sat vremena (najviše 24 h). Špil se pojavljuje sam ispod, u koraku 3. Stranu možeš i da zatvoriš; kartice se preuzimaju kad je ponovo otvoriš (isti browser, isti ključ).', 'ok');
    prikaziCekanje();
    zakaziProveru();
  } catch (e) {
    poruka($('pravljenjePoruka'), e.message, 'err');
  } finally {
    osveziDugme();
  }
}

function prikaziCekanje(stanja = {}) {
  const poslovi = ucitajPoslove();
  const lista = $('cekanje');
  lista.hidden = !poslovi.length;
  lista.replaceChildren(...poslovi.map(p => {
    const li = document.createElement('li');
    li.className = 'spil';
    li.innerHTML = '<div class="ime"></div><div class="dugmad"></div>';
    const st = stanja[p.id];
    const gotovo = st ? st.request_counts.succeeded + st.request_counts.errored + st.request_counts.canceled + st.request_counts.expired : 0;
    const opis = !kljuc.value.trim() ? 'čeka; unesi API ključ (korak 1) da se proveri stanje'
      : st?.greska ? st.greska
      : st ? `Claude radi: gotovo ${broj(gotovo)} od ${broj(p.delova)} delova` : 'proveravam stanje…';
    li.querySelector('.ime').append(p.naziv, Object.assign(document.createElement('small'), { textContent: `Upola cene, poslato ${new Date(p.poslat).toLocaleString('sr-RS', { dateStyle: 'short', timeStyle: 'short' })}: ${opis}` }));
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'btn crvena', textContent: 'Otkaži' });
    b.addEventListener('click', async () => {
      if (!confirm(`Otkazati pravljenje špila „${p.naziv}“? Delovi koji su već gotovi se ipak naplaćuju i stižu kao špil.`)) return;
      try { await otkaziBatch(klijent(kljuc.value.trim()), p.id); proveriBatcheve(); }
      catch (e) { poruka($('spiloviPoruka'), e.message, 'err'); }
    });
    li.querySelector('.dugmad').append(b);
    return li;
  }));
}

let proveraTajmer = null, proveraTraje = false;
function zakaziProveru() {
  clearTimeout(proveraTajmer);
  if (ucitajPoslove().length) proveraTajmer = setTimeout(proveriBatcheve, 60_000);
}

async function proveriBatcheve() {
  const poslovi = ucitajPoslove();
  if (!poslovi.length || proveraTraje) return;
  if (!kljuc.value.trim()) { prikaziCekanje(); return; }
  proveraTraje = true;
  const api = klijent(kljuc.value.trim());
  const stanja = {};
  try {
    for (const p of poslovi) {
      try {
        const st = await stanjeBatcha(api, p.id);
        stanja[p.id] = st;
        if (st.processing_status === 'ended') await preuzmiBatch(api, p);
      } catch (e) {
        stanja[p.id] = { greska: e.message };
      }
    }
  } finally {
    proveraTraje = false;
  }
  prikaziCekanje(stanja);
  zakaziProveru();
}

async function preuzmiBatch(api, posao) {
  const rez = await rezultatiBatcha(api, posao.id);
  const spilovi = ucitajSpilove();
  if (rez.kartice.length) {
    const spil = noviSpil(posao.naziv);
    spil.kartice = rez.kartice.map(k => novaKartica(k.pitanje, k.odgovor));
    spilovi.unshift(spil);
    if (!sacuvajSpilove(spilovi)) { poruka($('spiloviPoruka'), 'Nema mesta u browseru za nove kartice. Obriši neki špil pa otvori stranu ponovo.', 'err'); return; }
  }
  sacuvajPoslove(ucitajPoslove().filter(p => p.id !== posao.id));
  const potroseno = `Potrošeno ${broj(rez.potrosnja.ulaz)} + ${broj(rez.potrosnja.izlaz)} tokena, ${dolari(cena(posao.modelId, rez.potrosnja, BATCH_POPUST))}.`;
  const tekst = rez.kartice.length ? `Stigao je špil „${posao.naziv}“: ${broj(rez.kartice.length)} kartica. ${potroseno}` : `Za „${posao.naziv}“ nije napravljena nijedna kartica. ${potroseno}`;
  poruka($('spiloviPoruka'), rez.preskoceni.length ? `${tekst} Preskočeno: ${rez.preskoceni.join(' ')}` : tekst, rez.kartice.length && !rez.preskoceni.length ? 'ok' : 'warn');
  prikaziSpilove();
}

// ---------- 3. Špilovi ----------

function prikaziSpilove() {
  const spilovi = ucitajSpilove();
  const lista = $('spilovi');
  lista.replaceChildren();
  if (!spilovi.length) {
    const li = document.createElement('li');
    li.className = 'prazno';
    li.textContent = 'Još nema špilova. Napravi ih iz PDF-a ili uvezi CSV.';
    lista.append(li);
    return;
  }
  for (const s of spilovi) {
    const danas = zaUcenje(s.kartice).length;
    const li = document.createElement('li');
    li.className = 'spil';
    li.innerHTML = '<div class="ime"></div><div class="dugmad"></div>';
    li.querySelector('.ime').append(s.naziv, Object.assign(document.createElement('small'), {
      textContent: `${broj(s.kartice.length)} kartica, za ponavljanje sada: ${broj(danas)}`,
    }));
    const dugme = (tekst, boja, radnja, iskljuceno = false) => {
      const b = Object.assign(document.createElement('button'), { type: 'button', className: `btn ${boja}`, textContent: tekst, disabled: iskljuceno });
      b.addEventListener('click', radnja);
      li.querySelector('.dugmad').append(b);
    };
    dugme('Uči', 'zelena', () => pocniUcenje(s.id), !danas);
    dugme('Kartice', 'plava', () => otvoriIzmenu(s.id));
    dugme('Izvezi CSV', '', () => preuzmi(`${s.naziv}.csv`, uCsv(s.kartice), 'text/csv;charset=utf-8'));
    dugme('Obriši', 'crvena', () => {
      if (!confirm(`Obrisati špil „${s.naziv}“ i sav napredak u njemu?`)) return;
      sacuvajSpilove(ucitajSpilove().filter(x => x.id !== s.id));
      prikaziSpilove();
    });
    lista.append(li);
  }
}

$('uvozCsv').addEventListener('change', async e => {
  const fajl = e.target.files[0];
  e.target.value = '';
  if (!fajl) return;
  const kartice = izCsv(await fajl.text());
  if (!kartice.length) { poruka($('spiloviPoruka'), 'U fajlu nema kartica. Očekuje se red „pitanje;odgovor“ (može i zarez ili tab).', 'err'); return; }
  const spilovi = ucitajSpilove();
  const spil = noviSpil(fajl.name.replace(/\.(csv|tsv|txt)$/i, ''));
  spil.kartice = kartice;
  spilovi.unshift(spil);
  poruka($('spiloviPoruka'), sacuvajSpilove(spilovi) ? `Uvezeno ${broj(kartice.length)} kartica.` : 'Nema mesta u browseru za nove kartice.', 'ok');
  prikaziSpilove();
});

function preuzmi(ime, sadrzaj, tip) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([sadrzaj], { type: tip })), download: ime.replace(/[\\/:*?"<>|]/g, '_') });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- Izmena kartica ----------

let izmenaId = null;

function otvoriIzmenu(id) {
  const s = ucitajSpilove().find(x => x.id === id);
  if (!s) return;
  izmenaId = id;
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
  const spilovi = ucitajSpilove();
  const s = spilovi.find(x => x.id === izmenaId);
  if (!s) return;
  const stare = new Map(s.kartice.map(k => [k.id, k]));
  s.kartice = [...$('izmenaLista').children].map(li => {
    const [p, o] = li.querySelectorAll('textarea');
    const k = stare.get(li.dataset.id) || novaKartica('', '');
    return { ...k, id: li.dataset.id, pitanje: p.value.trim(), odgovor: o.value.trim() };
  }).filter(k => k.pitanje && k.odgovor);
  sacuvajSpilove(spilovi);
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
  const s = ucitajSpilove().find(x => x.id === ucenje.spilId);
  const red = s ? zaUcenje(s.kartice) : [];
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
  const spilovi = ucitajSpilove();
  const s = spilovi.find(x => x.id === ucenje.spilId);
  const i = s?.kartice.findIndex(k => k.id === ucenje.trenutna.id);
  if (i >= 0) s.kartice[i] = oceni(s.kartice[i], ocena);
  sacuvajSpilove(spilovi);
  ucenje.uradjeno++;
  sledecaKartica();
}

$('prikaziOdgovor').addEventListener('click', prikaziOdgovor);
$('zavrsiUcenje').addEventListener('click', () => { $('ucenje').hidden = true; ucenje = null; prikaziSpilove(); });
// Tastatura: razmak prikazuje odgovor, 1–4 ocenjuju.
document.addEventListener('keydown', e => {
  if (!ucenje || $('ucenje').hidden || e.target.closest('input, textarea, select')) return;
  if (e.key === ' ' && !$('prikaziRed').hidden) { e.preventDefault(); prikaziOdgovor(); }
  else if (/^[1-4]$/.test(e.key) && !$('ocene').hidden) oceniTrenutnu(OCENE[Number(e.key) - 1].ocena);
});

prikaziSpilove();
osveziDugme();
prikaziCekanje();
proveriBatcheve();
