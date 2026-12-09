// Tok aplikacije: ključ → PDF → sređen tekst → kartice (Claude) → špil → učenje.
import { ocistiDokument, proveraOcr, podeliNaDelove, procenaTokena } from './tekst.js';
import { MODELI, klijent, karticeZaDeo, procenaCene, cena, GreskaClaude } from './claude.js';
import { novaKartica, oceni, redZaUcenje, opisRazmaka, OCENE } from './ucenje.js';
import { K, prenesiStaraImena, ucitajSpilove, izmeniSpilove, noviSpil, uCsv, izCsv } from './skladiste.js';

const $ = id => document.getElementById(id);
const MAX_TOKENA_PO_DELU = 8000;   // manji delovi = ujednačenije kartice i manja šteta ako jedan deo ne uspe
const dolari = d => d < 0.01 ? 'manje od 0,01 $' : `oko ${d.toLocaleString('sr-RS', { maximumFractionDigits: 2 })} $`;
const broj = n => n.toLocaleString('sr-RS');
// 1 kartica, 2–4 kartice, 5 kartica, 11–14 kartica, 21 kartica, 22 kartice…
const kartica = n => `${broj(n)} ${n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'kartice' : 'kartica'}`;
const NEMA_MESTA = 'Nema mesta u browseru (oko 5 MB je puno). Izvezi i obriši špil koji ti ne treba, pa pokušaj ponovo.';

function poruka(el, tekst, vrsta = '') {
  el.hidden = !tekst;
  el.textContent = tekst || '';
  el.className = 'msg' + (vrsta ? ' ' + vrsta : '');
}

// ---------- 1. Ključ i model ----------

prenesiStaraImena(v => MODELI.some(m => m.id === v));
const kljuc = $('kljuc'), zapamti = $('zapamtiKljuc'), izborModela = $('model');
for (const m of MODELI) izborModela.add(new Option(`${m.naziv} (${m.ulaz} $ / ${m.izlaz} $)`, m.id));
izborModela.value = localStorage.getItem(K.model) || MODELI[0].id;
if (!izborModela.value) izborModela.value = MODELI[0].id;
kljuc.value = localStorage.getItem(K.kljuc) || sessionStorage.getItem(K.kljuc) || '';
zapamti.checked = !!localStorage.getItem(K.kljuc);

function sacuvajKljuc() {
  const v = kljuc.value.trim();
  sessionStorage.setItem(K.kljuc, v);
  if (zapamti.checked && v) localStorage.setItem(K.kljuc, v);
  else localStorage.removeItem(K.kljuc);
}
kljuc.addEventListener('input', () => { sacuvajKljuc(); osveziDugme(); });
zapamti.addEventListener('change', sacuvajKljuc);
izborModela.addEventListener('change', () => { localStorage.setItem(K.model, izborModela.value); prikaziProcenu(); });
// Batch (upola cene) je bio ponuđen, ali Anthropic ne dozvoljava Batch API iz browsera (CORS), pa je uklonjen.
localStorage.removeItem('batch-poslovi');
localStorage.removeItem('nacin');

// ---------- 2. PDF → sređen tekst ----------

let dokument = null;   // { ime, tekst, delovi, tokena }; pravljenje kartica radi sa svojom kopijom, pa novi PDF ne smeta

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
    const delovi = podeliNaDelove(rez.tekst, MAX_TOKENA_PO_DELU);
    dokument = {
      ime: fajl.name.replace(/\.pdf$/i, ''),
      tekst: rez.tekst, delovi,
      tokena: procenaTokena(rez.tekst),
    };
    const upozorenje = rez.prazneStrane.length
      ? `Strane bez teksta (preskočene): ${skratiSpisak(rez.prazneStrane)}. Ako na njima ima gradiva, PDF nije potpuno OCR-ovan.`
      : '';
    poruka($('pdfPoruka'), upozorenje || 'PDF je pročitan. Tekst je spreman za slanje.', upozorenje ? 'warn' : 'ok');
    $('brStrana').textContent = broj(rez.brojStrana);
    $('brDelova').textContent = broj(delovi.length);
    $('brTokena').textContent = 'oko ' + broj(dokument.tokena);
    const usteda = Math.max(0, Math.round((1 - rez.tekst.length / Math.max(1, sirovo)) * 100));
    $('ustedeno').textContent = `${usteda}% manje od sirovog teksta`;
    $('ocistenTekst').value = rez.tekst;
    $('izbaceno').hidden = !rez.izbaceno.length;
    $('izbaceno').textContent = rez.izbaceno.length
      ? `Izbačeno kao deo bez gradiva (ne šalje se): ${rez.izbaceno.map(d => `„${d.naslov}“ (oko ${broj(d.tokena)} tokena)`).join(', ')}.`
      : '';
    $('nazivSpila').value = dokument.ime;
    prikaziProcenu();
    $('pdfRezultat').hidden = false;
    osveziDugme();
  } catch (greska) {
    const lozinka = greska?.name === 'PasswordException';
    poruka($('pdfPoruka'), lozinka ? 'PDF je zaštićen lozinkom. Sačuvaj ga bez zaštite pa pokušaj ponovo.' : `PDF ne može da se pročita: ${greska?.message || greska}`, 'err');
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
  $('procenaCene').textContent = dolari(procenaCene(izborModela.value, dokument.tokena, dokument.delovi.length));
}

