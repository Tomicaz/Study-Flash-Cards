// Ceo sajt u pravom browseru (Chromium preko Playwright-a), sa lažnim Claude okruženjem (window.claude: sample, db, user,
// downloads), kakvo artifakt dobija na claude.ai. Ništa se ne šalje Claude-u.
import { readFileSync } from 'node:fs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';

const KOREN = fileURLToPath(new URL('..', import.meta.url));

const TIPOVI = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.pdf': 'application/pdf' };
let server, adresa, browser;

before(async () => {
  server = createServer(async (req, res) => {
    let put = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
    if (put.endsWith('/')) put += 'index.html';
    try {
      const sadrzaj = await readFile(join(KOREN, put));
      res.writeHead(200, { 'content-type': TIPOVI[extname(put)] || 'application/octet-stream' }).end(sadrzaj);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  adresa = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); });

// Lažno Claude okruženje. Baza čuva dokumente u localStorage-u, pa preživljava ponovno učitavanje strane (kao prava baza).
// Odgovore Claude-a daje test, kroz window.__pitajClaude (prompt → { odgovor } ili { greska }).
const LAZNI_CLAUDE = `(() => {
  const docs = (() => { try { return JSON.parse(localStorage.getItem('__baza')) || {}; } catch { return {}; } })();
  const sacuvaj = () => localStorage.setItem('__baza', JSON.stringify(docs));
  const pauza = () => new Promise(r => setTimeout(r, 2));
  const objekat = v => v && typeof v === 'object' && !Array.isArray(v);
  const spoji = (a, b) => { const r = { ...a }; for (const [k, v] of Object.entries(b)) r[k] = objekat(v) && objekat(r[k]) ? spoji(r[k], v) : v; return r; };
  const snimak = (path, d) => ({ id: path.split('/').pop(), exists: !!d, data: () => d && structuredClone(d), metadata: { fromCache: false, hasPendingWrites: false } });
  // window.__gost: posetilac bez prava pisanja (Viewer); platforma mu ne kaže pravo (can → null), upis se odbija.
  // Kao pravila prave baze: sve van data/users/ piše samo vlasnik; svoj deo (data/users/<id>/) piše i član (Editor).
  const provera = path => {
    if (window.__gost) throw { code: 'invalid_argument', message: 'bez prava pisanja' };
    if (window.__clan && !path.startsWith('data/users/clan1/')) throw { code: 'invalid_argument', message: 'piše samo svoj deo' };
    if (window.__dbGreska) throw { code: window.__dbGreska, message: window.__dbGreska };
  };
  const doc = path => ({ path, id: path.split('/').pop(),
    get: async () => { await pauza(); return snimak(path, docs[path]); },
    set: async d => { await pauza(); provera(path); docs[path] = structuredClone(d); sacuvaj(); },
    update: async d => { await pauza(); provera(path); if (!docs[path]) throw { code: 'invalid_argument', message: 'nema dokumenta ' + path }; docs[path] = spoji(docs[path], structuredClone(d)); sacuvaj(); },
    delete: async () => { await pauza(); provera(path); delete docs[path]; sacuvaj(); },
    collection: sub => kolekcija(path + '/' + sub) });
  const kolekcija = path => ({ path,
    doc: id => doc(path + '/' + id),
    get: async () => {
      await pauza();
      const d = Object.keys(docs).filter(p => p.startsWith(path + '/') && !p.slice(path.length + 1).includes('/')).sort().map(p => snimak(p, docs[p]));
      return { docs: d, size: d.length, empty: !d.length };
    } });
  // Kao pravi sample: { text, truncated, modelApplied }; modelApplied samo kad je odgovorio baš navedeni model.
  const sample = (input, opts = {}) => new Promise((res, rej) => {
    if (opts.signal?.aborted) return rej({ code: 'cancelled', message: '' });
    opts.signal?.addEventListener('abort', () => rej({ code: 'cancelled', message: '' }));
    window.__pitajClaude(input, { model: opts.model, modelTier: opts.modelTier, ...(opts.images ? { slika: opts.images.length } : {}) }).then(r => r.greska
      ? rej({ code: r.greska, message: r.greska, reason: r.reason })
      : res({ text: r.tekst ?? JSON.stringify(r.odgovor), truncated: false, modelTierApplied: opts.modelTier,
          ...(r.zamena ? {} : { modelApplied: opts.model }) }));
  });
  sample.json = async () => { throw { code: 'invalid_request', message: 'aplikacija koristi sample' }; };
  sample.limits = async () => ({ maxPromptBytes: 262144, images: { maxCount: 2, maxInputBytes: 2e7, mediaTypes: ['image/jpeg', 'image/png'] } });
  window.__preuzeto = [];
  const downloads = { save: async ({ filename, data }) => {
    window.__preuzeto.push({ filename, tekst: typeof data === 'string' ? data : await data.text(), blob: typeof data === 'string' ? null : data });
    return { status: 'saved' };
  } };
  // window.__bezPreuzimanja: prikaz u kom preuzimanje fajlova nije dozvoljeno (use('downloads') → null).
  const mogucnosti = { db: { doc, collection: kolekcija }, // window.__clan: drugi korisnik koji sme da upisuje u svoj deo (npr. Editor), ali nije vlasnik.
    user: {
      id: async () => window.__gost ? 'gost1' : window.__clan ? 'clan1' : 'korisnik1',
      isOwner: async () => !window.__gost && !window.__clan,
      // data.write: deljeni dokumenti, koje po pravilu baze piše samo vlasnik.
      can: async ime => ime === 'data.write' ? (window.__gost ? null : !window.__clan) : false,
    }, sample, downloads };
  window.claude = { use: async ime => { await new Promise(r => setTimeout(r, 5)); return ime === 'downloads' && window.__bezPreuzimanja ? null : mogucnosti[ime] ?? null; } };
})();`;

// Kartice na rasklapanje: pre radnje nad elementom u zatvorenoj kartici, kartica se otvori (kao da je korisnik
// dodirnuo njen naslov), pa testovi ne moraju da znaju u kojoj je kartici koje dugme.
function otvaraKartice(strana) {
  const otvori = sel => strana.locator(sel).first().evaluate(el => {
    const k = el.closest('details.panel');
    if (k && !k.open) k.querySelector(':scope > summary').click();
  }, null, { timeout: 5000 }).catch(() => {});
  for (const ime of ['click', 'fill', 'check', 'uncheck', 'selectOption', 'setInputFiles', 'inputValue', 'isChecked']) {
    const izvorna = strana[ime].bind(strana);
    strana[ime] = async (sel, ...ostalo) => { await otvori(sel); return izvorna(sel, ...ostalo); };
  }
  const cekaj = strana.waitForSelector.bind(strana);
  strana.waitForSelector = async (sel, o = {}) => {
    if ((o.state || 'visible') === 'visible') {
      await strana.locator(sel).first().waitFor({ state: 'attached', timeout: o.timeout ?? 30000 });
      await otvori(sel);
    }
    return cekaj(sel, o);
  };
}

// claude(prompt, n) → { odgovor } | { greska }, može i da čeka. opcije.poGrupi: najviše pitanja skripte u jednom
// zahtevu za kartice (više poziva iz male skripte); opcije.pre: kod pre učitavanja strane; opcije.bezClaudea: strana
// otvorena van Claude-a.
// opcije.telefon: ekran i dodir kao na iPhone-u.
// opcije.baza: početni sadržaj lažne baze artifakta (samo pri prvom otvaranju; posle ponovnog učitavanja ostaje njen).
async function novaStrana(claude = uspeh(1), { poGrupi, pre, bezClaudea, znakovaPoDokumentu, baza: pocetna, telefon } = {}) {
  const kontekst = await browser.newContext({ reducedMotion: 'reduce',
    ...(telefon ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : {}) });
  const strana = await kontekst.newPage();
  otvaraKartice(strana);
  const pitanja = [], opcije = [];
  await strana.exposeFunction('__pitajClaude', async (prompt, o) => { pitanja.push(prompt); opcije.push(o); return claude(prompt, pitanja.length); });
  if (pocetna) await strana.addInitScript(`if (!sessionStorage.getItem('__pocetna')) { sessionStorage.setItem('__pocetna', '1'); localStorage.setItem('__baza', ${JSON.stringify(JSON.stringify(pocetna))}); }`);
  if (!bezClaudea) await strana.addInitScript(LAZNI_CLAUDE);
  if (pre) await strana.addInitScript(pre);
  if (znakovaPoDokumentu) await strana.route('**/js/skladiste.js', async route => {
    const odgovor = await route.fetch();
    route.fulfill({ response: odgovor, body: (await odgovor.text()).replace(/ZNAKOVA_PO_DOKUMENTU = \d+/, `ZNAKOVA_PO_DOKUMENTU = ${znakovaPoDokumentu}`) });
  });
  if (poGrupi) await strana.route('**/js/app.js', async route => {
    const odgovor = await route.fetch();
    route.fulfill({ response: odgovor, body: (await odgovor.text()).replace(/MAX_PITANJA_ZA_KARTICE = \d+/, `MAX_PITANJA_ZA_KARTICE = ${poGrupi}`) });
  });
  const greske = [];
  strana.on('pageerror', e => greske.push(e.message));
  strana.on('console', p => p.type() === 'error' && greske.push(p.text()));
  await strana.goto(adresa);
  if (!bezClaudea) await strana.waitForSelector('#veza', { state: 'hidden' });
  return { strana, greske, pitanja, opcije, kontekst };
}

// Claude za kartice iz skripte: za svako poslato pitanje n kartica („P<br>.<k>?“ → „O<br>.<k>“).
const karticeIz = (prompt, n) => ({ odgovor: { kartice: [...prompt.matchAll(/<pitanje br="(\d+)">/g)].flatMap(([, br]) =>
  Array.from({ length: n }, (_, k) => ({ br: Number(br), pitanje: `P${br}.${k + 1}?`, odgovor: `O${br}.${k + 1}`, van: false }))) } });
const uspeh = n => prompt => karticeIz(prompt, n);
// Claude koji čeka dok test ne kaže (za radnje dok traje pravljenje). Prvih „odmah“ poziva odgovara odmah.
function zadrzan(n, odmah = 0) {
  let pusti;
  const cekaj = new Promise(r => { pusti = r; });
  return { claude: async (prompt, i) => { if (i > odmah) await cekaj; return karticeIz(prompt, n); }, pusti: () => pusti() };
}
const spremiPdf = async (strana, pdf = 'skripta.pdf') => {
  await strana.evaluate(() => { document.querySelector('#pdfPoruka').className = 'msg'; });
  await strana.setInputFiles('#pdf', join(KOREN, 'test/primeri', pdf));
  await strana.waitForSelector('#pdfPoruka.ok, #pdfPoruka.warn, #pdfPoruka.err');
};
const baza = strana => strana.evaluate(() => JSON.parse(localStorage.getItem('__baza')) || {});
// Dokumenti špilova u bazi (samo oni imaju polje „izvor“).
const spiloviUBazi = async strana => Object.entries(await baza(strana)).filter(([, d]) => 'izvor' in d).map(([p]) => p);
const STARI_CSV = { name: 'stari.csv', mimeType: 'text/csv', buffer: Buffer.from('P?;O\n') };
const spilovi = strana => strana.locator('.spil .ime').evaluateAll(l => l.map(x => x.firstChild.textContent + ': ' + x.querySelector('small').textContent));

// Gotova skripta vlasnika (korisnik1), upisana u bazu pre otvaranja strane: pitanje 1 ima dopunu iz Claude-ovog znanja i
// dopunu sa interneta, a poslednje pitanje je ceo odgovor van gradiva.
const PITANJA = ['Šta je ćelija?', 'Koji su delovi ćelije?', 'Šta je fotosinteza?'];
function bazaSaSkriptom({ pitanja = PITANJA, naziv = 'Skripta - Biologija', predmet = 'Biologija', id = 'sk1' } = {}) {
  const put = `deljeno/skripte/spisak/${id}`;
  const n = pitanja.length;
  const b = { [put]: { naziv, predmet, skup: 'Jun', pitanja, gradivo: [{ id: 'k1', ime: 'Udžbenik' }], otisak: 'x', delova: 1, napravljena: 1,
    gotovo: 1, odgovoreno: pitanja.map((_, i) => i + 1), van: [n], dopunjeno: [1], predlozi: [], slike: [], internet: [1] } };
  pitanja.forEach((_, i) => {
    b[`${put}/odgovori/${i + 1}`] = { ukratko: [], odgovor: `Odgovor ${i + 1}.`, dopuna: i ? '' : 'Dopuna 1.', slika: null, van: i === n - 1,
      ...(i ? {} : { internet: { tekst: 'Sa interneta 1.', izvori: [] } }) };
  });
  return b;
}
// Učenje (preko celog ekrana, kao Reels): kartica koja je sada na ekranu.
const TRENUTNA = '#ucenjeNiz .slajd.trenutni';
// Čeka da na ekranu bude kartica sa tim pitanjem (prelazak na sledeću je pomeranje niza, završava se posle trenutka).
const naKartici = (strana, pitanje) => strana.waitForFunction(p => document.querySelector('#ucenjeNiz .slajd.trenutni .pitanje')?.textContent === p, pitanje);
const napraviKartice = async (strana, dugme = 'Napravi kartice') => {
  await strana.evaluate(() => { document.querySelector('#skriptaPoruka').className = 'msg'; });
  await strana.click(`#skripteLista button:has-text("${dugme}")`);
};
const gotovo = strana => strana.waitForSelector('#skriptaPoruka.ok, #skriptaPoruka.warn, #skriptaPoruka.err');
const porukaSkripte = strana => strana.textContent('#skriptaPoruka');

// ---------- Ispitna pitanja ----------

const IZVUCENA = ['Šta je ćelija?', 'Koji su delovi ćelije i koja je uloga svakog?', 'Šta je fotosinteza?'];
// Claude: izvlačenje pitanja vraća IZVUCENA; pravljenje kartica vraća kartice za pitanja 1 i 2 (3 nema odgovor).
// Pravljenje: kartice i celi odgovori za pitanja 1 i 2; dopuna (pitanje 3, nema ga u gradivu) iz „opšteg znanja“.
const claudeZaPitanja = prompt => /<ispitna_pitanja_bez_odgovora>/.test(prompt)
  ? { odgovor: {
      odgovori: [{ br: 3, odgovor: 'Fotosinteza je proces u kom biljke prave glukozu.\n\nOdvija se u hloroplastima.' }],
      kartice: [{ br: 3, pitanje: 'Šta je fotosinteza?', odgovor: 'Proces pravljenja glukoze pomoću svetlosti.' }, { br: 1, pitanje: 'Nije traženo?', odgovor: 'Odbacuje se.' }],
    } }
  : /<ispitna_pitanja>/.test(prompt)
  ? { odgovor: {
    odgovori: [{ br: 1, odgovor: 'Ćelija je osnovna jedinica građe i funkcije svih živih bića.' }, { br: 2, odgovor: 'Jedro sadrži DNK.\nMitohondrije su mesto ćelijskog disanja.' }],
    kartice: [
      { br: 2, pitanje: 'Šta sadrži jedro?', odgovor: 'DNK' },
      { br: 1, pitanje: 'Šta je ćelija?', odgovor: 'Osnovna jedinica građe i funkcije živih bića.' },
      { br: 2, pitanje: 'Šta rade mitohondrije?', odgovor: 'Ćelijsko disanje.' },
      { br: 9, pitanje: 'Van spiska?', odgovor: 'Odbacuje se.' },
    ] } }
  : /<tekst_iz_fajla>|Priloženo slika/.test(prompt) ? { odgovor: { pitanja: IZVUCENA } } : karticeIz(prompt, 1);

test('ispitna pitanja iz .txt: Claude izdvaja, korisnik proverava i čuva; ostaju posle ponovnog otvaranja', async () => {
  const { strana, greske, pitanja, kontekst } = await novaStrana(claudeZaPitanja);
  await strana.setInputFiles('#pitanjaFajl', { name: 'Ispit jun.txt', mimeType: 'text/plain', buffer: Buffer.from('ISPITNA PITANJA\n1. Šta je ćelija?\n2. Koji su delovi ćelije\ni koja je uloga svakog?\n3. Šta je fotosinteza?\n') });
  await strana.waitForSelector('#skupIzmena:not([hidden])');
  assert.match(pitanja[0], /<tekst_iz_fajla>\nISPITNA PITANJA\n1\. Šta je ćelija\?/);
  assert.equal(await strana.textContent('#pitanjaPoruka'), 'Pronađeno: 3 pitanja. Proveri ih, ispravi ako treba i sačuvaj.');
  assert.equal(await strana.inputValue('#skupPitanja'), IZVUCENA.join('\n'));
  assert.equal(await strana.inputValue('#skupNaziv'), 'Ispit jun');
  await strana.fill('#skupPitanja', IZVUCENA.join('\n') + '\n4) Šta je hlorofil?');
  assert.equal(await strana.textContent('#skupBroj'), '4 pitanja');
  await strana.fill('#skupPredmet', 'Biologija');
  await strana.click('#skupSacuvaj');
  await strana.waitForSelector('#skupIzmena', { state: 'hidden' });   // poruka je već bila „ok“ (pronađena pitanja)
  assert.match(await strana.textContent('#pitanjaPoruka'), /^Sačuvano: „Ispit jun“/);
  await strana.waitForTimeout(100);
  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  assert.match(await strana.textContent('#skupoviLista'), /Ispit jun\s*Biologija, 4 pitanja/);
  await strana.click('#skupoviLista button:has-text("Pitanja")');
  assert.equal(await strana.inputValue('#skupPitanja'), [...IZVUCENA, 'Šta je hlorofil?'].join('\n'));   // bez „4)“
  await strana.click('#skupOdustani');
  await strana.click('#skupoviLista button:has-text("Obriši")');
  await strana.click('#skupoviLista button:has-text("Potvrdi brisanje")');
  assert.equal(await strana.locator('#skupoviLista > li').count(), 0);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('ispitna pitanja iz .docx, sa slika (po dve odjednom) i iz skeniranog PDF-a; neispravan .doc se odbija sa porukom', async () => {
  const { strana, greske, pitanja, opcije, kontekst } = await novaStrana(claudeZaPitanja);
  await strana.setInputFiles('#pitanjaFajl', join(KOREN, 'test/primeri/pitanja.docx'));
  await strana.waitForSelector('#skupIzmena:not([hidden])');
  assert.match(pitanja[0], /<tekst_iz_fajla>\nIspitna pitanja iz biologije\n1\. Šta je ćelija\?\n2\. Koji su delovi ćelije i koja je uloga svakog\?/);
  assert.equal(opcije[0].slika, undefined);

  const png = join(KOREN, 'test/primeri/pitanja.png');
  await strana.setInputFiles('#pitanjaFajl', [png, png, png]);
  await strana.waitForFunction(() => document.querySelector('#pitanjaPoruka').textContent.startsWith('Pronađeno'));
  assert.deepEqual(opcije.slice(1).map(o => o.slika), [2, 1]);
  assert.equal(await strana.textContent('#pitanjaPoruka'), 'Pronađeno: 6 pitanja. Proveri ih, ispravi ako treba i sačuvaj.');

  await strana.evaluate(() => { document.querySelector('#pitanjaPoruka').textContent = ''; });
  await strana.setInputFiles('#pitanjaFajl', join(KOREN, 'test/primeri/sken.pdf'));
  await strana.waitForFunction(() => document.querySelector('#pitanjaPoruka').textContent.startsWith('Pronađeno'));
  assert.ok(opcije.length >= 4 && opcije.slice(3).every(o => o.slika >= 1), JSON.stringify(opcije));
  assert.doesNotMatch(pitanja[3], /<tekst_iz_fajla>/);

  await strana.setInputFiles('#pitanjaFajl', { name: 'stari.doc', mimeType: 'application/msword', buffer: Buffer.from('x') });
  await strana.waitForSelector('#pitanjaPoruka.err');
  assert.match(await strana.textContent('#pitanjaPoruka'), /„stari\.doc“: fajl nije ispravan \.doc\./);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

// ---------- Skripta za ispit ----------

// Claude za skriptu: beleške iz gradiva za pitanja 1 i 2 (3 nema u gradivu); odgovori; slika samo uz pitanje 1.
// stani(): odgovor tada vraća ograničenje korišćenja.
const claudeZaSkriptu = (stani = () => false) => prompt => {
  if (/Pripremaš skriptu za ispit/.test(prompt)) return { odgovor: { beleske: [
    { br: 1, beleska: 'Ćelija je osnovna jedinica građe živih bića.' }, { br: 2, beleska: 'Jedro sadrži DNK. Mitohondrije: disanje.' }, { br: 9, beleska: 'Van spiska.' }] } };
  if (/Pišeš skriptu za ispit/.test(prompt)) {
    if (stani()) return { greska: 'rate_limited', reason: 'usage_limit' };
    const pitanje = prompt.split('<pitanje>')[1];
    const prvo = /Šta je ćelija\?/.test(pitanje);
    return { odgovor: /<beleske_iz_gradiva>/.test(prompt)
      ? { ukratko: ['Ćelija je osnova života.'], odgovor: `Iz gradiva: **ćelija** je osnovna jedinica.\n\n### Delovi\n- **Jedro**: sadrži DNK.\n- **Mitohondrije**: disanje.`,
        dopuna: prvo ? 'Ćeliju je prvi opisao **Robert Huk**.' : '', slika: prvo ? { opis: 'Robert Huk (1635–1703)', pretraga: 'Robert Hooke' } : null }
      : { ukratko: ['Biljke prave glukozu.'], odgovor: 'Fotosinteza je proces u kom biljke prave **glukozu**.', dopuna: 'ne sme', slika: null } };
  }
  return karticeIz(prompt, 1);
};
const tekstPdf = (strana, ime) => strana.evaluate(async ime => {
  const f = window.__preuzeto.find(x => x.filename === ime);
  const dok = await pdfjsLib.getDocument({ data: new Uint8Array(await f.blob.arrayBuffer()) }).promise;
  let tekst = '';
  for (let i = 1; i <= dok.numPages; i++) tekst += (await (await dok.getPage(i)).getTextContent()).items.map(x => x.str).join(' ') + '\n';
  return { tekst: tekst.replace(/\s+/g, ' '), strana: dok.numPages, slika: /\/Subtype\s*\/Image/.test(await f.blob.text()) };
}, ime);

test('skripta za ispit: beleške iz gradiva, celi odgovori, nastavak posle prekida, slike, PDF, kopija i deljenje', async () => {
  let poziv = 0;   // drugi odgovor naleti na ograničenje
  const { strana, greske, pitanja, kontekst } = await novaStrana(claudeZaSkriptu(() => ++poziv === 2));
  assert.equal(await strana.isDisabled('#napraviSkriptu'), true);   // nema pitanja
  assert.equal(await strana.$eval('#skriptaBezPitanja', el => el.hidden), false);
  await spremiPdf(strana);
  await strana.click('#pitanjaRucno');
  await strana.fill('#skupNaziv', 'Jun');
  await strana.fill('#skupPredmet', 'Biologija');
  await strana.fill('#skupPitanja', 'Šta je ćelija?\nKoji su delovi ćelije?\nŠta je fotosinteza?');
  await strana.click('#skupSacuvaj');
  await strana.waitForSelector('#pitanjaPoruka.ok');
  assert.equal(await strana.inputValue('#skriptaNaziv'), 'Skripta - Biologija');
  assert.equal(await strana.isChecked('#skriptaGradivo input'), true);   // jedino gradivo je izabrano

  // Prvi odgovor prolazi, drugi naleti na ograničenje: urađeno ostaje, „Nastavi“ ne šalje gradivo ponovo.
  const pre = pitanja.length;
  await strana.click('#napraviSkriptu');
  await strana.waitForSelector('#skriptaPoruka.err');
  assert.match(await strana.textContent('#skriptaPoruka'), /^Dostignuto je ograničenje korišćenja Claude-a na tvom nalogu\. Skripta „Skripta - Biologija“: odgovoreno 1 od 3\..*kasnije klikni „Nastavi“/);
  const beleskePitanja = pitanja.slice(pre).filter(p => /Pripremaš skriptu/.test(p));
  assert.equal(beleskePitanja.length, 1);
  assert.match(beleskePitanja[0], /<ispitna_pitanja>\n1\. Šta je ćelija\?\n2\. Koji su delovi ćelije\?\n3\. Šta je fotosinteza\?\n<\/ispitna_pitanja>/);
  assert.match(beleskePitanja[0], /<tekst>\n## /);
  await strana.click('#skripteLista button:has-text("Nastavi")');
  await strana.waitForSelector('#skriptaPoruka.warn');
  assert.equal(await strana.textContent('#skriptaPoruka'), 'Gotovo. Skripta „Skripta - Biologija“: odgovoreno 3 od 3. Za pitanje 3 gradivo nema odgovor, pa je ceo odgovor iz Claude-ovog znanja (označeno). Dopuna iz Claude-ovog znanja: pitanje 1 (označeno). Claude je predložio 1 sliku: dodaješ ih dugmetom „Slike“, nije obavezno. PDF se pravi dugmetom „PDF“, a kartice dugmetom „Napravi kartice“.');
  const posle = pitanja.slice(pre);
  assert.equal(posle.filter(p => /Pripremaš skriptu/.test(p)).length, 1);   // beleške samo jednom
  const odgovori = posle.filter(p => /Pišeš skriptu/.test(p));
  assert.equal(odgovori.length, 4);   // 1, 2 (ograničenje), 2, 3
  assert.match(odgovori[0], /<beleske_iz_gradiva>\nĆelija je osnovna jedinica građe živih bića\.\n<\/beleske_iz_gradiva>/);
  assert.doesNotMatch(odgovori[3], /<beleske_iz_gradiva>/);
  assert.match(odgovori[3], /gradivo \(udžbenik ili skripta\) ne govori o ovom pitanju/);
  assert.match(await strana.textContent('#skripteLista'), /Skripta - Biologija\s*Biologija, odgovoreno 3 od 3, slike 0 od 1/);

  // Slika: predlog sa vezom za pretragu, dodavanje, prikaz.
  await strana.click('#skripteLista button:has-text("Slike")');
  await strana.waitForSelector('#skriptaSlikeLista li');
  assert.match(await strana.textContent('#skriptaSlikeLista'), /1\. Robert Huk \(1635–1703\)\s*Šta je ćelija\?/);
  assert.match(await strana.getAttribute('#skriptaSlikeLista a', 'href'), /^https:\/\/commons\.wikimedia\.org\/w\/index\.php\?search=Robert%20Hooke&/);
  await strana.setInputFiles('#skriptaSlikeLista input[type=file]', join(KOREN, 'test/primeri/pitanja.png'));
  await strana.waitForSelector('#skriptaSlikeLista img');
  assert.equal(await strana.textContent('#skriptaPoruka'), 'Slika je dodata uz pitanje 1.');
  assert.match(await strana.textContent('#skripteLista'), /slike 1 od 1/);
  assert.match(await strana.getAttribute('#skriptaSlikeLista img', 'src'), /^data:image\/jpeg;base64,/);

  // Dopuna sa interneta preko Claude četa: poruka za čet, pa nalepljen odgovor (sa tekstom oko JSON-a).
  await strana.click('#skripteLista button:has-text("Dopuni sa interneta")');
  await strana.waitForFunction(() => document.querySelector('#mostPoruka').value);
  const zaCet = await strana.inputValue('#mostPoruka');
  assert.match(zaCet, /iz predmeta „Biologija“/);
  assert.match(zaCet, /<pitanje br="1">\nŠta je ćelija\?\n\nOdgovor iz gradiva:\nIz gradiva: \*\*ćelija\*\* je osnovna jedinica\./);
  assert.match(zaCet, /<pitanje br="3">\nŠta je fotosinteza\?\n\nU gradivu NEMA odgovora/);
  assert.match(zaCet, /za najviše 2 pitanja u celoj skripti/);
  const id = zaCet.match(/"skripta": "([^"]+)"/)[1];
  await strana.fill('#mostOdgovor', 'nešto bez JSON-a');
  await strana.click('#mostUbaci');
  await strana.waitForSelector('#skriptaPoruka.err');
  assert.match(await strana.textContent('#skriptaPoruka'), /^U nalepljenom tekstu nema dopune/);
  const izCeta = { oznaka: 'skripta-dopuna', skripta: id,
    dopune: [{ br: 1, tekst: 'Ćelijsku teoriju su postavili **Šlajden i Švan** 1839.', izvori: [{ naslov: 'Britannica: Cell theory', url: 'https://www.britannica.com/science/cell-theory' }, { naslov: 'loš', url: 'javascript:alert(1)' }] },
      { br: 3, tekst: 'Fotosinteza se odvija u **hloroplastima**.', izvori: [] }, { br: 7, tekst: 'van spiska' }],
    slike: [{ br: 3, url: 'https://commons.wikimedia.org/wiki/File:Leaf.jpg', opis: 'List biljke' }] };
  await strana.fill('#mostOdgovor', `Evo dopune:\n\n\`\`\`json\n${JSON.stringify(izCeta)}\n\`\`\`\nSrećno!`);
  await strana.click('#mostUbaci');
  await strana.waitForSelector('#skriptaPoruka.ok');
  assert.equal(await strana.textContent('#skriptaPoruka'), 'Sa interneta su dopunjena pitanja 1, 3; u PDF-u su u zelenom okviru, sa izvorima. Predloženo slika: 1; dodaješ ih dugmetom „Slike“.');
  assert.equal(await strana.isHidden('#skriptaMost'), true);
  assert.match(await strana.textContent('#skripteLista'), /odgovoreno 3 od 3, slike 1 od 2, sa interneta 2/);
  await strana.click('#skripteLista button:has-text("Slike")');
  await strana.waitForSelector('#skriptaSlikeLista li:nth-child(2)');
  assert.equal(await strana.getAttribute('#skriptaSlikeLista li:nth-child(2) a', 'href'), 'https://commons.wikimedia.org/wiki/File:Leaf.jpg');
  assert.equal(await strana.textContent('#skriptaSlikeLista li:nth-child(2) a'), 'Otvori sliku');
  await strana.click('#skriptaSlikeZatvori');

  // PDF: naslovna, sadržaj, okviri, slika.
  await strana.click('#skripteLista button:has-text("PDF")');
  await strana.waitForFunction(() => window.__preuzeto.some(f => f.filename.endsWith('.pdf')));
  const pdf = await tekstPdf(strana, 'Skripta - Biologija.pdf');
  assert.match(pdf.tekst, /SKRIPTA ZA ISPIT Skripta - Biologija Biologija/);
  assert.match(pdf.tekst, /ODGOVORENO 3 od 3/);
  assert.match(pdf.tekst, /Sadržaj 1\. Šta je ćelija\?[ .]*3 2\. Koji su delovi ćelije\?[ .]*\d 3\. Šta je fotosinteza\?/);
  assert.match(pdf.tekst, /1 Šta je ćelija\? UKRATKO Ćelija je osnova života\. Robert Huk \(1635–1703\) Iz gradiva: ćelija je osnovna jedinica\. Delovi Jedro ?: sadrži DNK\./);
  assert.match(pdf.tekst, /DOPUNA IZ CLAUDE-OVOG ZNANJA · NIJE IZ GRADIVA, PROVERI Ćeliju je prvi opisao Robert Huk ?\./);
  assert.match(pdf.tekst, /3 Šta je fotosinteza\? CEO ODGOVOR JE IZ CLAUDE-OVOG ZNANJA/);
  assert.match(pdf.tekst, /SA INTERNETA Ćelijsku teoriju su postavili Šlajden i Švan ?1839\. IZVORI 1\. Britannica: Cell theory: https:\/\/www\.britannica\.com\/science\/cell-theory DOPUNA IZ CLAUDE-OVOG ZNANJA/);
  assert.match(pdf.tekst, /SA INTERNETA Fotosinteza se odvija u hloroplastima ?\./);
  assert.doesNotMatch(pdf.tekst, /javascript:|van spiska/);
  assert.doesNotMatch(pdf.tekst, /ne sme/);   // „dopuna“ uz odgovor van gradiva se ne prikazuje
  assert.match(pdf.tekst, /3 \/ \d/);
  assert.equal(pdf.slika, true);

  // Rezervna kopija nosi skriptu sa odgovorima i slikom; vraća se na drugom uređaju.
  await strana.click('#kopijaIzvoz');
  await strana.waitForFunction(() => window.__preuzeto.some(f => f.filename.endsWith('.json')));
  const { filename, tekst } = await strana.evaluate(() => window.__preuzeto.find(f => f.filename.endsWith('.json')));
  const kopija = JSON.parse(tekst);
  assert.equal(kopija.skripte.length, 1);
  assert.equal(Object.keys(kopija.skripte[0].odgovori).length, 3);
  assert.match(kopija.skripte[0].podaciSlika[1].podaci, /^data:image\/jpeg/);
  const b = await baza(strana);
  assert.ok(Object.keys(b).some(p => p.startsWith('deljeno/skripte/spisak/')));   // vlasnikova skripta je deljena
  assert.deepEqual(greske, []);
  await kontekst.close();

  const drugi = await novaStrana(uspeh(1), { pre: 'window.__gost = true' });
  await drugi.strana.setInputFiles('#kopijaUvoz', { name: filename, mimeType: 'application/json', buffer: Buffer.from(tekst) });
  await drugi.strana.waitForSelector('#spiloviPoruka.ok');
  assert.match(await drugi.strana.textContent('#spiloviPoruka'), /skripti: 1\.$/);
  assert.match(await drugi.strana.textContent('#skripteLista'), /Skripta - Biologija\s*Biologija, odgovoreno 3 od 3, slike 1 od 2, sa interneta 2/);
  assert.deepEqual(drugi.greske, []);
  await drugi.kontekst.close();

  // Gost vlasnika: vidi vlasnikovu skriptu i pravi PDF, ali je ne menja.
  const g = await novaStrana(uspeh(1), { pre: 'window.__gost = true', baza: b });
  assert.match(await g.strana.textContent('#skripteLista'), /odgovoreno 3 od 3, slike 1 od 2, sa interneta 2, od vlasnika aplikacije/);
  assert.deepEqual(await g.strana.locator('#skripteLista button').allTextContents(), ['PDF', 'Napravi kartice']);
  await g.strana.click('#skripteLista button:has-text("PDF")');
  await g.strana.waitForFunction(() => window.__preuzeto.some(f => f.filename.endsWith('.pdf')));
  assert.equal((await tekstPdf(g.strana, 'Skripta - Biologija.pdf')).slika, true);
  assert.deepEqual(g.greske, []);
  await g.kontekst.close();
});

test('skripta → kartice → učenje → izvoz → ponovo otvoreno; brisanje špila vraća „Napravi kartice“', async () => {
  // Claude vraća i karticu za pitanje koje nije poslato: ona se odbacuje.
  const { strana, greske, pitanja, kontekst } = await novaStrana(prompt => {
    const r = karticeIz(prompt, 1);
    r.odgovor.kartice.push({ br: 9, pitanje: 'Van spiska?', odgovor: 'Odbacuje se.' });
    return r;
  }, { baza: bazaSaSkriptom() });
  assert.deepEqual(await strana.locator('#skripteLista button').allTextContents(), ['PDF', 'Napravi kartice', 'Dopuni sa interneta', 'Obriši']);
  await napraviKartice(strana);
  await gotovo(strana);
  assert.equal(await porukaSkripte(strana), 'Gotovo. U špilu „Kartice - Biologija“: 3 kartice. Kartica iz dela odgovora koji nije iz gradiva: 1; označene su, proveri ih. Kartice su u koraku 4, Špilovi.');
  assert.equal(pitanja.length, 1);
  assert.match(pitanja[0], /Praviš fleš kartice za učenje za ispit iz skripte/);
  assert.match(pitanja[0], /<pitanje br="1">\nŠta je ćelija\?\n<\/pitanje>\n<odgovor br="1">\nOdgovor 1\.\n\n<dopuna>\nDopuna 1\.\n<\/dopuna>\n\n<sa_interneta>\nSa interneta 1\.\n<\/sa_interneta>\n<\/odgovor>/);
  assert.match(pitanja[0], /<odgovor br="3">\n<dopuna>\nOdgovor 3\.\n<\/dopuna>\n<\/odgovor>/);   // ceo odgovor van gradiva
  assert.deepEqual(await spilovi(strana), ['Kartice - Biologija: 3 kartice, za ponavljanje sada: 3, iz skripte „Skripta - Biologija“']);
  assert.equal(await strana.textContent('#spilovi .grupa'), 'Biologija');
  assert.match(await strana.textContent('#skripteLista'), /kartice u špilu „Kartice - Biologija“/);
  assert.equal(await strana.locator('#skripteLista button:has-text("kartice")').count(), 0);

  await strana.click('.spil button:has-text("Uči")');
  for (const [pitanje, ocena, van] of [['P1.1?', '1', false], ['P2.1?', '3', false], ['P3.1?', '4', true], ['P1.1?', '3', false]]) {
    await naKartici(strana, pitanje);
    assert.equal(await strana.isVisible(TRENUTNA + ' .oznaka-van'), van);
    await strana.keyboard.press('Space');
    assert.equal(await strana.textContent(TRENUTNA + ' .odgovor'), pitanje.replace('P', 'O').replace('?', ''));
    await strana.keyboard.press(ocena);
    await strana.keyboard.press('ArrowDown');   // sledeća kartica dolazi tek pokretom nadole
  }
  await naKartici(strana, 'Gotovo za sada. Ponovljeno: 4.');
  await strana.click('#zavrsiUcenje');

  await strana.click('.spil button:has-text("Izvezi CSV")');
  await strana.waitForFunction(() => window.__preuzeto.length === 1);
  const csv = await strana.evaluate(() => window.__preuzeto[0]);
  assert.equal(csv.filename, 'Kartice - Biologija.csv');
  assert.match(csv.tekst, /P1\.1\?;O1\.1\r\n/);

  await strana.waitForTimeout(100);   // poslednji upis ocene
  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  assert.match(await strana.textContent('.spil small'), /^3 kartice, za ponavljanje sada: 0, iz skripte/);
  await strana.click('.spil button:has-text("Obriši")');
  await strana.click('.spil button:has-text("Potvrdi brisanje")');
  assert.match(await strana.textContent('#spilovi'), /Još nema špilova\. Napravi ih iz skripte/);
  assert.equal(await strana.locator('#skripteLista button:has-text("Napravi kartice")').count(), 1);   // skripta ostaje
  assert.deepEqual(greske, []);
  await kontekst.close();
});

// Učenje kao Instagram Reels: jedna kartica preko celog ekrana, bez dugmeta za odgovor. Pokret nadole (točkić, zamah
// po dodirnoj tabli, strelica) prvo prikazuje odgovor; posle ocene isti pokret vodi na sledeću, a bez ocene ne vodi; nagore su ocenjene.
test('učenje preko celog ekrana: skrol prikazuje odgovor, dalje tek posle ocene, nagore ocenjene', async () => {
  const { strana, greske, kontekst } = await novaStrana(uspeh(1), { baza: bazaSaSkriptom() });
  await napraviKartice(strana);
  await gotovo(strana);
  await strana.click('.spil button:has-text("Uči")');
  // Pokriva ceo ekran, strana ispod se ne pomera; u nizu je samo kartica koja se uči.
  const okvir = await strana.locator('#ucenje').boundingBox();
  const ekran = strana.viewportSize();
  assert.deepEqual([okvir.x, okvir.y, Math.round(okvir.width), Math.round(okvir.height)], [0, 0, ekran.width, ekran.height]);
  assert.equal(await strana.evaluate(() => getComputedStyle(document.documentElement).overflowY), 'hidden');
  const slajd = await strana.locator(TRENUTNA).boundingBox();
  assert.equal(Math.round(slajd.height), Math.round((await strana.locator('#ucenjeNiz').boundingBox()).height));
  assert.equal(await strana.locator('#ucenjeNiz .slajd').count(), 1);
  assert.equal(await strana.locator('#ucenje button:has-text("Prikaži odgovor")').count(), 0);
  assert.equal(await strana.textContent('#ucenjeStanje'), 'Preostalo: 3');
  assert.equal(await strana.innerText(TRENUTNA + ' .uputstvo'), 'Točkić, strelica ↓ ili razmak za odgovor');

  // Točkić nadole: odgovor, ne sledeća kartica.
  await strana.mouse.move(ekran.width / 2, ekran.height / 2);
  await strana.mouse.wheel(0, 120);
  await strana.waitForSelector(TRENUTNA + ' .odgovor');
  assert.equal(await strana.textContent(TRENUTNA + ' .odgovor'), 'O1.1');
  assert.equal(await strana.textContent(TRENUTNA + ' .pitanje'), 'P1.1?');
  // Dalje bez ocene ne ide (zamah po tabli, strelica): ocene se zatresu, kartica ostaje.
  await strana.waitForTimeout(200);
  for (let i = 0; i < 30; i++) { await strana.mouse.wheel(0, 25); await strana.waitForTimeout(10); }
  await strana.keyboard.press('ArrowDown');
  await strana.waitForTimeout(300);
  assert.equal(await strana.textContent(TRENUTNA + ' .pitanje'), 'P1.1?');
  assert.equal(await strana.locator(TRENUTNA + ' .ocene.podseti').count(), 1);
  assert.equal(await strana.locator('#ucenjeNiz .slajd').count(), 1);
  assert.equal(await strana.innerText(TRENUTNA + ' .uputstvo'), 'Oceni karticu da pređeš na sledeću');
  // Ocena dugmetom: kartica ostaje na ekranu sa ocenom, a sledeća dolazi tek točkićem nadole.
  await strana.click(TRENUTNA + ' .ocene button:has-text("Dobro")');
  await strana.waitForSelector(TRENUTNA + ' .ocenjeno');
  await strana.waitForTimeout(300);
  assert.equal(await strana.textContent(TRENUTNA + ' .pitanje'), 'P1.1?');
  assert.equal(await strana.innerText(TRENUTNA + ' .uputstvo'), 'Točkić, strelica ↓ ili razmak za sledeću');
  assert.equal(await strana.locator('#ucenjeNiz .slajd').count(), 2);
  await strana.mouse.wheel(0, 120);
  await naKartici(strana, 'P2.1?');
  assert.equal(await strana.textContent('#ucenjeStanje'), 'Preostalo: 2, ponovljeno: 1');
  await strana.keyboard.press('Space');
  await strana.keyboard.press('1');   // Opet: vraća se za 10 minuta, pa dolazi kad drugih nema
  await strana.keyboard.press('ArrowDown');
  await naKartici(strana, 'P3.1?');

  // Točkić nagore: ocenjena kartica sa ocenom, ne ocenjuje se ponovo; nadole se vraća na karticu koja se uči.
  await strana.waitForTimeout(200);
  await strana.mouse.wheel(0, -300);
  await naKartici(strana, 'P2.1?');
  assert.equal(await strana.textContent(TRENUTNA + ' .ocenjeno'), 'Ocena: Opet. Ponovo za 10 min.');
  await strana.keyboard.press('3');
  assert.equal(await strana.textContent(TRENUTNA + ' .ocenjeno'), 'Ocena: Opet. Ponovo za 10 min.');
  await strana.keyboard.press('ArrowUp');
  await naKartici(strana, 'P1.1?');
  await strana.keyboard.press('ArrowDown');
  await naKartici(strana, 'P2.1?');
  await strana.keyboard.press('ArrowDown');
  await naKartici(strana, 'P3.1?');
  assert.equal(await strana.locator(TRENUTNA + ' .odgovor').count(), 0);   // dolazak skrolom ne otkriva odgovor
  await strana.keyboard.press('Enter');
  await strana.keyboard.press('4');
  await strana.keyboard.press('Space');
  await naKartici(strana, 'P2.1?');   // kartica sa „Opet“, jer drugih nema
  await strana.keyboard.press('Space');
  await strana.keyboard.press('3');
  await strana.keyboard.press('PageDown');
  await naKartici(strana, 'Gotovo za sada. Ponovljeno: 4.');
  assert.equal(await strana.locator('#ucenjeNiz .slajd').count(), 5);
  await strana.keyboard.press('Escape');
  assert.equal(await strana.isVisible('#ucenje'), false);
  assert.equal(await strana.evaluate(() => getComputedStyle(document.documentElement).overflowY), 'visible');
  await strana.waitForTimeout(100);   // poslednji upis ocene
  const ponavljanja = Object.entries(await baza(strana)).filter(([p, d]) => p.startsWith('data/users/') && d.kartice)
    .flatMap(([, d]) => Object.values(d.kartice)).map(k => k.ponavljanja).sort();
  assert.deepEqual(ponavljanja, [1, 1, 1]);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

// Telefon: prevlačenje prstom nagore prikazuje odgovor, ponovo ne vodi dalje dok se ne oceni; posle ocene sledeća tek prevlačenjem,
// a prevlačenje nadole vraća na ocenjenu (pravi dodir kroz Chromium).
test('učenje na telefonu: prevlačenje prikazuje odgovor, dalje tek posle ocene', async () => {
  const { strana, greske, kontekst } = await novaStrana(uspeh(1), { baza: bazaSaSkriptom(), telefon: true });
  await napraviKartice(strana);
  await gotovo(strana);
  await strana.click('.spil button:has-text("Uči")');
  assert.equal(await strana.innerText(TRENUTNA + ' .uputstvo'), 'Prevuci nagore za odgovor');
  const cdp = await kontekst.newCDPSession(strana);
  // Prst od sredine ekrana pomera se za razliku (negativna: nagore) u koracima od 20 px, pa se diže.
  const prevuci = async razlika => {
    const tacka = y => ({ touchPoints: [{ x: 195, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', ...tacka(420) });
    for (let d = 20; d <= Math.abs(razlika); d += 20) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', ...tacka(420 + Math.sign(razlika) * d) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await prevuci(-300);
  await strana.waitForSelector(TRENUTNA + ' .odgovor');
  assert.equal(await strana.textContent(TRENUTNA + ' .odgovor'), 'O1.1');
  await prevuci(-500);
  await strana.waitForSelector(TRENUTNA + ' .ocene.podseti');
  assert.equal(await strana.textContent(TRENUTNA + ' .pitanje'), 'P1.1?');
  await strana.tap(TRENUTNA + ' .ocene button:has-text("Lako")');
  await strana.waitForSelector(TRENUTNA + ' .ocenjeno');
  await strana.waitForTimeout(300);
  assert.equal(await strana.textContent(TRENUTNA + ' .pitanje'), 'P1.1?');   // posle ocene ostaje, sledeća tek prevlačenjem
  assert.equal(await strana.innerText(TRENUTNA + ' .uputstvo'), 'Prevuci nagore za sledeću');
  await prevuci(-300);
  await naKartici(strana, 'P2.1?');
  await strana.waitForFunction(() => { const n = document.querySelector('#ucenjeNiz'); return n.scrollTop === n.clientHeight; });   // stala tačno na kartici
  await strana.tap(TRENUTNA + ' .kartica');   // i dodir prikazuje odgovor
  assert.equal(await strana.textContent(TRENUTNA + ' .odgovor'), 'O2.1');
  await prevuci(400);   // nazad na ocenjenu
  await naKartici(strana, 'P1.1?');
  assert.match(await strana.textContent(TRENUTNA + ' .ocenjeno'), /^Ocena: Lako\./);
  await prevuci(-400);
  await naKartici(strana, 'P2.1?');
  assert.equal(await strana.locator('#ucenjeNiz .slajd').count(), 2);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('van Claude-a: uputstvo da se otvori u Claude-u, ništa drugo', async () => {
  const { strana, greske, kontekst } = await novaStrana(uspeh(1), { bezClaudea: true });
  await strana.waitForSelector('#vanClaudea:not([hidden])');
  assert.equal(await strana.isHidden('#pdf'), true);
  assert.equal(await strana.isHidden('#spilovi'), true);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('gradivo: PDF se sređuje i čuva (bez Claude-a), tekst se preuzima, brisanje drugim klikom; sken bez OCR-a se odbija', async () => {
  const { strana, greske, pitanja, kontekst } = await novaStrana(uspeh(1), { znakovaPoDokumentu: 100 });
  await spremiPdf(strana, 'sken.pdf');
  assert.match(await strana.textContent('#pdfPoruka'), /nema tekstualni sloj/);
  assert.equal(await strana.locator('#gradivoLista li.stavka').count(), 0);
  await spremiPdf(strana);
  assert.equal(await strana.textContent('#pdfPoruka'), 'Sačuvano u gradivu: „skripta“ (7 str.). Iz „skripta“ izbačeno kao deo bez gradiva: „Literatura“.');
  await spremiPdf(strana);   // isti PDF drugi put: i dalje jedna stavka
  assert.equal(await strana.locator('#gradivoLista li.stavka').count(), 1);
  assert.ok(Object.keys(await baza(strana)).filter(p => /\/gradivo\/knjige\/[^/]+\/tekst\//.test(p)).length > 3);   // tekst u više dokumenata
  assert.equal(pitanja.length, 0);

  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  assert.match(await strana.textContent('#gradivoLista'), /skripta.*7 str\., sačuvano/);
  await strana.click('#gradivoLista button:has-text("Tekst")');
  await strana.waitForFunction(() => window.__preuzeto.length === 1);
  const txt = await strana.evaluate(() => window.__preuzeto[0]);
  assert.equal(txt.filename, 'skripta.txt');
  assert.match(txt.tekst, /## Fotosinteza/);
  assert.doesNotMatch(txt.tekst, /Literatura/);

  await strana.click('#gradivoLista button:has-text("Obriši")');
  assert.equal(await strana.locator('#gradivoLista li.stavka').count(), 1);   // prvi klik samo pita
  await strana.click('#gradivoLista button:has-text("Potvrdi brisanje")');
  assert.equal(await strana.locator('#gradivoLista li.stavka').count(), 0);
  await strana.waitForTimeout(100);
  assert.deepEqual(Object.keys(await baza(strana)).filter(p => p.includes('/gradivo/')), []);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('skripta iz više knjiga: obe se čitaju redom, predmet prelazi na obe, kartice iz te skripte', async () => {
  const druga = {
    'deljeno/gradivo/knjige/k2': { ime: 'Praktikum', brojStrana: 2, usteda: 0, upozorenje: '', izbaceno: [], sacuvano: 2, delova: 1 },
    'deljeno/gradivo/knjige/k2/tekst/0': { tekst: '## Mitohondrije\nMitohondrije su mesto ćelijskog disanja.' },
  };
  const { strana, greske, pitanja, kontekst } = await novaStrana(claudeZaSkriptu(), { baza: druga });
  await spremiPdf(strana);
  await strana.click('#pitanjaRucno');
  await strana.fill('#skupNaziv', 'Jun');
  await strana.fill('#skupPredmet', 'Biologija');
  await strana.fill('#skupPitanja', PITANJA.join('\n'));
  await strana.click('#skupSacuvaj');
  await strana.waitForSelector('#pitanjaPoruka.ok');
  assert.equal(await strana.locator('#skriptaGradivo input:checked').count(), 0);   // dve knjige bez predmeta: bira korisnik
  await strana.check('#skriptaGradivo li:nth-child(1) input');
  await strana.check('#skriptaGradivo li:nth-child(2) input');
  assert.equal(await strana.textContent('#skriptaGradivoNapomena'), 'Izabrano knjiga: 2. Claude čita sve, redom.');
  await strana.click('#napraviSkriptu');
  await strana.waitForSelector('#skriptaPoruka.warn');
  const beleske = pitanja.filter(p => /Pripremaš skriptu/.test(p));
  assert.equal(beleske.length, 1);   // mala gradiva staju u jedan deo
  assert.match(beleske[0], /Izvor: (skripta, Praktikum|Praktikum, skripta)/);
  assert.match(beleske[0], /## Fotosinteza[\s\S]*Mitohondrije su mesto ćelijskog disanja|Mitohondrije su mesto ćelijskog disanja[\s\S]*## Fotosinteza/);
  assert.match(await strana.textContent('#skripteLista'), /Skripta - Biologija\s*Biologija, odgovoreno 3 od 3, iz 2 knjige/);
  assert.deepEqual(await strana.locator('#gradivoLista summary').allTextContents(), ['Biologija(2)']);   // predmet skripte prelazi na obe

  await napraviKartice(strana);
  await gotovo(strana);
  assert.match(await porukaSkripte(strana), /^Gotovo\. U špilu „Kartice - Biologija“: 3 kartice\./);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('kartice: ograničenje korišćenja – napravljeno ostaje, „Nastavi kartice“ nastavlja od sledećeg dela', async () => {
  let ograniceno = true;
  const { strana, greske, pitanja, kontekst } = await novaStrana((p, i) => i === 2 && ograniceno ? { greska: 'rate_limited', reason: 'usage_limit' } : karticeIz(p, 1),
    { baza: bazaSaSkriptom(), poGrupi: 1 });
  await napraviKartice(strana);
  await gotovo(strana);
  assert.equal(await porukaSkripte(strana), 'Dostignuto je ograničenje korišćenja Claude-a na tvom nalogu. U špilu „Kartice - Biologija“: 1 kartica. Urađeno je sačuvano; kasnije klikni „Nastavi kartice“ kod ove skripte.');
  assert.match(await strana.textContent('.spil small'), /napravljeno iz 1 od 3 dela skripte/);

  ograniceno = false;
  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  await napraviKartice(strana, 'Nastavi kartice');
  await gotovo(strana);
  assert.match(await porukaSkripte(strana), /^Gotovo\. U špilu „Kartice - Biologija“: 3 kartice\./);
  assert.equal(pitanja.length, 4);   // drugi deo dvaput (jednom odbijen), ostali jednom
  assert.match(pitanja[3], /<pitanje br="3">/);
  assert.doesNotMatch(pitanja[3], /<pitanje br="2">/);
  assert.equal(await strana.locator('#skripteLista button:has-text("kartice")').count(), 0);
  assert.equal(await strana.locator('.spil').count(), 1);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('kartice: odbijen ili neispravan deo se preskače, ostali se prave; „Dopuni kartice“ ga ponovo pokušava', async () => {
  let odbij = true;
  const { strana, greske, pitanja, kontekst } = await novaStrana((p, i) => odbij && i === 2 ? { greska: 'refused' } : odbij && i === 3 ? { tekst: 'nije JSON' } : karticeIz(p, 2),
    { baza: bazaSaSkriptom(), poGrupi: 1 });
  await napraviKartice(strana);
  await gotovo(strana);
  assert.match(await porukaSkripte(strana), /^Gotovo\. U špilu „Kartice - Biologija“: 2 kartice\. Bez kartica: pitanja 2, 3; ponovo ih pokušava „Dopuni kartice“\./);
  odbij = false;
  await napraviKartice(strana, 'Dopuni kartice (2)');
  await gotovo(strana);
  assert.match(await porukaSkripte(strana), /^Gotovo\. U špilu „Kartice - Biologija“: 6 kartica\./);
  assert.doesNotMatch(await porukaSkripte(strana), /Bez kartica/);
  assert.equal(pitanja.length, 5);
  assert.match(pitanja[3], /<pitanje br="2">/);
  assert.equal(await strana.locator('#skripteLista button:has-text("kartice")').count(), 0);
  await strana.click('.spil button:has-text("Kartice")');
  assert.deepEqual((await strana.locator('#izmenaLista textarea').evaluateAll(t => t.map(x => x.value))).filter((_, i) => i % 2 === 0),
    ['P1.1?', 'P1.2?', 'P2.1?', 'P2.2?', 'P3.1?', 'P3.2?']);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('kartice: Claude nije dozvoljen ili odbije sve – poruka, bez praznog špila', async () => {
  let greska = 'not_granted';
  const { strana, greske, kontekst } = await novaStrana(() => ({ greska }), { baza: bazaSaSkriptom() });
  await napraviKartice(strana);
  await gotovo(strana);
  assert.match(await porukaSkripte(strana), /nije dozvoljeno da koristi Claude-a/);
  assert.match(await porukaSkripte(strana), /Nije napravljena nijedna kartica\.$/);
  greska = 'refused';
  await napraviKartice(strana);
  await gotovo(strana);
  assert.equal(await porukaSkripte(strana), 'Gotovo. Nije napravljena nijedna kartica. Bez kartica: pitanja 1, 2, 3; ponovo ih pokušava „Dopuni kartice“. Kartice su u koraku 4, Špilovi.');
  assert.match(await strana.textContent('#spilovi'), /Još nema špilova/);
  assert.equal(await strana.locator('#skripteLista button:has-text("Napravi kartice")').count(), 1);
  await strana.waitForTimeout(100);
  assert.deepEqual(await spiloviUBazi(strana), []);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('kartice: otkazivanje čuva napravljeno; obrisan špil zaustavlja pravljenje i ne vraća se', async () => {
  let z = zadrzan(2, 1);
  const { strana, greske, pitanja, kontekst } = await novaStrana((p, i) => z.claude(p, i), { baza: bazaSaSkriptom(), poGrupi: 1 });
  await napraviKartice(strana);
  await strana.waitForFunction(() => document.querySelector('#skriptaPoruka').textContent.includes('deo 2'));
  assert.equal(await strana.isDisabled('#skripteLista button:has-text("Nastavi kartice"), #skripteLista button:has-text("Napravi kartice")'), true);
  await strana.click('#skriptaOtkazi');
  await gotovo(strana);
  assert.match(await porukaSkripte(strana), /^Otkazano\. U špilu „Kartice - Biologija“: 2 kartice\..*kasnije klikni „Nastavi kartice“/);
  z.pusti();

  z = zadrzan(2, 3);
  await napraviKartice(strana, 'Nastavi kartice');
  await strana.waitForFunction(() => document.querySelector('#skriptaPoruka').textContent.includes('deo 3'));
  await strana.click('.spil button:has-text("Obriši")');
  await strana.click('.spil button:has-text("Potvrdi brisanje")');
  z.pusti();
  await gotovo(strana);
  assert.match(await porukaSkripte(strana), /je obrisan, pa je pravljenje kartica prekinuto/);
  assert.equal(pitanja.length, 4);
  await strana.waitForTimeout(100);
  assert.deepEqual(await spiloviUBazi(strana), []);
  assert.equal(await strana.locator('#skripteLista button:has-text("Napravi kartice")').count(), 1);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('radnje dok Claude pravi kartice ostaju: uvoz, učenje, novo gradivo; izmena ne briše kartice koje stignu posle', async () => {
  const z = zadrzan(1, 1);
  const { strana, greske, kontekst } = await novaStrana(z.claude, { baza: bazaSaSkriptom(), poGrupi: 1 });
  await strana.setInputFiles('#uvozCsv', STARI_CSV);
  await strana.waitForSelector('#spiloviPoruka.ok');
  await napraviKartice(strana);
  await strana.waitForFunction(() => document.querySelector('#skriptaPoruka').textContent.includes('deo 2'));
  await strana.setInputFiles('#uvozCsv', { name: 'reci.csv', mimeType: 'text/csv', buffer: Buffer.from('pas;dog\n') });
  await strana.waitForFunction(() => document.querySelector('#spiloviPoruka').textContent.includes('Uvezeno: 1 kartica'));
  await strana.click('.spil:has-text("stari") button:has-text("Uči")');
  await strana.keyboard.press('Space');
  await strana.keyboard.press('4');
  await strana.click('#zavrsiUcenje');
  await spremiPdf(strana);   // novo gradivo dok traje
  await strana.click('.spil:has-text("Kartice - Biologija") button:has-text("Kartice")');
  z.pusti();
  await gotovo(strana);
  assert.match(await porukaSkripte(strana), /^Gotovo\. U špilu „Kartice - Biologija“: 3 kartice\./);
  await strana.locator('#izmenaLista textarea').nth(1).fill('Izmenjeno');
  await strana.click('#izmenaSacuvaj');
  await strana.waitForTimeout(100);
  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  assert.deepEqual(await spilovi(strana), [
    'Kartice - Biologija: 3 kartice, za ponavljanje sada: 3, iz skripte „Skripta - Biologija“',
    'reci: 1 kartica, za ponavljanje sada: 1',   // „Bez predmeta“ je poslednja grupa; u grupi najnoviji prvi
    'stari: 1 kartica, za ponavljanje sada: 0',
  ]);
  await strana.click('.spil:has-text("Kartice - Biologija") button:has-text("Kartice")');
  const vrednosti = await strana.locator('#izmenaLista textarea').evaluateAll(t => t.map(x => x.value));
  assert.deepEqual(vrednosti, ['P1.1?', 'Izmenjeno', 'P2.1?', 'O2.1', 'P3.1?', 'O3.1']);
  assert.match(await strana.textContent('#gradivoLista'), /skripta/);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('uvoz CSV-a, izmena kartice i brisanje drugim klikom', async () => {
  const { strana, greske, kontekst } = await novaStrana();
  await strana.setInputFiles('#uvozCsv', { name: 'reci.csv', mimeType: 'text/csv', buffer: Buffer.from('pas;dog\n"mačka; ženska";cat\n') });
  await strana.waitForSelector('#spiloviPoruka.ok');
  assert.equal(await strana.textContent('#spiloviPoruka'), 'Uvezeno: 2 kartice.');
  await strana.click('.spil button:has-text("Kartice")');
  await strana.locator('#izmenaLista textarea').nth(1).fill('pas (životinja)');
  await strana.click('#izmenaDodaj');
  await strana.locator('#izmenaLista textarea').nth(0).fill('Novo?');
  await strana.locator('#izmenaLista textarea').nth(1).fill('Da');
  await strana.click('#izmenaSacuvaj');
  await strana.waitForTimeout(100);
  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  await strana.click('.spil button:has-text("Kartice")');
  const vrednosti = await strana.locator('#izmenaLista textarea').evaluateAll(t => t.map(x => x.value));
  assert.deepEqual(vrednosti, ['Novo?', 'Da', 'pas', 'pas (životinja)', 'mačka; ženska', 'cat']);
  await strana.click('.spil button:has-text("Obriši")');
  assert.equal(await strana.locator('.spil').count(), 1);   // prvi klik samo pita
  await strana.click('.spil button:has-text("Potvrdi brisanje")');
  assert.match(await strana.textContent('#spilovi'), /Još nema špilova/);
  assert.equal(await strana.isHidden('#izmena'), true);
  await strana.waitForTimeout(100);
  assert.deepEqual(await spiloviUBazi(strana), []);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('više od 200 kartica: delovi u bazi, ocena menja samo svoj deo, redosled ostaje', async () => {
  const { strana, greske, kontekst } = await novaStrana(uspeh(84), { baza: bazaSaSkriptom() });
  await napraviKartice(strana);
  await gotovo(strana);
  let b = await baza(strana);
  const delovi = Object.keys(b).filter(p => /^data\/users\/[^/]+\/[^/]+\/kartice\//.test(p)).sort();
  assert.equal(delovi.length, 2);
  assert.equal(Object.keys(b[delovi[0]].kartice).length, 200);
  assert.equal(Object.keys(b[delovi[1]].kartice).length, 52);
  await strana.click('.spil button:has-text("Uči")');
  await strana.keyboard.press('Space');
  await strana.keyboard.press('4');
  await strana.waitForTimeout(100);
  b = await baza(strana);
  const ocenjene = Object.values(b[delovi[0]].kartice).filter(k => k.ponavljanja === 1);
  assert.equal(ocenjene.length, 1);
  assert.equal(ocenjene[0].pitanje, 'P1.1?');
  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  await strana.click('.spil button:has-text("Kartice")');
  const krajevi = await strana.locator('#izmenaLista textarea').evaluateAll(t => [t[0].value, t[t.length - 2].value]);
  assert.deepEqual(krajevi, ['P1.1?', 'P3.84?']);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('puna baza: jasna greška, a ne „Gotovo“', async () => {
  const { strana, greske, kontekst } = await novaStrana(uspeh(2), { baza: bazaSaSkriptom(), pre: 'window.__dbGreska = "quota_exceeded"' });
  await napraviKartice(strana);
  await gotovo(strana);
  assert.match(await porukaSkripte(strana), /Baza aplikacije je puna/);
  await strana.setInputFiles('#uvozCsv', STARI_CSV);
  await strana.waitForSelector('#spiloviPoruka.err');
  assert.match(await strana.textContent('#spiloviPoruka'), /Baza aplikacije je puna/);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('model: podrazumevano Haiku 5.5, izbor se pamti, a zamena drugim modelom se prijavljuje', async () => {
  const { strana, greske, opcije, kontekst } = await novaStrana((p, i) => i === 2 ? { ...karticeIz(p, 1), zamena: true } : karticeIz(p, 1), { baza: bazaSaSkriptom() });
  assert.equal(await strana.inputValue('#model'), 'claude-haiku-5-5');
  assert.equal(await strana.isVisible('#model'), true);   // i bez ispitnih pitanja: model je i za kartice
  await napraviKartice(strana);
  await gotovo(strana);
  assert.deepEqual(opcije[0], { model: 'claude-haiku-5-5', modelTier: 'quick' });
  assert.doesNotMatch(await porukaSkripte(strana), /nije bio dostupan/);

  await strana.selectOption('#model', 'claude-opus-5-5');
  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  assert.equal(await strana.inputValue('#model'), 'claude-opus-5-5');
  await strana.click('.spil button:has-text("Obriši")');
  await strana.click('.spil button:has-text("Potvrdi brisanje")');
  await napraviKartice(strana);
  await gotovo(strana);
  assert.deepEqual(opcije[1], { model: 'claude-opus-5-5', modelTier: 'complex' });
  assert.match(await porukaSkripte(strana), /Claude Opus 5\.5 nije bio dostupan za sve delove, pa je deo kartica napravio drugi Claude model istog nivoa\. Kartice su u koraku 4, Špilovi\.$/);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('odgovor sa tekstom oko JSON-a ili u ``` bloku se ipak čita', async () => {
  const { strana, greske, kontekst } = await novaStrana((p, i) => {
    const json = JSON.stringify(karticeIz(p, 1).odgovor);
    return { tekst: i === 1 ? 'Evo kartica:\n```json\n' + json + '\n```' : 'Kartice: ' + json + ' Gotovo.' };
  }, { baza: bazaSaSkriptom(), poGrupi: 2 });
  await napraviKartice(strana);
  await gotovo(strana);
  assert.match(await porukaSkripte(strana), /^Gotovo\. U špilu „Kartice - Biologija“: 3 kartice\./);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('predmeti: iz skripte, grupisanje, izmena; zapamćen i kad špila nema', async () => {
  const { strana, greske, kontekst } = await novaStrana(uspeh(1), { baza: bazaSaSkriptom() });
  await napraviKartice(strana);
  await gotovo(strana);
  await strana.setInputFiles('#uvozCsv', { name: 'reci.csv', mimeType: 'text/csv', buffer: Buffer.from('pas;dog\n') });
  await strana.waitForSelector('#spiloviPoruka.ok');
  const spisak = () => strana.locator('#spilovi > li').evaluateAll(l => l.map(x => x.classList.contains('grupa') ? '# ' + x.textContent : x.querySelector('.ime').firstChild.textContent));
  assert.deepEqual(await spisak(), ['# Biologija', 'Kartice - Biologija', '# Bez predmeta', 'reci']);

  await strana.click('.spil:has-text("reci") button:has-text("Kartice")');
  assert.equal(await strana.inputValue('#izmenaPredmet'), '');
  await strana.fill('#izmenaPredmet', 'Engleski');
  await strana.click('#izmenaSacuvaj');
  await strana.click('.spil:has-text("Kartice - Biologija") button:has-text("Obriši")');
  await strana.click('.spil:has-text("Kartice - Biologija") button:has-text("Potvrdi brisanje")');
  await strana.waitForTimeout(100);
  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  assert.deepEqual(await spisak(), ['# Engleski', 'reci']);
  assert.deepEqual(await strana.locator('#predmetiLista option').evaluateAll(o => o.map(x => x.value)), ['Biologija', 'Engleski']);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

// Stari špil napravljen direktno iz PDF-a (pre skripti), nedovršen: uči se, a ne nudi se nastavak.
test('stari špilovi iz PDF-a i iz ispitnih pitanja ostaju: uče se, PDF pitanja i odgovora radi', async () => {
  const stara = {
    'data/users/korisnik1/s1': { naziv: 'skripta', predmet: '', napravljen: 1, izvor: { pdf: 'abc', poglavlja: [], otisak: 'abc', delova: 3, gotovo: 1, gustina: 'srednje', pitanja: null } },
    'data/users/korisnik1/s1/kartice/0': { kartice: { a: { r: 0, pitanje: 'Staro?', odgovor: 'Da.', sledeci: 0 } } },
    'data/users/korisnik1/s2': { naziv: 'Jun', predmet: '', napravljen: 2, izvor: { pdf: 'abc', delova: 1, gotovo: 1,
      pitanja: { naziv: 'Jun', lista: ['Šta je ćelija?'], pokrivena: [1], odgovori: { 1: ['Osnovna jedinica.'] }, van: [], dopunjeno: true } } },
    'data/users/korisnik1/s2/kartice/0': { kartice: { b: { r: 0, br: 1, pitanje: 'Ćelija?', odgovor: 'Jedinica.', sledeci: 0 } } },
  };
  const { strana, greske, kontekst } = await novaStrana(uspeh(1), { baza: stara });
  assert.deepEqual(await spilovi(strana), [
    'Jun: 1 kartica, za ponavljanje sada: 1, iz ispitnih pitanja „Jun“',
    'skripta: 1 kartica, za ponavljanje sada: 1, napravljeno iz 1 od 3 dela PDF-a',
  ]);
  await strana.click('.spil:has-text("Jun") button:has-text("Pitanja i odgovori (PDF)")');
  await strana.waitForFunction(() => window.__preuzeto.some(f => f.filename.endsWith('.pdf')));
  await strana.click('.spil:has-text("skripta") button:has-text("Uči")');
  assert.equal(await strana.textContent(TRENUTNA + ' .pitanje'), 'Staro?');
  assert.deepEqual(greske, []);
  await kontekst.close();
});

// Skup pitanja Jun (Biologija) i skripta iz jedinog gradiva, kroz aplikaciju (Claude: claudeZaSkriptu).
async function skriptaKrozAplikaciju(strana, predmet = 'Biologija') {
  await strana.click('#pitanjaRucno');
  await strana.fill('#skupNaziv', 'Jun');
  await strana.fill('#skupPredmet', predmet);
  await strana.fill('#skupPitanja', PITANJA.join('\n'));
  await strana.click('#skupSacuvaj');
  await strana.waitForSelector('#skupIzmena', { state: 'hidden' });
  await strana.click('#napraviSkriptu');
  await strana.waitForSelector('#skriptaPoruka.warn');
}

test('gost bez prava pisanja: sve radi i čuva se u njegovom browseru, baza vlasnika ostaje prazna', async () => {
  const { strana, greske, kontekst } = await novaStrana(claudeZaSkriptu(), { pre: 'window.__gost = true' });
  assert.equal(await strana.$eval('#gostNapomena', el => el.hidden), false);
  await spremiPdf(strana);
  await skriptaKrozAplikaciju(strana, 'Istorija');
  await napraviKartice(strana);
  await gotovo(strana);
  await strana.click('.spil button:has-text("Uči")');
  await strana.keyboard.press('Space');
  await strana.keyboard.press('4');
  await strana.click('#zavrsiUcenje');
  await strana.waitForTimeout(100);
  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  assert.match(await strana.textContent('#spilovi'), /Istorija\s*Kartice - Istorija\s*3 kartice, za ponavljanje sada: 2/);
  assert.match(await strana.textContent('#gradivoLista'), /skripta/);
  assert.match(await strana.textContent('#skripteLista'), /Skripta - Istorija/);
  assert.deepEqual(Object.keys(await baza(strana)), []);   // ništa u bazi artifakta (vlasnikovoj)
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('rezervna kopija: sve (špilovi sa napretkom, gradivo, pitanja, skripte, predmeti) prelazi na drugi uređaj, bez duplikata', async () => {
  const { strana, greske, kontekst } = await novaStrana(claudeZaSkriptu());
  await spremiPdf(strana);
  await skriptaKrozAplikaciju(strana);
  await napraviKartice(strana);
  await gotovo(strana);
  await strana.click('.spil button:has-text("Uči")');
  await strana.keyboard.press('Space');
  await strana.keyboard.press('4');
  await strana.click('#zavrsiUcenje');
  await strana.click('#kopijaIzvoz');
  await strana.waitForFunction(() => window.__preuzeto.length === 1);
  const { filename, tekst } = await strana.evaluate(() => window.__preuzeto[0]);
  assert.match(filename, /^Fles kartice kopija \d{4}-\d{2}-\d{2}\.json$/);
  const kopija = JSON.parse(tekst);
  assert.equal(kopija.spilovi[0].kartice.length, 3);
  assert.match(kopija.gradivo[0].tekst, /## Fotosinteza/);
  assert.equal(kopija.skripte.length, 1);
  await kontekst.close();

  // Drugi uređaj, kao gost.
  const drugi = await novaStrana(uspeh(1), { pre: 'window.__gost = true' });
  const fajl = { name: filename, mimeType: 'application/json', buffer: Buffer.from(tekst) };
  await drugi.strana.setInputFiles('#kopijaUvoz', fajl);
  await drugi.strana.waitForSelector('#spiloviPoruka.ok');
  assert.equal(await drugi.strana.textContent('#spiloviPoruka'), 'Vraćeno iz kopije: špilova: 1, gradiva: 1, skupova pitanja: 1, skripti: 1.');
  assert.match(await drugi.strana.textContent('#spilovi'), /Biologija\s*Kartice - Biologija\s*3 kartice, za ponavljanje sada: 2/);   // napredak je prešao
  assert.match(await drugi.strana.textContent('#skupoviLista'), /Jun\s*Biologija, 3 pitanja/);
  assert.match(await drugi.strana.textContent('#skripteLista'), /kartice u špilu „Kartice - Biologija“/);   // veza skripte i špila ostaje
  assert.match(await drugi.strana.textContent('#gradivoLista'), /Biologija\(1\)\s*skripta7 str\./);
  assert.deepEqual(await drugi.strana.locator('#predmetiLista option').evaluateAll(o => o.map(x => x.value)), ['Biologija']);
  await drugi.strana.setInputFiles('#kopijaUvoz', fajl);
  await drugi.strana.waitForFunction(() => document.querySelector('#spiloviPoruka').textContent.startsWith('Sve iz kopije'));
  assert.equal(await drugi.strana.locator('.spil').count(), 1);
  await drugi.strana.setInputFiles('#kopijaUvoz', { name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"a":1}') });
  await drugi.strana.waitForSelector('#spiloviPoruka.err');
  assert.equal(await drugi.strana.textContent('#spiloviPoruka'), 'Ovo nije rezervna kopija ove aplikacije.');

  // Bez preuzimanja fajlova (gost samo za gledanje): kopija ide u clipboard, a vraća se nalepljivanjem.
  await drugi.kontekst.grantPermissions(['clipboard-read', 'clipboard-write']);
  await drugi.strana.addInitScript('window.__bezPreuzimanja = true');
  await drugi.strana.reload();
  await drugi.strana.waitForSelector('#veza', { state: 'hidden' });
  assert.equal(await drugi.strana.locator('.spil button:has-text("Izvezi CSV")').count(), 0);
  assert.equal(await drugi.strana.locator('#gradivoLista button:has-text("Tekst")').count(), 0);
  await drugi.strana.click('#kopijaIzvoz');
  await drugi.strana.waitForSelector('#spiloviPoruka.ok');
  assert.match(await drugi.strana.textContent('#spiloviPoruka'), /^Rezervna kopija je kopirana/);
  const izClipboarda = await drugi.strana.evaluate(() => navigator.clipboard.readText());
  assert.equal(JSON.parse(izClipboarda).spilovi.length, 1);
  await drugi.strana.click('#kopijaNalepi summary');
  await drugi.strana.fill('#kopijaTekst', izClipboarda);
  await drugi.strana.click('#kopijaVrati');
  await drugi.strana.waitForFunction(() => document.querySelector('#spiloviPoruka').textContent.startsWith('Sve iz kopije'));
  assert.deepEqual([...greske, ...drugi.greske], []);
  await drugi.kontekst.close();
});

// ---------- Deljenje: vlasnikovo vide svi, tuđe samo njegov vlasnik ----------

test('vlasnikovo gradivo, pitanja, skripte i špilovi (bez napretka) vide se kod gosta; gost dodaje sebi i pravi svoje kartice', async () => {
  const v = await novaStrana(claudeZaSkriptu());
  assert.equal(await v.strana.$eval('#vlasnikNapomena', el => el.hidden), false);
  await spremiPdf(v.strana);
  await skriptaKrozAplikaciju(v.strana);
  await napraviKartice(v.strana);
  await gotovo(v.strana);
  await v.strana.click('.spil button:has-text("Uči")');   // vlasnikov napredak ne ide gostima
  await v.strana.keyboard.press('Space');
  await v.strana.keyboard.press('4');
  await v.strana.click('#zavrsiUcenje');
  await v.strana.waitForTimeout(2200);   // ogledalo špila se upisuje sa zakašnjenjem
  const b = await baza(v.strana);
  for (const deo of ['gradivo/knjige', 'ispitna/skupovi', 'skripte/spisak']) assert.ok(Object.keys(b).some(p => p.startsWith(`deljeno/${deo}/`)), deo);
  const ogledalo = Object.keys(b).filter(p => /^deljeno\/spilovi\/spisak\/[^/]+\/kartice\//.test(p));
  assert.equal(ogledalo.length, 1);
  assert.ok(Object.values(b[ogledalo[0]].kartice).every(k => k.ef === undefined && k.ponavljanja === undefined));
  await v.kontekst.close();

  // Gost: vidi vlasnikovo, ne može da ga briše; sve svoje čuva u svom browseru.
  const g = await novaStrana(uspeh(2), { pre: 'window.__gost = true', baza: b });
  assert.equal(await g.strana.$eval('#vlasnikNapomena', el => el.hidden), true);
  assert.match(await g.strana.textContent('#gradivoLista'), /skripta.*od vlasnika aplikacije/);
  assert.equal(await g.strana.locator('#gradivoLista button:has-text("Obriši")').count(), 0);
  assert.match(await g.strana.textContent('#skupoviLista'), /Jun\s*Biologija, 3 pitanja, od vlasnika aplikacije/);
  assert.equal(await g.strana.locator('#skupoviLista button:has-text("Obriši")').count(), 0);
  assert.match(await g.strana.textContent('#odVlasnikaLista'), /Kartice - Biologija\s*Biologija, 3 kartice/);
  assert.match(await g.strana.textContent('#spilovi'), /Još nema špilova/);

  await g.strana.click('#odVlasnikaLista button:has-text("Dodaj sebi")');
  await g.strana.waitForSelector('#spiloviPoruka.ok');
  assert.equal(await g.strana.textContent('#spiloviPoruka'), 'Dodato u tvoje špilove: 3 kartice iz „Kartice - Biologija“.');
  assert.equal(await g.strana.textContent('#odVlasnikaLista button'), 'Dodato');
  assert.match(await g.strana.textContent('#spilovi'), /Kartice - Biologija\s*3 kartice, za ponavljanje sada: 3/);   // svoj napredak, od nule

  // Iz vlasnikove skripte gost pravi i svoje kartice; vlasnikovu skriptu ne menja. Njegov skup pitanja je samo njegov.
  assert.deepEqual(await g.strana.locator('#skripteLista button').allTextContents(), ['PDF', 'Napravi kartice']);
  await napraviKartice(g.strana);
  await gotovo(g.strana);
  assert.match(await porukaSkripte(g.strana), /^Gotovo\. U špilu „Kartice - Biologija“: 6 kartica\./);
  await g.strana.click('#skupoviLista button:has-text("Pitanja")');
  await g.strana.fill('#skupNaziv', 'Moja pitanja');
  await g.strana.click('#skupSacuvaj');
  await g.strana.waitForSelector('#skupIzmena', { state: 'hidden' });
  assert.equal(await g.strana.locator('#skupoviLista > li').count(), 2);   // vlasnikov ostaje, gostov je nov
  assert.deepEqual(await baza(g.strana), b);   // ništa gostovo nije u bazi artifakta
  await g.strana.reload();
  await g.strana.waitForSelector('#veza', { state: 'hidden' });
  assert.equal(await g.strana.locator('.spil').count(), 2);
  assert.match(await g.strana.textContent('#skupoviLista'), /Moja pitanja/);
  assert.deepEqual([...g.greske], []);
  await g.kontekst.close();
});

// Vlasnikov špil (ogledalo bez napretka), kako ga vide drugi.
const VLASNIKOV_SPIL = {
  'deljeno/spilovi/spisak/s1': { naziv: 'Reči', predmet: 'Engleski', napravljen: 1, delova: 1, pitanja: null },
  'deljeno/spilovi/spisak/s1/kartice/0': { kartice: { k1: { r: 0, pitanje: 'pas', odgovor: 'dog' }, k2: { r: 1, pitanje: 'mačka', odgovor: 'cat' } } },
};

test('član koji sme da piše samo svoj deo baze (npr. Editor): čuva u bazi artifakta, ne u browseru, i vidi vlasnikovo', async () => {
  const { strana, greske, kontekst } = await novaStrana(uspeh(1), { pre: 'window.__clan = true', baza: VLASNIKOV_SPIL });
  assert.equal(await strana.$eval('#gostNapomena', el => el.hidden), true);
  await strana.click('#odVlasnikaLista button:has-text("Dodaj sebi")');
  await strana.waitForSelector('#spiloviPoruka.ok');
  await strana.setInputFiles('#uvozCsv', { name: 'moje.csv', mimeType: 'text/csv', buffer: Buffer.from('sto;table\n') });
  await strana.waitForFunction(() => document.querySelectorAll('.spil').length === 2);
  await strana.waitForTimeout(300);
  const b = await baza(strana);
  const nova = Object.keys(b).filter(p => !(p in VLASNIKOV_SPIL));
  assert.ok(nova.length && nova.every(p => p.startsWith('data/users/clan1/')), nova.join());   // njegovo samo u njegovom delu
  for (const [p, d] of Object.entries(VLASNIKOV_SPIL)) assert.deepEqual(b[p], d);   // vlasnikovo netaknuto
  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  assert.equal(await strana.locator('.spil').count(), 2);
  assert.equal(await strana.textContent('#odVlasnikaLista button'), 'Dodato');
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('gost u browseru bez IndexedDB-a: vidi i uči vlasnikovo, svoje drži dok je strana otvorena, uz upozorenje', async () => {
  const { strana, greske, kontekst } = await novaStrana(uspeh(1), {
    pre: "window.__gost = true; Object.defineProperty(window, 'indexedDB', { value: undefined })", baza: VLASNIKOV_SPIL });
  assert.equal(await strana.$eval('#gostNapomena', el => el.hidden), false);
  assert.match(await strana.textContent('#gostNapomena'), /nestaje kad zatvoriš stranu/);
  await strana.click('#odVlasnikaLista button:has-text("Dodaj sebi")');
  await strana.waitForSelector('#spiloviPoruka.ok');
  await strana.click('.spil button:has-text("Uči")');
  await strana.keyboard.press('Space');
  await strana.keyboard.press('3');
  await strana.click('#zavrsiUcenje');
  assert.match(await strana.textContent('#spilovi'), /Reči\s*2 kartice, za ponavljanje sada: 1/);
  assert.deepEqual(await baza(strana), VLASNIKOV_SPIL);   // ništa u bazi artifakta
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('vlasnikovo pre deljenja (u privatnom delu) prelazi u deljeni; obrisan špil briše i ogledalo', async () => {
  // Stara baza: gradivo i pitanja u vlasnikovom privatnom delu.
  const stara = {
    'data/users/korisnik1/gradivo/knjige/abc': { ime: 'stara', brojStrana: 1, usteda: 0, upozorenje: '', izbaceno: [], sacuvano: 1, delova: 1 },
    'data/users/korisnik1/gradivo/knjige/abc/tekst/0': { tekst: '## Naslov\nTekst.' },
    'data/users/korisnik1/ispitna/skupovi/s1': { naziv: 'Stara pitanja', predmet: '', dodato: 1, pitanja: ['Šta?'] },
  };
  const { strana, greske, kontekst } = await novaStrana(uspeh(1), { baza: stara });
  await strana.waitForTimeout(200);
  const b = Object.keys(await baza(strana)).sort();
  assert.deepEqual(b, ['deljeno/gradivo/knjige/abc', 'deljeno/gradivo/knjige/abc/tekst/0', 'deljeno/ispitna/skupovi/s1']);
  assert.match(await strana.textContent('#gradivoLista'), /stara/);
  await strana.setInputFiles('#uvozCsv', { name: 'reci.csv', mimeType: 'text/csv', buffer: Buffer.from('pas;dog\n') });
  await strana.waitForSelector('#spiloviPoruka.ok');
  await strana.waitForTimeout(2000);
  assert.ok(Object.keys(await baza(strana)).some(p => p.startsWith('deljeno/spilovi/spisak/')));
  await strana.click('.spil button:has-text("Obriši")');
  await strana.click('.spil button:has-text("Potvrdi brisanje")');
  await strana.waitForTimeout(300);
  assert.deepEqual(Object.keys(await baza(strana)).filter(p => p.startsWith('deljeno/spilovi/')), []);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('naziv skripte: „Skripta - predmet knjige“ (iz ranije skripte), inače predmet pitanja; ručni naziv ostaje', async () => {
  const { strana, greske, kontekst } = await novaStrana(claudeZaSkriptu());
  await spremiPdf(strana);
  await skriptaKrozAplikaciju(strana, 'Ćelijska biologija');   // knjiga sada ima predmet
  await strana.click('#pitanjaRucno');
  await strana.fill('#skupNaziv', 'Septembar');
  await strana.fill('#skupPredmet', 'Biologija');
  await strana.fill('#skupPitanja', 'Šta je ćelija?');
  await strana.click('#skupSacuvaj');
  await strana.waitForSelector('#skupIzmena', { state: 'hidden' });
  assert.equal(await strana.inputValue('#skriptaNaziv'), 'Skripta - Ćelijska biologija');
  await strana.uncheck('#skriptaGradivo input');
  assert.equal(await strana.inputValue('#skriptaNaziv'), 'Skripta - Biologija');
  await strana.fill('#skriptaNaziv', 'Moja skripta');
  await strana.check('#skriptaGradivo input');
  assert.equal(await strana.inputValue('#skriptaNaziv'), 'Moja skripta');
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('kartice na rasklapanje: otvorena je jedna; na početku Gradivo, a kad ima špilova Špilovi; broj u naslovu', async () => {
  const { strana, greske, kontekst } = await novaStrana();
  const otvorene = () => strana.$$eval('details.panel', k => k.filter(x => x.open).map(x => x.id));
  assert.deepEqual(await otvorene(), ['panelGradivo']);
  await spremiPdf(strana);
  await strana.setInputFiles('#uvozCsv', STARI_CSV);
  await strana.waitForSelector('#spiloviPoruka.ok');
  assert.equal(await strana.textContent('#brojGradiva'), '(1)');
  assert.equal(await strana.textContent('#brojSpilova'), '(1)');
  assert.equal(await strana.textContent('#brojSkupova'), '');
  await strana.locator('#ispitna > summary').click();
  assert.deepEqual(await otvorene(), ['ispitna']);
  await strana.locator('#ispitna > summary').click();
  assert.deepEqual(await otvorene(), []);
  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  await strana.waitForFunction(() => document.querySelector('#panelSpilovi').open);
  assert.deepEqual(await otvorene(), ['panelSpilovi']);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('razmak: dugmad ispod spiska (Učitaj PDF, Dodaj iz fajla) nisu zalepljena za spisak', async () => {
  const { strana, greske, kontekst } = await novaStrana(uspeh(1), { baza: { ...bazaSaSkriptom(),
    'deljeno/ispitna/skupovi/s1': { naziv: 'Jun', predmet: '', dodato: 1, pitanja: ['Šta?'] },
    'deljeno/gradivo/knjige/k1': { ime: 'Udžbenik', brojStrana: 1, usteda: 0, upozorenje: '', izbaceno: [], sacuvano: 1, delova: 1 },
    'deljeno/gradivo/knjige/k1/tekst/0': { tekst: 'Tekst.' } } });
  for (const [panel, lista] of [['#panelGradivo', '#gradivoLista'], ['#ispitna', '#skupoviLista']]) {
    await strana.locator(`${panel} > summary`).click();
    const razmak = await strana.$eval(lista, el => el.nextElementSibling.getBoundingClientRect().top - el.getBoundingClientRect().bottom);
    assert.ok(razmak >= 10, `${lista}: ${razmak}px`);
  }
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('gradivo u folderima po predmetu: predmet pri učitavanju, premeštanje, folderi u izboru za skriptu', async () => {
  const druga = {
    'deljeno/gradivo/knjige/k2': { ime: 'Praktikum', predmet: 'Hemija', brojStrana: 2, usteda: 0, upozorenje: '', izbaceno: [], sacuvano: 2, delova: 1 },
    'deljeno/gradivo/knjige/k2/tekst/0': { tekst: '## Kiseline\nKiseline su…' },
  };
  const { strana, greske, kontekst } = await novaStrana(uspeh(1), { baza: druga });
  await strana.fill('#gradivoPredmet', 'Biologija');
  await spremiPdf(strana);
  const folderi = () => strana.locator('#gradivoLista summary').allTextContents();
  assert.deepEqual(await folderi(), ['Biologija(1)', 'Hemija(1)']);
  assert.equal(await strana.$eval('#gradivoLista details:nth-child(1)', d => d.open), true);   // upravo učitano
  assert.equal(await strana.$eval('#gradivoLista details:nth-child(2)', d => d.open), false);
  assert.deepEqual(await strana.locator('#predmetiLista option').evaluateAll(o => o.map(x => x.value)), ['Biologija', 'Hemija']);
  // Izbor gradiva za skriptu je po predmetima.
  assert.deepEqual(await strana.locator('#skriptaGradivo li.grupa').allTextContents(), ['Biologija', 'Hemija']);

  // Premeštanje: „Predmet“ → novi predmet → Sačuvaj.
  await strana.click('#gradivoLista details:nth-child(1) button:has-text("Predmet")');
  assert.equal(await strana.inputValue('#gradivoLista .premesti input'), 'Biologija');
  await strana.fill('#gradivoLista .premesti input', 'Hemija');
  await strana.click('#gradivoLista .premesti button:has-text("Sačuvaj")');
  assert.deepEqual(await folderi(), ['Hemija(2)']);
  assert.equal(await strana.$eval('#gradivoLista details', d => d.open), true);   // jedan folder je otvoren

  // Predmet ostaje posle ponovnog otvaranja.
  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  assert.deepEqual(await folderi(), ['Hemija(2)']);
  assert.ok(Object.entries(await baza(strana)).some(([p, d]) => p.startsWith('deljeno/gradivo/knjige/') && !p.includes('/tekst/') && d.ime === 'skripta' && d.predmet === 'Hemija'));
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('gradivo: više fajlova odjednom, PDF i Word (naslovi, nabrajanja, tabela; literatura izbačena); loš fajl ne zaustavlja ostale', async () => {
  const { strana, greske, kontekst } = await novaStrana(uspeh(1));
  await strana.fill('#gradivoPredmet', 'Biologija');
  await strana.evaluate(() => { document.querySelector('#pdfPoruka').className = 'msg'; });
  const fajl = (ime, tip) => ({ name: ime, mimeType: tip, buffer: readFileSync(join(KOREN, 'test/primeri', ime)) });
  await strana.setInputFiles('#pdf', [fajl('skripta.pdf', 'application/pdf'), fajl('gradivo.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
    { name: 'beleske.odt', mimeType: 'application/vnd.oasis.opendocument.text', buffer: Buffer.from('x') }]);
  await strana.waitForSelector('#pdfPoruka.warn');
  assert.equal(await strana.textContent('#pdfPoruka'), 'Sačuvano u gradivu (Biologija): „skripta“ (7 str.), „gradivo“ (Word). '
    + 'Iz „skripta“ izbačeno kao deo bez gradiva: „Literatura“. Iz „gradivo“ izbačeno kao deo bez gradiva: „Литература“. '
    + 'Nije učitano: „beleske.odt“: podržani su PDF i Word (.docx i .doc).');
  assert.deepEqual(await strana.locator('#gradivoLista summary').allTextContents(), ['Biologija(2)']);
  assert.match(await strana.textContent('#gradivoLista'), /gradivoWord, sačuvano/);
  const tekst = await strana.evaluate(async () => {
    const b = JSON.parse(localStorage.getItem('__baza'));
    const [put] = Object.keys(b).filter(p => /gradivo\/knjige\/[^/]+$/.test(p) && b[p].ime === 'gradivo');
    return b[put + '/tekst/0'].tekst;
  });
  assert.equal(tekst, GRADIVO_IZ_WORDA);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

const GRADIVO_IZ_WORDA = '## Биологија ћелије\n## Ћелија\nЋелија је основна јединица грађе и функције живих бића.\n- Једро\n- Митохондрије\n'
  + '## Органеле\nОрганела | Улога\nРибозом | синтеза протеина';

test('gradivo: stari Word (.doc) daje isti sređen tekst kao .docx; .doc radi i za ispitna pitanja', async () => {
  const { strana, greske, kontekst } = await novaStrana(claudeZaPitanja);
  await strana.evaluate(() => { document.querySelector('#pdfPoruka').className = 'msg'; });
  await strana.setInputFiles('#pdf', join(KOREN, 'test/primeri/gradivo.doc'));
  await strana.waitForSelector('#pdfPoruka.ok');
  assert.equal(await strana.textContent('#pdfPoruka'), 'Sačuvano u gradivu: „gradivo“ (Word). Iz „gradivo“ izbačeno kao deo bez gradiva: „Литература“.');
  const tekst = await strana.evaluate(() => {
    const b = JSON.parse(localStorage.getItem('__baza'));
    const [put] = Object.keys(b).filter(p => /gradivo\/knjige\/[^/]+$/.test(p));
    return b[put + '/tekst/0'].tekst;
  });
  assert.equal(tekst, GRADIVO_IZ_WORDA);
  await strana.setInputFiles('#pitanjaFajl', join(KOREN, 'test/primeri/gradivo.doc'));
  await strana.waitForSelector('#skupIzmena:not([hidden])');
  assert.deepEqual(greske, []);
  await kontekst.close();
});
