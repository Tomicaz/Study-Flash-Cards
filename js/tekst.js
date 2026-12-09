// Od teksta iz PDF-a do najkraćeg teksta koji Claude razume isto kao original.
// Sve ovde radi u browseru (i u Node-u, za testove): nema DOM-a ni mreže, pa se ništa ne plaća.
//
// Ulaz je ono što pdf.js daje za svaku stranu (getTextContent().items): komadi teksta sa položajem i veličinom slova.
// Izlaz je običan tekst: jedan pasus po redu, naslovi sa „## “ ispred. Uklanja se ono što troši tokene a ne nosi
// znanje: zaglavlja i podnožja koja se ponavljaju, brojevi strana, tačkice iz sadržaja, reči rastavljene crticom,
// višak razmaka i ligature (ﬁ → fi).

// Strana sa manje slova od ovoga smatra se praznom (sken bez OCR-a, slika, prazna strana).
export const PRAZNA_STRANA = 15;

// Gruba procena: latinica (srpski, engleski) daje oko 3 do 4 znaka po tokenu, a ćirilica manje, oko 2. Uzima se donja
// granica, da procena ne potceni cenu. Pravu potrošnju javlja API kad završi.
const CIRILICA = /[\u0400-\u04FF]/g;
export const procenaTokena = tekst => {
  const cirilica = (tekst.match(CIRILICA) || []).length;
  return Math.ceil(cirilica / 2 + (tekst.length - cirilica) / 3);
};

const normalizuj = s => s
  .normalize('NFKC')                         // ligature (ﬁ, ﬂ) i široki znaci u obične
  .replace(/­/g, '')                    // meka crtica
  .replace(/[\u0000-\u0008\u000B-\u001F\u007F�]/g, '')
  .replace(/[  -​  　]/g, ' ');

const velicinaSlova = item => Math.hypot(item.transform[2], item.transform[3]) || item.height || 10;

// Komadi teksta jedne strane → redovi (odozgo nadole), svaki sa visinom (y) i veličinom slova.
export function redoviStrane(items) {
  const komadi = items
    .filter(i => typeof i.str === 'string' && i.str.trim() !== '')
    .map(i => ({ tekst: normalizuj(i.str), x: i.transform[4], y: i.transform[5], sirina: i.width || 0, velicina: velicinaSlova(i) }))
    .sort((a, b) => b.y - a.y || a.x - b.x);
  const redovi = [];
  for (const k of komadi) {
    const red = redovi.find(r => Math.abs(r.y - k.y) < Math.max(r.velicina, k.velicina) * 0.5);
    if (red) red.komadi.push(k);
    else redovi.push({ y: k.y, velicina: k.velicina, komadi: [k] });
  }
  return redovi
    .map(r => {
      r.komadi.sort((a, b) => a.x - b.x);
      let tekst = '';
      let kraj = null;
      for (const k of r.komadi) {
        const razmak = kraj !== null && k.x - kraj > k.velicina * 0.15;
        if (tekst && razmak && !/\s$/.test(tekst) && !/^\s/.test(k.tekst)) tekst += ' ';
        tekst += k.tekst;
        kraj = k.x + k.sirina;
      }
      return { y: r.y, velicina: Math.max(...r.komadi.map(k => k.velicina)), tekst: tekst.replace(/\s+/g, ' ').trim() };
    })
    .filter(r => r.tekst)
    .sort((a, b) => b.y - a.y);
}

// Ključ za prepoznavanje zaglavlja/podnožja: isti tekst, a broj strane se menja.
const kljucIvice = t => t.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
const samoBrojStrane = t => /^[\s\-–—|.]*((strana|str\.|page|p\.)\s*)?(\d{1,4}|[ivxlcdm]{1,7})(\s*(\/|od|of)\s*\d{1,4})?[\s\-–—|.]*$/i.test(t);
const linijaSadrzaja = t => /(\.\s?){5,}\s*\d*$/.test(t) || /…{2,}\s*\d*$/.test(t);
const IVICA = 2;   // koliko redova odozgo i odozdo može biti zaglavlje ili podnožje

// Naslovi delova bez gradiva. Mora da bude ceo naslov (uz broj ili „Poglavlje“ ispred), da se ne izbaci npr. „Indeks
// telesne mase“. Srpski latinicom i ćirilicom, hrvatski i engleski.
export const BEZ_GRADIVA = new RegExp('^(\\d+[.)]?\\s*)?(' + [
  'literatura', 'korišćena literatura', 'korištena literatura', 'bibliografija', 'reference', 'izvori', 'citirana literatura',
  'indeks', 'indeks pojmova', 'indeks imena', 'predmetni registar', 'registar', 'registar pojmova', 'imenski registar', 'kazalo',
  'spisak slika', 'spisak tabela', 'spisak skraćenica', 'popis slika', 'popis tablica', 'popis literature',
  'sadržaj', 'zahvalnica', 'zahvalnost', 'o autoru', 'o autorima', 'beleška o autoru', 'beleške o autorima', 'recenzija', 'izvod iz recenzije',
  'литература', 'коришћена литература', 'библиографија', 'референце', 'извори', 'индекс', 'регистар', 'предметни регистар',
  'именски регистар', 'садржај', 'захвалница', 'о аутору', 'рецензија',
  'references', 'bibliography', 'works cited', 'further reading', 'index', 'subject index', 'author index', 'contents',
  'table of contents', 'list of figures', 'list of tables', 'acknowledgments', 'acknowledgements', 'about the author', 'about the authors',
].join('|') + ')[.:]?$', 'iu');