$('preuzmiTekst').addEventListener('click', () => {
  if (!dokument) return;
  preuzmi(`${dokument.ime}.txt`, dokument.tekst, 'text/plain;charset=utf-8');
});

// ---------- Pravljenje kartica ----------

let kontroler = null;

function osveziDugme() {
  $('napravi').disabled = !dokument || !kljuc.value.trim() || !!kontroler;
  $('napravi').title = !kljuc.value.trim() ? 'Najpre unesi API ključ (korak 1).' : '';
}

$('napravi').addEventListener('click', async () => {
  if (!dokument || kontroler) return;
  const dok = dokument;   // novi PDF učitan dok ovo traje ne menja posao koji je već počeo
  const api = klijent(kljuc.value.trim());
  const modelId = izborModela.value;
  const spil = noviSpil($('nazivSpila').value.trim() || dok.ime);
  kontroler = new AbortController();
  osveziDugme();
  $('otkazi').hidden = false;
  const napredak = $('pravljenjeNapredak');
  napredak.hidden = false;
  napredak.max = dok.delovi.length;
  napredak.value = 0;
  const potrosnja = [];
  const preskoceni = [];
  let napravljeno = 0, rezerva = false, sacuvan = false, prekid = null;
  for (let i = 0; i < dok.delovi.length; i++) {
    poruka($('pravljenjePoruka'), `Claude pravi kartice: deo ${i + 1} od ${dok.delovi.length}${napravljeno ? `, do sada ${kartica(napravljeno)}` : ''}…`);
    let nove = [];
    try {
      const rez = await karticeZaDeo(api, { modelId, gustina: $('gustina').value, deo: dok.delovi[i], izvor: dok.ime, signal: kontroler.signal });
      nove = rez.kartice.map(k => novaKartica(k.pitanje, k.odgovor));
      potrosnja.push(...rez.potrosnja);
      rezerva ||= rez.rezerva;
    } catch (e) {
      if (e.potrosnja) potrosnja.push(...e.potrosnja);
      if (!(e instanceof GreskaClaude) || e.kraj) { prekid = e.message; break; }
      preskoceni.push(`deo ${i + 1}: ${e.message}`);
    }
    // Kartice se upisuju posle svakog dela, u špil kakav je u browseru baš sada: ako se prekine (greška, zatvoren tab),
    // napravljene ostaju, a ne gazi se ono što je u međuvremenu urađeno (učenje, uvoz, izmena, brisanje špila).
    if (nove.length) {
      let obrisan = false;
      const ok = izmeniSpilove(spilovi => {
        const s = spilovi.find(x => x.id === spil.id);
        if (s) s.kartice.push(...nove);
        else if (!sacuvan) spilovi.unshift({ ...spil, kartice: nove });
        else obrisan = true;
      });
      if (obrisan) { prekid = `Špil „${spil.naziv}“ je obrisan, pa je pravljenje prekinuto.`; break; }
      if (!ok) { prekid = NEMA_MESTA; break; }
      sacuvan = true;
      napravljeno += nove.length;
      prikaziSpilove();
    }
    napredak.value = i + 1;
  }
  kontroler = null;
  $('otkazi').hidden = true;
  napredak.hidden = true;
  osveziDugme();
  prikaziSpilove();
  const potroseno = `Potrošeno ${broj(potrosnja.reduce((n, p) => n + p.ulaz, 0))} + ${broj(potrosnja.reduce((n, p) => n + p.izlaz, 0))} tokena, ${dolari(cena(modelId, potrosnja))}${rezerva ? ' (deo je napravio rezervni model, jer je izabrani odbio tekst)' : ''}.`;
  const sazetak = `Gotovo: ${kartica(napravljeno)} u špilu „${spil.naziv}“. ${potroseno}`;
  if (prekid) poruka($('pravljenjePoruka'), `${prekid} ${napravljeno ? sazetak : potroseno}`, 'err');
  else if (preskoceni.length) poruka($('pravljenjePoruka'), `${sazetak} Preskočeno: ${preskoceni.join(' ')}`, 'warn');
  else poruka($('pravljenjePoruka'), sazetak, 'ok');
});

$('otkazi').addEventListener('click', () => kontroler?.abort());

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
    const danas = redZaUcenje(s.kartice).length;
    const li = document.createElement('li');
    li.className = 'spil';
    li.innerHTML = '<div class="ime"></div><div class="dugmad"></div>';
    li.querySelector('.ime').append(s.naziv, Object.assign(document.createElement('small'), {
      textContent: `${kartica(s.kartice.length)}, za ponavljanje sada: ${broj(danas)}`,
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
      izmeniSpilove(spilovi => { const i = spilovi.findIndex(x => x.id === s.id); if (i >= 0) spilovi.splice(i, 1); });
      if (izmenaId === s.id) { $('izmena').hidden = true; izmenaId = null; }
      if (ucenje?.spilId === s.id) zavrsiUcenje();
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
  const spil = { ...noviSpil(fajl.name.replace(/\.(csv|tsv|txt)$/i, '')), kartice };
  const ok = izmeniSpilove(spilovi => spilovi.unshift(spil));
  poruka($('spiloviPoruka'), ok ? `Uvezeno: ${kartica(kartice.length)}.` : NEMA_MESTA, ok ? 'ok' : 'err');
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
let prikazane = new Set();   // kartice koje su bile u spisku kad je otvoren; one koje Claude doda posle toga se ne diraju

function otvoriIzmenu(id) {
  const s = ucitajSpilove().find(x => x.id === id);
  if (!s) return;
  izmenaId = id;
  prikazane = new Set(s.kartice.map(k => k.id));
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
  let nadjen = false;
  const ok = izmeniSpilove(spilovi => {
    const s = spilovi.find(x => x.id === izmenaId);
    if (!s) return;
    nadjen = true;
    // Napredak u učenju se uzima iz browsera sada (ako je kartica ocenjena dok je spisak bio otvoren), a tekst iz spiska.
    const sada = new Map(s.kartice.map(k => [k.id, k]));
    const izSpiska = [...$('izmenaLista').children].map(li => {
      const [p, o] = li.querySelectorAll('textarea');
      const k = sada.get(li.dataset.id) || novaKartica('', '');
      return { ...k, id: li.dataset.id, pitanje: p.value.trim(), odgovor: o.value.trim() };
    }).filter(k => k.pitanje && k.odgovor);
    s.kartice = [...izSpiska, ...s.kartice.filter(k => !prikazane.has(k.id))];
  });
  if (!nadjen) { poruka($('spiloviPoruka'), 'Ovaj špil je u međuvremenu obrisan.', 'err'); }
  else if (!ok) { poruka($('spiloviPoruka'), NEMA_MESTA, 'err'); return; }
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
  const ok = izmeniSpilove(spilovi => {
    const s = spilovi.find(x => x.id === ucenje.spilId);
    const i = s ? s.kartice.findIndex(k => k.id === ucenje.trenutna.id) : -1;
    if (i >= 0) s.kartice[i] = oceni(s.kartice[i], ocena);
  });
  if (!ok) { $('ucenjeStanje').textContent = NEMA_MESTA; return; }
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

prikaziSpilove();
osveziDugme();
// Kartice dospevaju dok je strana otvorena: spisak špilova (broj za ponavljanje, dugme „Uči“) se osvežava svakog minuta.
setInterval(() => { if (!document.hidden) prikaziSpilove(); }, 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) prikaziSpilove(); });