// Najčešća veličina slova u dokumentu (po broju slova) = veličina običnog teksta.
function velicinaTela(strane) {
  const brojac = new Map();
  for (const s of strane) for (const r of s) {
    const v = Math.round(r.velicina * 2) / 2;
    brojac.set(v, (brojac.get(v) || 0) + r.tekst.length);
  }
  let najvise = 0, velicina = 10;
  for (const [v, n] of brojac) if (n > najvise) { najvise = n; velicina = v; }
  return velicina;
}

const medijana = niz => {
  if (!niz.length) return 0;
  const s = [...niz].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

// Spaja redove pasusa: „reč-“ + „nastavak“ → „rečnastavak“ (samo kad nastavak počinje malim slovom), inače razmak.
function spojiRedove(redovi) {
  let tekst = '';
  for (const r of redovi) {
    if (!tekst) { tekst = r; continue; }
    if (/\p{L}-$/u.test(tekst) && /^\p{Ll}/u.test(r)) tekst = tekst.slice(0, -1) + r;
    else tekst += ' ' + r;
  }
  return tekst;
}

// strane: niz nizova pdf.js komada (po jedan niz za svaku stranu).
// Vraća { tekst, prazneStrane (brojevi od 1), brojStrana, uklonjeno: { ivice, brojevi, sadrzaj }, izbaceno: [{ naslov, tokena }] }.
export function ocistiDokument(stranePdf) {
  const strane = stranePdf.map(redoviStrane);
  const brojStrana = strane.length;
  const prazneStrane = [];
  strane.forEach((s, i) => {
    const slova = s.reduce((n, r) => n + r.tekst.replace(/\s/g, '').length, 0);
    if (slova < PRAZNA_STRANA) prazneStrane.push(i + 1);
  });

  // Zaglavlja i podnožja: isti red (do broja strane) na ivici bar 30% strana, a najmanje 3.
  const naIvici = new Map();
  for (const s of strane) {
    const ivica = new Set([...s.slice(0, IVICA), ...s.slice(-IVICA)].map(r => kljucIvice(r.tekst)));
    for (const k of ivica) naIvici.set(k, (naIvici.get(k) || 0) + 1);
  }
  const prag = Math.max(3, Math.ceil(brojStrana * 0.3));
  const ponovljeno = new Set([...naIvici].filter(([, n]) => n >= prag).map(([k]) => k));
  const uklonjeno = { ivice: 0, brojevi: 0, sadrzaj: 0 };

  const telo = velicinaTela(strane);
  const pasusi = [];   // { tekst, naslov }
  for (const s of strane) {
    const redovi = s.filter((r, i) => {
      const ivica = i < IVICA || i >= s.length - IVICA;
      if (ivica && ponovljeno.has(kljucIvice(r.tekst))) { uklonjeno.ivice++; return false; }
      if (ivica && samoBrojStrane(r.tekst)) { uklonjeno.brojevi++; return false; }
      if (linijaSadrzaja(r.tekst)) { uklonjeno.sadrzaj++; return false; }
      return true;
    });
    if (!redovi.length) continue;
    const razmaci = [];
    for (let i = 1; i < redovi.length; i++) razmaci.push(redovi[i - 1].y - redovi[i].y);
    const obican = medijana(razmaci.filter(r => r > 0)) || telo * 1.2;

    let trenutni = null;
    const zavrsi = () => { if (trenutni) pasusi.push({ naslov: trenutni.naslov, tekst: spojiRedove(trenutni.redovi) }); trenutni = null; };
    redovi.forEach((r, i) => {
      const naslov = r.velicina >= telo * 1.15 && r.tekst.length <= 120;
      const razmak = i > 0 ? redovi[i - 1].y - r.y : 0;
      const novi = !trenutni || trenutni.naslov !== naslov || razmak > obican * 1.45;
      if (novi) { zavrsi(); trenutni = { naslov, redovi: [] }; }
      trenutni.redovi.push(r.tekst);
    });
    zavrsi();
    pasusi[pasusi.length - 1].krajStrane = true;
  }

  // Pasus koji se nastavlja na sledećoj strani: prethodni se ne završava znakom kraja rečenice, a sledeći počinje malim slovom.
  const spojeni = [];
  for (const p of pasusi) {
    const pret = spojeni[spojeni.length - 1];
    if (pret && pret.krajStrane && !pret.naslov && !p.naslov && !/[.!?:;"”»)]$/.test(pret.tekst) && /^\p{Ll}/u.test(p.tekst)) {
      pret.tekst = spojiRedove([pret.tekst, p.tekst]);
      pret.krajStrane = p.krajStrane;
    } else spojeni.push({ ...p });
  }
  // Naslov u više redova (veliki naslovi se prelamaju) ostaje jedan naslov.
  const konacni = [];
  for (const p of spojeni) {
    const pret = konacni[konacni.length - 1];
    if (pret && pret.naslov && p.naslov && !pret.krajStrane && pret.tekst.length + p.tekst.length < 160) {
      pret.tekst += ' ' + p.tekst;
      pret.krajStrane = p.krajStrane;
    } else konacni.push(p);
  }
  // Naslov iza kog odmah ide drugi naslov (npr. „Sadržaj“ kad se tačkice uklone) ne nosi ništa.
  for (let i = konacni.length - 1; i >= 0; i--) {
    if (konacni[i].naslov && (i === konacni.length - 1 || konacni[i + 1].naslov)) konacni.splice(i, 1);
  }
  // Delovi knjige bez gradiva (literatura, indeks, registar…): izbacuju se naslov i sve do sledećeg naslova.
  const izbaceno = [];
  const bezGradiva = [];
  for (let i = 0; i < konacni.length; i++) {
    const p = konacni[i];
    if (p.naslov && BEZ_GRADIVA.test(p.tekst.trim())) {
      let tokena = 0, j = i + 1;
      while (j < konacni.length && !konacni[j].naslov) tokena += procenaTokena(konacni[j++].tekst);
      izbaceno.push({ naslov: p.tekst.trim(), tokena });
      i = j - 1;
    } else bezGradiva.push(p);
  }
  const tekst = bezGradiva.map(p => (p.naslov ? '## ' : '') + p.tekst.replace(/\s+/g, ' ').trim()).filter(t => t && t !== '##').join('\n');
  return { tekst, prazneStrane, brojStrana, uklonjeno, izbaceno };
}

// Da li je PDF upotrebljiv: odbija se ako nema teksta ili je više od polovine strana prazno (sken bez OCR-a).
export function proveraOcr({ prazneStrane, brojStrana, tekst }) {
  if (!tekst.trim() || prazneStrane.length === brojStrana) return { ok: false, razlog: 'PDF nema tekstualni sloj. Najpre ga provuci kroz OCR (npr. Adobe Acrobat, ABBYY FineReader, ocrmypdf).' };
  if (prazneStrane.length > brojStrana / 2) return { ok: false, razlog: `Na ${prazneStrane.length} od ${brojStrana} strana nema teksta. Izgleda da PDF nije OCR-ovan ili je OCR delimičan.` };
  return { ok: true };
}

// Poglavlja za izbor: tekst podeljen po naslovima („## “); tekst pre prvog naslova je poglavlje bez naslova.
// Spojena redom ('\n'), sva poglavlja daju isti tekst kao ulaz.
export function poglavlja(tekst) {
  const lista = [];
  for (const red of tekst ? tekst.split('\n') : []) {
    if (red.startsWith('## ') || !lista.length) lista.push({ naslov: red.startsWith('## ') ? red.slice(3) : '', redovi: [] });
    lista[lista.length - 1].redovi.push(red);
  }
  return lista.map(p => {
    const t = p.redovi.join('\n');
    return { naslov: p.naslov, tekst: t, tokena: procenaTokena(t) };
  });
}

// Deli tekst na delove od najviše maxTokena (procena), po naslovima kad je moguće, inače po pasusima, a predugačak pasus
// po rečenicama. Svaki deo zna poslednji naslov pre sebe (kontekst za Claude-a).
export function podeliNaDelove(tekst, maxTokena = 8000) {
  const delovi = [];
  let trenutni = [], tokena = 0, naslov = '', naslovDela = '';
  const zavrsi = () => {
    if (trenutni.some(r => r.trim() && !r.startsWith('## '))) delovi.push({ naslov: naslovDela, tekst: trenutni.join('\n') });
    trenutni = []; tokena = 0; naslovDela = naslov;
  };
  const dodaj = red => {
    const t = procenaTokena(red + '\n');
    if (tokena + t > maxTokena && trenutni.length) zavrsi();
    trenutni.push(red); tokena += t;
  };
  for (const red of tekst.split('\n')) {
    if (red.startsWith('## ')) {
      naslov = red.slice(3);
      // Novi naslov započinje novi deo ako je tekući već bar do pola pun, da se poglavlja ne cepaju bez potrebe.
      if (tokena > maxTokena / 2) zavrsi();
      if (!trenutni.length) naslovDela = naslov;
      dodaj(red);
    } else if (procenaTokena(red) > maxTokena) {
      for (const recenica of red.match(/[^.!?]+[.!?]+["”»)]*\s*|[^.!?]+$/g) || [red]) {
        if (procenaTokena(recenica) > maxTokena) {
          // Rečenica duža od celog dela (npr. tabela bez tačaka): seče se na komade od po maxTokena.
          const znakova = Math.floor(maxTokena * recenica.length / procenaTokena(recenica)) - 1;
          for (let i = 0; i < recenica.length; i += znakova) dodaj(recenica.slice(i, i + znakova));
        } else dodaj(recenica.trim());
      }
    } else dodaj(red);
  }
  zavrsi();
  return delovi;
}
