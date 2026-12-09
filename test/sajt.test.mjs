// Ceo sajt u pravom browseru (Chromium preko Playwright-a), sa lažnim Claude okruženjem (window.claude: sample, db, user,
// downloads), kakvo artifakt dobija na claude.ai. Ništa se ne šalje Claude-u.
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
  // Kao pravilo prave baze: deljeno/ piše samo vlasnik (gost i nije vlasnik).
  const provera = path => {
    if (window.__gost) throw { code: 'invalid_argument', message: 'bez prava pisanja' };
    if (window.__clan && path.startsWith('deljeno/')) throw { code: 'invalid_argument', message: 'deljeno piše samo vlasnik' };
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
      can: async ime => ime === 'data.write' ? (window.__gost ? null : true) : false,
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

// claude(prompt, n) → { odgovor } | { greska }, može i da čeka. opcije.maxTokena: manji delovi teksta (više poziva iz
// iste male skripte); opcije.pre: kod pre učitavanja strane; opcije.bezClaudea: strana otvorena van Claude-a.
// opcije.baza: početni sadržaj lažne baze artifakta (samo pri prvom otvaranju; posle ponovnog učitavanja ostaje njen).
async function novaStrana(claude = uspeh(3), { maxTokena, pre, bezClaudea, znakovaPoDokumentu, baza: pocetna } = {}) {
  const kontekst = await browser.newContext({ reducedMotion: 'reduce' });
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
  if (maxTokena) await strana.route('**/js/app.js', async route => {
    const odgovor = await route.fetch();
    route.fulfill({ response: odgovor, body: (await odgovor.text()).replace(/MAX_TOKENA_PO_DELU = \d+/, `MAX_TOKENA_PO_DELU = ${maxTokena}`) });
  });
  const greske = [];
  strana.on('pageerror', e => greske.push(e.message));
  strana.on('console', p => p.type() === 'error' && greske.push(p.text()));
  await strana.goto(adresa);
  if (!bezClaudea) await strana.waitForSelector('#veza', { state: 'hidden' });
  return { strana, greske, pitanja, opcije, kontekst };
}

const odgovor = n => ({ odgovor: { kartice: Array.from({ length: n }, (_, i) => ({ pitanje: `Pitanje ${i + 1}?`, odgovor: `Odgovor ${i + 1}` })) } });
const uspeh = n => () => odgovor(n);
// Claude koji čeka dok test ne kaže (za radnje dok traje pravljenje). Prvih „odmah“ poziva odgovara odmah.
function zadrzan(n, odmah = 0) {
  let pusti;
  const cekaj = new Promise(r => { pusti = r; });
  return { claude: async (_, i) => { if (i > odmah) await cekaj; return odgovor(n); }, pusti: () => pusti() };
}
const spremiPdf = async (strana, pdf = 'skripta.pdf') => {
  await strana.setInputFiles('#pdf', join(KOREN, 'test/primeri', pdf));
  await strana.waitForSelector('#pdfRezultat:not([hidden]), #pdfPoruka.err');
};
const baza = strana => strana.evaluate(() => JSON.parse(localStorage.getItem('__baza')) || {});
// Dokumenti špilova i podešavanja, bez sačuvanog gradiva (ono se čuva pri svakom učitavanju PDF-a).
const bazaSpilova = async strana => Object.keys(await baza(strana)).filter(p => !p.includes('/gradivo/'));
const STARI_CSV = { name: 'stari.csv', mimeType: 'text/csv', buffer: Buffer.from('P?;O\n') };

test('PDF → kartice → učenje → izvoz → ponovo otvoreno', async () => {
  const { strana, greske, pitanja, kontekst } = await novaStrana();
  await spremiPdf(strana);
  await strana.selectOption('#gustina', 'mnogo');
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.ok');
  assert.equal(await strana.textContent('#pravljenjePoruka'), 'Gotovo. U špilu „skripta“: 3 kartice.');
  assert.equal(pitanja.length, 1);
  assert.match(pitanja[0], /Izvor: skripta/);
  assert.match(pitanja[0], /jednu karticu na 100 reči/);
  assert.match(pitanja[0], /<tekst>\n## /);
  assert.doesNotMatch(pitanja[0], /Literatura/);
  assert.match(await strana.textContent('.spil small'), /^3 kartice, za ponavljanje sada: 3$/);

  await strana.click('.spil button:has-text("Uči")');
  for (const [pitanje, ocena] of [['Pitanje 1?', '1'], ['Pitanje 2?', '3'], ['Pitanje 3?', '4'], ['Pitanje 1?', '3']]) {
    assert.equal(await strana.textContent('#ucenjePitanje'), pitanje);
    await strana.keyboard.press('Space');
    assert.equal(await strana.textContent('#ucenjeOdgovor'), pitanje.replace('Pitanje', 'Odgovor').replace('?', ''));
    await strana.keyboard.press(ocena);
  }
  assert.match(await strana.textContent('#ucenjePitanje'), /Gotovo za sada. Ponovljeno: 4/);
  await strana.click('#zavrsiUcenje');

  await strana.click('.spil button:has-text("Izvezi CSV")');
  await strana.waitForFunction(() => window.__preuzeto.length === 1);
  const csv = await strana.evaluate(() => window.__preuzeto[0]);
  assert.equal(csv.filename, 'skripta.csv');
  assert.match(csv.tekst, /Pitanje 1\?;Odgovor 1\r\n/);

  await strana.waitForTimeout(100);   // poslednji upis ocene
  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  assert.match(await strana.textContent('.spil small'), /^3 kartice, za ponavljanje sada: 0$/);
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

test('sken bez OCR-a: jasna poruka, nema slanja', async () => {
  const { strana, pitanja, kontekst } = await novaStrana();
  await spremiPdf(strana, 'sken.pdf');
  assert.match(await strana.textContent('#pdfPoruka'), /nema tekstualni sloj/);
  assert.equal(await strana.isHidden('#pdfRezultat'), true);
  assert.equal(pitanja.length, 0);
  await kontekst.close();
});

test('ograničenje korišćenja: napravljeno ostaje, isti PDF se nastavlja od sledećeg dela', async () => {
  let ograniceno = true;
  const { strana, greske, pitanja, kontekst } = await novaStrana((_, i) => i === 2 && ograniceno ? { greska: 'rate_limited', reason: 'usage_limit' } : odgovor(1), { maxTokena: 150 });
  await spremiPdf(strana);
  const delova = Number(await strana.textContent('#brDelova'));
  assert.ok(delova >= 3);
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.err');
  const p = await strana.textContent('#pravljenjePoruka');
  assert.match(p, /Dostignuto je ograničenje korišćenja Claude-a/);
  assert.match(p, /U špilu „skripta“: 1 kartica\./);
  assert.match(p, new RegExp(`Ostalo je još ${delova - 1} ${delova - 1 < 5 ? 'dela' : 'delova'}`));
  assert.match(await strana.textContent('.spil small'), new RegExp(`napravljeno iz 1 od ${delova} ${delova < 5 ? 'dela' : 'delova'} PDF-a`));

  // Kasnije (nova strana, ograničenje prošlo): isti PDF nudi nastavak.
  ograniceno = false;
  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  await spremiPdf(strana);
  assert.equal(await strana.textContent('#nastavi'), `Nastavi špil „skripta“ od dela 2 od ${delova}`);
  await strana.click('#nastavi');
  await strana.waitForSelector('#pravljenjePoruka.ok');
  assert.equal(await strana.textContent('#pravljenjePoruka'), `Gotovo. U špilu „skripta“: ${delova} ${delova < 5 ? 'kartice' : 'kartica'}.`);
  assert.equal(pitanja.length, delova + 1);   // drugi deo dvaput (jednom odbijen), ostali jednom
  assert.equal(await strana.isHidden('#nastavi'), true);
  assert.equal(await strana.locator('.spil').count(), 1);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('Claude nije dozvoljen: poruka, bez praznog špila', async () => {
  const { strana, greske, kontekst } = await novaStrana(() => ({ greska: 'not_granted' }));
  await spremiPdf(strana);
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.err');
  assert.match(await strana.textContent('#pravljenjePoruka'), /nije dozvoljeno da koristi Claude-a/);
  assert.match(await strana.textContent('#pravljenjePoruka'), /Nije napravljena nijedna kartica\.$/);
  assert.match(await strana.textContent('#spilovi'), /Još nema špilova/);
  await strana.waitForTimeout(100);
  assert.deepEqual(await bazaSpilova(strana), []);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('Claude odbije sve delove: poruka, bez praznog špila', async () => {
  const { strana, greske, kontekst } = await novaStrana(() => ({ greska: 'invalid_json' }));
  await spremiPdf(strana);
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.err');
  assert.match(await strana.textContent('#pravljenjePoruka'), /^Gotovo\. Nije napravljena nijedna kartica\. Preskočeno: deo 1: /);
  assert.match(await strana.textContent('#spilovi'), /Još nema špilova/);
  await strana.waitForTimeout(100);
  assert.deepEqual(await bazaSpilova(strana), []);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('odbijen ili neispravan deo se preskače, ostali se prave', async () => {
  const { strana, greske, kontekst } = await novaStrana((_, i) => i === 1 ? { greska: 'refused' } : i === 2 ? { greska: 'invalid_json' } : odgovor(2), { maxTokena: 150 });
  await spremiPdf(strana);
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.warn');
  const p = await strana.textContent('#pravljenjePoruka');
  assert.match(p, /deo 1: Claude je odbio ovaj deo teksta/);
  assert.match(p, /deo 2: Claude je vratio neispravan odgovor/);
  assert.equal(await strana.isHidden('#nastavi'), true);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('otkazivanje: napravljeno ostaje i može da se nastavi', async () => {
  const z = zadrzan(2, 1);
  const { strana, greske, kontekst } = await novaStrana(z.claude, { maxTokena: 150 });
  await spremiPdf(strana);
  await strana.click('#napravi');
  await strana.waitForSelector('.spil:has-text("skripta")');
  await strana.waitForFunction(() => document.querySelector('#pravljenjePoruka').textContent.includes('deo 2'));
  await strana.click('#otkazi');
  await strana.waitForSelector('#pravljenjePoruka.err');
  assert.match(await strana.textContent('#pravljenjePoruka'), /^Otkazano\. U špilu „skripta“: 2 kartice\. Ostalo je još/);
  assert.equal(await strana.isHidden('#nastavi'), false);
  z.pusti();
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
  await strana.click('.spil button:has-text("Sigurno obriši?")');
  assert.match(await strana.textContent('#spilovi'), /Još nema špilova/);
  assert.equal(await strana.isHidden('#izmena'), true);
  await strana.waitForTimeout(100);
  assert.deepEqual(await bazaSpilova(strana), []);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('više od 200 kartica: delovi u bazi, ocena menja samo svoj deo, redosled ostaje', async () => {
  const { strana, greske, kontekst } = await novaStrana(uspeh(250));
  await spremiPdf(strana);
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.ok');
  let b = await baza(strana);
  const delovi = Object.keys(b).filter(p => p.includes('/kartice/')).sort();
  assert.equal(delovi.length, 2);
  assert.equal(Object.keys(b[delovi[0]].kartice).length, 200);
  assert.equal(Object.keys(b[delovi[1]].kartice).length, 50);
  await strana.click('.spil button:has-text("Uči")');
  await strana.keyboard.press('Space');
  await strana.keyboard.press('4');
  await strana.waitForTimeout(100);
  b = await baza(strana);
  const ocenjene = Object.values(b[delovi[0]].kartice).filter(k => k.ponavljanja === 1);
  assert.equal(ocenjene.length, 1);
  assert.equal(ocenjene[0].pitanje, 'Pitanje 1?');
  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  await strana.click('.spil button:has-text("Kartice")');
  const prva = await strana.locator('#izmenaLista textarea').evaluateAll(t => [t[0].value, t[498].value]);
  assert.deepEqual(prva, ['Pitanje 1?', 'Pitanje 250?']);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('radnje dok Claude pravi kartice ostaju: uvoz, učenje, novi PDF', async () => {
  const z = zadrzan(2);
  const { strana, greske, pitanja, kontekst } = await novaStrana(z.claude);
  await strana.setInputFiles('#uvozCsv', STARI_CSV);
  await strana.waitForSelector('#spiloviPoruka.ok');
  await spremiPdf(strana);
  await strana.click('#napravi');
  await strana.waitForFunction(() => document.querySelector('#pravljenjePoruka').textContent.includes('deo 1'));
  await strana.setInputFiles('#uvozCsv', { name: 'reci.csv', mimeType: 'text/csv', buffer: Buffer.from('pas;dog\n') });
  await strana.waitForFunction(() => document.querySelector('#spiloviPoruka').textContent.includes('Uvezeno: 1 kartica'));
  await strana.click('.spil:has-text("stari") button:has-text("Uči")');
  await strana.keyboard.press('Space');
  await strana.keyboard.press('4');
  await spremiPdf(strana, 'sken.pdf');   // novi PDF dok traje: odbijen, a posao ide dalje
  z.pusti();
  await strana.waitForSelector('#pravljenjePoruka.ok');
  assert.equal(await strana.textContent('#pravljenjePoruka'), 'Gotovo. U špilu „skripta“: 2 kartice.');
  assert.equal(pitanja.length, 1);
  await strana.waitForTimeout(100);
  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  const spilovi = await strana.locator('.spil .ime').evaluateAll(l => l.map(x => x.firstChild.textContent + ': ' + x.querySelector('small').textContent));
  assert.deepEqual(spilovi, [
    'reci: 1 kartica, za ponavljanje sada: 1',   // najnoviji prvi
    'skripta: 2 kartice, za ponavljanje sada: 2',
    'stari: 1 kartica, za ponavljanje sada: 0',
  ]);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('špil obrisan dok se pravi: pravljenje staje i špil se ne vraća', async () => {
  const z = zadrzan(2, 1);
  const { strana, greske, pitanja, kontekst } = await novaStrana(z.claude, { maxTokena: 150 });
  await spremiPdf(strana);
  await strana.click('#napravi');
  await strana.waitForFunction(() => document.querySelector('#pravljenjePoruka').textContent.includes('deo 2'));
  await strana.click('.spil:has-text("skripta") button:has-text("Obriši")');
  await strana.click('.spil:has-text("skripta") button:has-text("Sigurno obriši?")');
  z.pusti();
  await strana.waitForSelector('#pravljenjePoruka.err');
  assert.match(await strana.textContent('#pravljenjePoruka'), /je obrisan, pa je pravljenje prekinuto/);
  assert.equal(pitanja.length, 2);
  await strana.waitForTimeout(100);
  assert.deepEqual(await bazaSpilova(strana), []);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('izmena kartica ne briše kartice koje Claude doda dok je spisak otvoren', async () => {
  const z = zadrzan(1, 1);
  const { strana, greske, kontekst } = await novaStrana(z.claude, { maxTokena: 150 });
  await spremiPdf(strana);
  await strana.click('#napravi');
  await strana.waitForFunction(() => document.querySelector('#pravljenjePoruka').textContent.includes('deo 2'));
  await strana.click('.spil button:has-text("Kartice")');
  z.pusti();
  await strana.waitForSelector('#pravljenjePoruka.ok');
  await strana.locator('#izmenaLista textarea').nth(1).fill('Izmenjeno');
  await strana.click('#izmenaSacuvaj');
  await strana.click('.spil button:has-text("Kartice")');
  const vrednosti = await strana.locator('#izmenaLista textarea').evaluateAll(t => t.map(x => x.value));
  assert.equal(vrednosti[1], 'Izmenjeno');
  assert.ok(vrednosti.length >= 6, `kartica: ${vrednosti.length / 2}`);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('puna baza: jasna greška, a ne „Gotovo“', async () => {
  const { strana, greske, kontekst } = await novaStrana(uspeh(2), { pre: 'window.__dbGreska = "quota_exceeded"' });
  await spremiPdf(strana);
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.err');
  assert.match(await strana.textContent('#pravljenjePoruka'), /Baza aplikacije je puna/);
  await strana.setInputFiles('#uvozCsv', STARI_CSV);
  await strana.waitForSelector('#spiloviPoruka.err');
  assert.match(await strana.textContent('#spiloviPoruka'), /Baza aplikacije je puna/);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('model: podrazumevano Haiku 5.5, izbor se pamti, a zamena drugim modelom se prijavljuje', async () => {
  const { strana, greske, opcije, kontekst } = await novaStrana((_, i) => i === 2 ? { ...odgovor(1), zamena: true } : odgovor(1));
  await spremiPdf(strana);
  assert.equal(await strana.inputValue('#model'), 'claude-haiku-5-5');
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.ok');
  assert.deepEqual(opcije[0], { model: 'claude-haiku-5-5', modelTier: 'quick' });
  assert.equal(await strana.textContent('#pravljenjePoruka'), 'Gotovo. U špilu „skripta“: 1 kartica.');

  await strana.selectOption('#model', 'claude-opus-5-5');
  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  assert.equal(await strana.inputValue('#model'), 'claude-opus-5-5');
  await spremiPdf(strana);
  await strana.click('#prikaziSkrivena');   // isti PDF: poglavlja su već iskorišćena
  await strana.click('#svaPoglavlja');
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.ok');
  assert.deepEqual(opcije[1], { model: 'claude-opus-5-5', modelTier: 'complex' });
  assert.match(await strana.textContent('#pravljenjePoruka'), /Claude Opus 5\.5 nije bio dostupan za sve delove, pa je deo kartica napravio drugi Claude model istog nivoa\.$/);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('odgovor sa tekstom oko JSON-a ili u ``` bloku se ipak čita', async () => {
  const json = JSON.stringify(odgovor(2).odgovor);
  const { strana, greske, kontekst } = await novaStrana((_, i) => ({ tekst: i === 1 ? 'Evo kartica:\n```json\n' + json + '\n```' : 'Kartice: ' + json + ' Gotovo.' }), { maxTokena: 150 });
  await spremiPdf(strana);
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.ok');
  assert.match(await strana.textContent('#pravljenjePoruka'), /^Gotovo\. U špilu „skripta“: \d+ kartic/);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('izbor poglavlja: šalje se samo izabrano, bez izbora nema pravljenja', async () => {
  const { strana, greske, pitanja, kontekst } = await novaStrana();
  await spremiPdf(strana);
  const naslovi = await strana.locator('#poglavlja span').allTextContents();
  assert.ok(naslovi.includes('Ćelija i njeni delovi') && naslovi.includes('Fotosinteza'), naslovi.join(' | '));
  assert.equal(await strana.textContent('#izabranoPoglavlja'), `Izabrano: ${naslovi.length} od ${naslovi.length}`);
  assert.equal(await strana.isHidden('#skrivenaPoglavlja'), true);
  const sviTokeni = await strana.textContent('#brTokena');
  await strana.click('#nijednoPoglavlje');
  assert.equal(await strana.isDisabled('#napravi'), true);
  assert.equal(await strana.textContent('#brDelova'), '0');
  await strana.click('#svaPoglavlja');
  await strana.locator('#poglavlja label', { hasText: 'Ćelija i njeni delovi' }).locator('input').uncheck();
  assert.notEqual(await strana.textContent('#brTokena'), sviTokeni);
  assert.doesNotMatch(await strana.inputValue('#ocistenTekst'), /## Ćelija i njeni delovi/);
  assert.match(await strana.inputValue('#nazivSpila'), /^skripta: \S/);   // naziv prati izbor
  await strana.click('#svaPoglavlja');
  assert.equal(await strana.inputValue('#nazivSpila'), 'skripta');
  await strana.fill('#nazivSpila', 'moj naziv');
  await strana.locator('#poglavlja label', { hasText: 'Ćelija i njeni delovi' }).locator('input').uncheck();
  assert.equal(await strana.inputValue('#nazivSpila'), 'moj naziv');   // ručno unet naziv se ne dira
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.ok');
  assert.doesNotMatch(pitanja[0], /Ćelija i njeni delovi/);
  assert.match(pitanja[0], /## Fotosinteza/);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('iskorišćena poglavlja se ne nude ponovo; nastavak ide sa svojim poglavljima; brisanje špila ih oslobađa', async () => {
  const { strana, greske, pitanja, kontekst } = await novaStrana((_, i) => i === 2 ? { greska: 'rate_limited' } : odgovor(1), { maxTokena: 60 });
  await spremiPdf(strana);
  const svih = await strana.locator('#poglavlja input').count();
  await strana.locator('#poglavlja label', { hasText: 'Ćelija i njeni delovi' }).locator('input').uncheck();
  assert.ok(Number(await strana.textContent('#brDelova')) >= 2);
  await strana.fill('#nazivSpila', 'bez ćelije');
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.err');   // ograničenje na drugom delu

  // Kasnije, isti PDF: nude se samo neiskorišćena poglavlja; „Nastavi“ ide sa poglavljima špila.
  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  await spremiPdf(strana);
  assert.deepEqual(await strana.locator('#poglavlja span').allTextContents(), ['Ćelija i njeni delovi']);
  assert.equal(await strana.textContent('#skrivenaPoglavljaTekst'), `Već iskorišćenih poglavlja: ${svih - 1} (sakrivena su).`);
  assert.match(await strana.textContent('#nastavi'), /^Nastavi špil „bez ćelije“ od dela 2 od /);
  const pre = pitanja.length;
  await strana.click('#nastavi');
  await strana.waitForSelector('#pravljenjePoruka.ok');
  assert.ok(pitanja.slice(pre).every(p => !/Ćelija i njeni delovi/.test(p)));

  // Preostalo poglavlje: posle njega nema šta da se nudi.
  await strana.fill('#nazivSpila', 'ćelija');
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.ok');
  assert.equal(await strana.textContent('#skrivenaPoglavljaTekst'), 'Sva poglavlja ovog PDF-a su već u špilovima.');
  assert.equal(await strana.locator('#poglavlja input').count(), 0);
  assert.equal(await strana.isDisabled('#napravi'), true);
  await strana.click('#prikaziSkrivena');
  assert.equal(await strana.locator('#poglavlja input').count(), svih);
  assert.equal(await strana.locator('#poglavlja input:checked').count(), 0);
  assert.equal(await strana.locator('#poglavlja small', { hasText: 'već u špilu' }).count(), svih);
  await strana.click('#prikaziSkrivena');

  // Obrisan špil vraća svoja poglavlja.
  await strana.click('.spil:has-text("bez ćelije") button:has-text("Obriši")');
  await strana.click('.spil:has-text("bez ćelije") button:has-text("Sigurno obriši?")');
  assert.equal(await strana.locator('#poglavlja input').count(), svih - 1);
  assert.equal(await strana.isDisabled('#napravi'), false);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('predmeti: unos, predlog sledeći put, grupisanje, izmena; zapamćen i kad špila nema', async () => {
  const { strana, greske, kontekst } = await novaStrana();
  await spremiPdf(strana);
  await strana.fill('#predmet', 'Biologija');
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.ok');
  await strana.setInputFiles('#uvozCsv', { name: 'reci.csv', mimeType: 'text/csv', buffer: Buffer.from('pas;dog\n') });
  await strana.waitForSelector('#spiloviPoruka.ok');
  const spisak = () => strana.locator('#spilovi > li').evaluateAll(l => l.map(x => x.classList.contains('grupa') ? '# ' + x.textContent : x.querySelector('.ime').firstChild.textContent));
  assert.deepEqual(await spisak(), ['# Biologija', 'skripta', '# Bez predmeta', 'reci']);

  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  assert.deepEqual(await strana.locator('#predmetiLista option').evaluateAll(o => o.map(x => x.value)), ['Biologija']);
  await spremiPdf(strana);
  assert.equal(await strana.inputValue('#predmet'), 'Biologija');   // kao poslednji špil iz ovog PDF-a

  await strana.click('.spil:has-text("reci") button:has-text("Kartice")');
  assert.equal(await strana.inputValue('#izmenaPredmet'), '');
  await strana.fill('#izmenaPredmet', 'Engleski');
  await strana.click('#izmenaSacuvaj');
  await strana.click('.spil:has-text("skripta") button:has-text("Obriši")');
  await strana.click('.spil:has-text("skripta") button:has-text("Sigurno obriši?")');
  await strana.waitForTimeout(100);
  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  assert.deepEqual(await spisak(), ['# Engleski', 'reci']);
  assert.deepEqual(await strana.locator('#predmetiLista option').evaluateAll(o => o.map(x => x.value)), ['Biologija', 'Engleski']);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('gradivo: sređen tekst se čuva pri učitavanju PDF-a i otvara sa spiska, bez PDF-a', async () => {
  const { strana, greske, pitanja, kontekst } = await novaStrana(uspeh(1), { znakovaPoDokumentu: 100 });
  assert.equal(await strana.isHidden('#gradivo'), true);
  await spremiPdf(strana);
  await strana.waitForSelector('#gradivoPoruka.ok');
  assert.equal(await strana.textContent('#gradivoPoruka'), '„skripta“ je sačuvano u gradivu.');
  const tekstIzPdf = await strana.inputValue('#ocistenTekst');
  const strana1 = await strana.textContent('#brStrana');
  await spremiPdf(strana);   // isti PDF drugi put: i dalje jedna stavka
  await strana.waitForSelector('#gradivoPoruka.ok');
  assert.equal(await strana.locator('#gradivoLista > li').count(), 1);
  const b = await baza(strana);
  assert.ok(Object.keys(b).filter(p => /\/gradivo\/knjige\/[^/]+\/tekst\//.test(p)).length > 3);   // tekst u više dokumenata

  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  assert.equal(await strana.isHidden('#pdfRezultat'), true);
  assert.match(await strana.textContent('#gradivoLista'), /skripta.*7 str\., sačuvano/);
  await strana.click('#gradivoLista button:has-text("Otvori")');
  await strana.waitForSelector('#pdfRezultat:not([hidden])');
  assert.equal(await strana.inputValue('#ocistenTekst'), tekstIzPdf);
  assert.equal(await strana.textContent('#brStrana'), strana1);
  assert.equal(await strana.textContent('#pdfIme'), 'skripta');
  assert.match(await strana.textContent('#izbaceno'), /Literatura/);
  await strana.fill('#predmet', 'Biologija');
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.ok');
  assert.match(pitanja[0], /## Fotosinteza/);
  assert.match(await strana.textContent('#gradivoLista'), /Biologija, 7 str\./);

  // Gradivo otvoreno sa spiska je isti PDF: iskorišćena poglavlja se ne nude.
  await strana.click('#gradivoLista button:has-text("Otvori")');
  await strana.waitForSelector('#skrivenaPoglavlja:not([hidden])');
  assert.equal(await strana.textContent('#skrivenaPoglavljaTekst'), 'Sva poglavlja ovog PDF-a su već u špilovima.');

  // Brisanje gradiva (drugim klikom) ne dira špilove.
  await strana.click('#gradivoLista button:has-text("Obriši")');
  await strana.click('#gradivoLista button:has-text("Sigurno obriši?")');
  assert.equal(await strana.isHidden('#gradivo'), true);
  await strana.waitForTimeout(100);
  assert.deepEqual(Object.keys(await baza(strana)).filter(p => p.includes('/gradivo/')), []);
  assert.equal(await strana.locator('.spil:has-text("skripta")').count(), 1);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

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
  : /<tekst_iz_fajla>|Priloženo slika/.test(prompt) ? { odgovor: { pitanja: IZVUCENA } } : odgovor(1);

test('ispitna pitanja iz .txt: Claude izdvaja, korisnik proverava i čuva; ostaju posle ponovnog otvaranja', async () => {
  const { strana, greske, pitanja, kontekst } = await novaStrana(claudeZaPitanja);
  await strana.setInputFiles('#pitanjaFajl', { name: 'Ispit jun.txt', mimeType: 'text/plain', buffer: Buffer.from('ISPITNA PITANJA\n1. Šta je ćelija?\n2. Koji su delovi ćelije\ni koja je uloga svakog?\n3. Šta je fotosinteza?\n') });
  await strana.waitForSelector('#skupIzmena:not([hidden])');
  assert.match(pitanja[0], /<tekst_iz_fajla>\nISPITNA PITANJA\n1\. Šta je ćelija\?/);
  assert.equal(await strana.textContent('#pitanjaPoruka'), 'Pronađeno 3 pitanja. Proveri ih, ispravi ako treba i sačuvaj.');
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
  await strana.click('#skupoviLista button:has-text("Sigurno obriši?")');
  assert.equal(await strana.locator('#skupoviLista > li').count(), 0);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('ispitna pitanja iz .docx, sa slika (po dve odjednom) i iz skeniranog PDF-a; .doc se odbija', async () => {
  const { strana, greske, pitanja, opcije, kontekst } = await novaStrana(claudeZaPitanja);
  await strana.setInputFiles('#pitanjaFajl', join(KOREN, 'test/primeri/pitanja.docx'));
  await strana.waitForSelector('#skupIzmena:not([hidden])');
  assert.match(pitanja[0], /<tekst_iz_fajla>\nIspitna pitanja iz biologije\n1\. Šta je ćelija\?\n2\. Koji su delovi ćelije i koja je uloga svakog\?/);
  assert.equal(opcije[0].slika, undefined);

  const png = join(KOREN, 'test/primeri/pitanja.png');
  await strana.setInputFiles('#pitanjaFajl', [png, png, png]);
  await strana.waitForFunction(() => document.querySelector('#pitanjaPoruka').textContent.startsWith('Pronađeno'));
  assert.deepEqual(opcije.slice(1).map(o => o.slika), [2, 1]);
  assert.equal(await strana.textContent('#pitanjaPoruka'), 'Pronađeno 6 pitanja. Proveri ih, ispravi ako treba i sačuvaj.');

  await strana.evaluate(() => { document.querySelector('#pitanjaPoruka').textContent = ''; });
  await strana.setInputFiles('#pitanjaFajl', join(KOREN, 'test/primeri/sken.pdf'));
  await strana.waitForFunction(() => document.querySelector('#pitanjaPoruka').textContent.startsWith('Pronađeno'));
  assert.ok(opcije.length >= 4 && opcije.slice(3).every(o => o.slika >= 1), JSON.stringify(opcije));
  assert.doesNotMatch(pitanja[3], /<tekst_iz_fajla>/);

  await strana.setInputFiles('#pitanjaFajl', { name: 'stari.doc', mimeType: 'application/msword', buffer: Buffer.from('x') });
  await strana.waitForSelector('#pitanjaPoruka.err');
  assert.match(await strana.textContent('#pitanjaPoruka'), /stari Word format \(\.doc\)\. Sačuvaj ga kao \.docx ili PDF\./);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('kartice iz ispitnih pitanja: odgovori iz gradiva, redom pitanja, prijava pitanja bez odgovora; bez pitanja kao ranije', async () => {
  const { strana, greske, pitanja, kontekst } = await novaStrana(claudeZaPitanja);
  // Prvo obične kartice iz celog PDF-a: poglavlja postaju iskorišćena.
  await spremiPdf(strana);
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.ok');
  await strana.click('#pitanjaRucno');
  await strana.fill('#skupNaziv', 'Jun');
  await strana.fill('#skupPredmet', 'Biologija');
  await strana.fill('#skupPitanja', IZVUCENA.join('\n'));
  await strana.click('#skupSacuvaj');
  await strana.waitForSelector('#pitanjaPoruka.ok');

  // Isti PDF: skup je izabran (otvoren dokument), gustine nema, a nude se i iskorišćena poglavlja.
  assert.equal(await strana.inputValue('#izborSkupa') !== '', true);
  assert.equal(await strana.isHidden('#gustinaPolje'), true);
  assert.equal(await strana.isHidden('#skrivenaPoglavlja'), true);
  assert.ok(await strana.locator('#poglavlja input:checked').count() >= 2);
  assert.equal(await strana.inputValue('#nazivSpila'), 'skripta: Jun');
  const pre = pitanja.length;
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.warn');
  assert.equal(pitanja.length, pre + 2);   // jedan deo gradiva + dopuna
  const p = pitanja[pre];
  assert.match(pitanja[pre + 1], /<ispitna_pitanja_bez_odgovora>\n3\. Šta je fotosinteza\?\n<\/ispitna_pitanja_bez_odgovora>/);
  assert.match(pitanja[pre + 1], /odgovaraš iz svog znanja/);
  assert.match(p, /<ispitna_pitanja>\n1\. Šta je ćelija\?\n2\. Koji su delovi ćelije i koja je uloga svakog\?\n3\. Šta je fotosinteza\?\n<\/ispitna_pitanja>/);
  assert.match(p, /isključivo iz ovog teksta/);
  assert.match(p, /podeli ga na više kartica/);
  assert.match(p, /<tekst>\n## /);
  assert.match(p, /"odgovori": \[\{"br": 1, "odgovor": "…"\}\]/);
  assert.equal(await strana.textContent('#pravljenjePoruka'),
    'Gotovo. U špilu „skripta: Jun“: 4 kartice. Odgovoreno ispitnih pitanja: 3 od 3. Za pitanje 3 odgovor nije nađen u gradivu, pa ga je napisao Claude iz svog znanja; te kartice su označene, proveri ih.');
  await strana.click('.spil:has-text("skripta: Jun") button:has-text("Kartice")');
  const k = await strana.locator('#izmenaLista textarea').evaluateAll(t => t.filter((_, i) => i % 2 === 0).map(x => x.value));
  assert.deepEqual(k, ['Šta je ćelija?', 'Šta sadrži jedro?', 'Šta rade mitohondrije?', 'Šta je fotosinteza?']);   // redom, bez „van spiska“
  await strana.click('#izmenaZatvori');

  // Učenje: kartica van gradiva je označena.
  await strana.click('.spil:has-text("skripta: Jun") button:has-text("Uči")');
  for (let i = 0; i < 4; i++) {
    const van = await strana.isVisible('#ucenjeVan');
    assert.equal(van, (await strana.textContent('#ucenjePitanje')) === 'Šta je fotosinteza?');
    await strana.keyboard.press('Space');
    await strana.keyboard.press('3');
  }
  await strana.click('#zavrsiUcenje');

  // PDF: sva pitanja sa celim odgovorima, oznaka za odgovor van gradiva, srpska slova.
  await strana.click('.spil:has-text("skripta: Jun") button:has-text("Pitanja i odgovori (PDF)")');
  await strana.waitForFunction(() => window.__preuzeto.some(f => f.filename.endsWith('.pdf')));
  const pdf = await strana.evaluate(async () => {
    const f = window.__preuzeto.find(x => x.filename.endsWith('.pdf'));
    const dok = await pdfjsLib.getDocument({ data: new Uint8Array(await f.blob.arrayBuffer()) }).promise;
    let tekst = '';
    for (let i = 1; i <= dok.numPages; i++) tekst += (await (await dok.getPage(i)).getTextContent()).items.map(x => x.str).join(' ') + '\n';
    return { ime: f.filename, tekst: tekst.replace(/\s+/g, ' ') };
  });
  assert.equal(pdf.ime, 'skripta - Jun - pitanja i odgovori.pdf');
  assert.match(pdf.tekst, /skripta: Jun/);
  assert.match(pdf.tekst, /Biologija · ispitna pitanja „Jun“ · odgovoreno 3 od 3/);
  assert.match(pdf.tekst, /1\. Šta je ćelija\? Ćelija je osnovna jedinica građe i funkcije svih živih bića\./);
  assert.match(pdf.tekst, /2\. Koji su delovi ćelije i koja je uloga svakog\? Jedro sadrži DNK\. Mitohondrije su mesto ćelijskog disanja\./);
  assert.match(pdf.tekst, /3\. Šta je fotosinteza\? Odgovor nije iz gradiva: napisao ga je Claude iz svog znanja\. Proveri ga\. Fotosinteza je proces/);
  assert.match(pdf.tekst, /strana 1 od 1/);

  // Novo otvaranje istog PDF-a: skup je opet izabran (poslednji sačuvan), naziv i predmet ga prate.
  await spremiPdf(strana);
  assert.equal(await strana.inputValue('#nazivSpila'), 'skripta: Jun');
  assert.equal(await strana.inputValue('#predmet'), 'Biologija');
  assert.match(await strana.textContent('.spil:has-text("skripta: Jun") small'), /iz ispitnih pitanja „Jun“/);

  // Bez pitanja: poglavlja iskorišćena običnim špilom su opet sakrivena (špil iz pitanja ih ne troši).
  await strana.selectOption('#izborSkupa', '');
  assert.equal(await strana.isHidden('#gustinaPolje'), false);
  assert.equal(await strana.textContent('#skrivenaPoglavljaTekst'), 'Sva poglavlja ovog PDF-a su već u špilovima.');
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('dopuna van gradiva prekinuta ograničenjem: „Dovrši“ je završava kasnije, bez ponovnog slanja gradiva', async () => {
  let ograniceno = true;
  const { strana, greske, pitanja, kontekst } = await novaStrana(prompt =>
    /<ispitna_pitanja_bez_odgovora>/.test(prompt) && ograniceno ? { greska: 'rate_limited', reason: 'usage_limit' } : claudeZaPitanja(prompt));
  await spremiPdf(strana);
  await strana.click('#pitanjaRucno');
  await strana.fill('#skupNaziv', 'Jun');
  await strana.fill('#skupPitanja', IZVUCENA.join('\n'));
  await strana.click('#skupSacuvaj');
  await strana.waitForSelector('#skupIzmena', { state: 'hidden' });
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.err');
  assert.match(await strana.textContent('#pravljenjePoruka'), /Dostignuto je ograničenje.*Ostali su odgovori van gradiva: kasnije ponovo izaberi isti PDF i klikni „Dovrši“\./);
  assert.equal(await strana.textContent('#nastavi'), 'Dovrši špil „skripta: Jun“: odgovori van gradiva');
  ograniceno = false;
  const pre = pitanja.length;
  await strana.click('#nastavi');
  await strana.waitForSelector('#pravljenjePoruka.warn');
  assert.equal(pitanja.length, pre + 1);   // samo dopuna
  assert.match(pitanja[pre], /<ispitna_pitanja_bez_odgovora>/);
  assert.match(await strana.textContent('#pravljenjePoruka'), /Za pitanje 3 odgovor nije nađen u gradivu/);
  assert.equal(await strana.isHidden('#nastavi'), true);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

// ---------- Gost (Viewer) i rezervna kopija ----------

test('gost bez prava pisanja: sve radi i čuva se u njegovom browseru, baza vlasnika ostaje prazna', async () => {
  const { strana, greske, kontekst } = await novaStrana(uspeh(2), { pre: 'window.__gost = true' });
  assert.equal(await strana.$eval('#gostNapomena', el => el.hidden), false);
  await spremiPdf(strana);
  await strana.waitForSelector('#gradivoPoruka.ok');
  await strana.fill('#predmet', 'Istorija');
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.ok');
  await strana.click('.spil button:has-text("Uči")');
  await strana.keyboard.press('Space');
  await strana.keyboard.press('4');
  await strana.click('#zavrsiUcenje');
  await strana.waitForTimeout(100);
  await strana.reload();
  await strana.waitForSelector('#veza', { state: 'hidden' });
  assert.match(await strana.textContent('#spilovi'), /Istorija\s*skripta\s*2 kartice, za ponavljanje sada: 1/);
  assert.match(await strana.textContent('#gradivoLista'), /skripta/);
  assert.deepEqual(Object.keys(await baza(strana)), []);   // ništa u bazi artifakta (vlasnikovoj)
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('rezervna kopija: sve (špilovi sa napretkom, gradivo, pitanja, predmeti) prelazi na drugi uređaj, bez duplikata', async () => {
  const { strana, greske, kontekst } = await novaStrana(uspeh(2));
  await spremiPdf(strana);
  await strana.fill('#predmet', 'Biologija');
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.ok');
  await strana.click('.spil button:has-text("Uči")');
  await strana.keyboard.press('Space');
  await strana.keyboard.press('4');
  await strana.click('#zavrsiUcenje');
  await strana.click('#pitanjaRucno');
  await strana.fill('#skupNaziv', 'Jun');
  await strana.fill('#skupPitanja', 'Šta je ćelija?\nŠta je fotosinteza?');
  await strana.click('#skupSacuvaj');
  await strana.waitForSelector('#pitanjaPoruka.ok');
  await strana.click('#kopijaIzvoz');
  await strana.waitForFunction(() => window.__preuzeto.length === 1);
  const { filename, tekst } = await strana.evaluate(() => window.__preuzeto[0]);
  assert.match(filename, /^Fles kartice kopija \d{4}-\d{2}-\d{2}\.json$/);
  const kopija = JSON.parse(tekst);
  assert.equal(kopija.spilovi[0].kartice.length, 2);
  assert.match(kopija.gradivo[0].tekst, /## Fotosinteza/);
  await kontekst.close();

  // Drugi uređaj, kao gost.
  const drugi = await novaStrana(uspeh(1), { pre: 'window.__gost = true' });
  const fajl = { name: filename, mimeType: 'application/json', buffer: Buffer.from(tekst) };
  await drugi.strana.setInputFiles('#kopijaUvoz', fajl);
  await drugi.strana.waitForSelector('#spiloviPoruka.ok');
  assert.equal(await drugi.strana.textContent('#spiloviPoruka'), 'Vraćeno iz kopije: špilova: 1, gradiva: 1, skupova pitanja: 1.');
  assert.match(await drugi.strana.textContent('#spilovi'), /Biologija\s*skripta\s*2 kartice, za ponavljanje sada: 1/);   // napredak je prešao
  assert.match(await drugi.strana.textContent('#skupoviLista'), /Jun\s*Biologija, 2 pitanja/);
  await drugi.strana.click('#gradivoLista button:has-text("Otvori")');
  await drugi.strana.waitForSelector('#pdfRezultat:not([hidden])');
  assert.notEqual(await drugi.strana.inputValue('#izborSkupa'), '');   // izabran je skup istog predmeta
  await drugi.strana.selectOption('#izborSkupa', '');
  assert.equal(await drugi.strana.textContent('#skrivenaPoglavljaTekst'), 'Sva poglavlja ovog PDF-a su već u špilovima.');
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

test('vlasnikovo gradivo, pitanja i špilovi (bez napretka) vide se kod gosta; gost dodaje sebi, a njegovo ostaje njegovo', async () => {
  const v = await novaStrana(claudeZaPitanja);
  assert.equal(await v.strana.$eval('#vlasnikNapomena', el => el.hidden), false);
  await spremiPdf(v.strana);
  await v.strana.waitForSelector('#gradivoPoruka.ok');
  await v.strana.click('#pitanjaRucno');
  await v.strana.fill('#skupNaziv', 'Jun');
  await v.strana.fill('#skupPredmet', 'Biologija');
  await v.strana.fill('#skupPitanja', IZVUCENA.join('\n'));
  await v.strana.click('#skupSacuvaj');
  await v.strana.waitForSelector('#skupIzmena', { state: 'hidden' });
  await v.strana.click('#napravi');
  await v.strana.waitForSelector('#pravljenjePoruka.warn');
  await v.strana.click('.spil button:has-text("Uči")');   // vlasnikov napredak ne ide gostima
  await v.strana.keyboard.press('Space');
  await v.strana.keyboard.press('4');
  await v.strana.click('#zavrsiUcenje');
  await v.strana.waitForTimeout(2200);   // ogledalo špila se upisuje sa zakašnjenjem
  const b = await baza(v.strana);
  assert.ok(Object.keys(b).some(p => p.startsWith('deljeno/gradivo/knjige/')));
  assert.ok(Object.keys(b).some(p => p.startsWith('deljeno/ispitna/skupovi/')));
  const ogledalo = Object.keys(b).filter(p => /^deljeno\/spilovi\/spisak\/[^/]+\/kartice\//.test(p));
  assert.equal(ogledalo.length, 1);
  assert.ok(Object.values(b[ogledalo[0]].kartice).every(k => k.ef === undefined && k.ponavljanja === undefined));
  await v.kontekst.close();

  // Gost: vidi vlasnikovo, ne može da ga briše; sve svoje čuva u svom browseru.
  const g = await novaStrana(claudeZaPitanja, { pre: 'window.__gost = true', baza: b });
  assert.equal(await g.strana.$eval('#vlasnikNapomena', el => el.hidden), true);
  assert.match(await g.strana.textContent('#gradivoLista'), /skripta.*od vlasnika aplikacije/);
  assert.equal(await g.strana.locator('#gradivoLista button:has-text("Obriši")').count(), 0);
  assert.match(await g.strana.textContent('#skupoviLista'), /Jun\s*Biologija, 3 pitanja, od vlasnika aplikacije/);
  assert.equal(await g.strana.locator('#skupoviLista button:has-text("Obriši")').count(), 0);
  assert.match(await g.strana.textContent('#odVlasnikaLista'), /skripta: Jun\s*Biologija, 4 kartice, ispitna pitanja „Jun“/);
  assert.match(await g.strana.textContent('#spilovi'), /Još nema špilova/);

  await g.strana.click('#odVlasnikaLista button:has-text("Dodaj sebi")');
  await g.strana.waitForSelector('#spiloviPoruka.ok');
  assert.equal(await g.strana.textContent('#spiloviPoruka'), 'Dodato u tvoje špilove: 4 kartice iz „skripta: Jun“.');
  assert.equal(await g.strana.textContent('#odVlasnikaLista button'), 'Dodato');
  assert.match(await g.strana.textContent('#spilovi'), /skripta: Jun\s*4 kartice, za ponavljanje sada: 4/);   // svoj napredak, od nule
  assert.equal(await g.strana.locator('#spilovi .spil button:has-text("Pitanja i odgovori (PDF)")').count(), 1);

  // Gost otvara vlasnikovo gradivo i pravi svoj špil; njegov skup pitanja je samo njegov.
  await g.strana.click('#gradivoLista button:has-text("Otvori")');
  await g.strana.waitForSelector('#pdfRezultat:not([hidden])');
  await g.strana.selectOption('#izborSkupa', '');
  await g.strana.fill('#nazivSpila', 'moj špil');
  await g.strana.click('#napravi');
  await g.strana.waitForSelector('#pravljenjePoruka.ok');
  await g.strana.click('#skupoviLista button:has-text("Pitanja")');
  await g.strana.fill('#skupNaziv', 'Moja pitanja');
  await g.strana.click('#skupSacuvaj');
  await g.strana.waitForSelector('#skupIzmena', { state: 'hidden' });
  assert.equal(await g.strana.locator('#skupoviLista > li').count(), 2);   // vlasnikov ostaje, gostov je nov
  assert.deepEqual(await baza(g.strana), b);   // ništa gostovo nije u bazi artifakta
  await g.strana.reload();
  await g.strana.waitForSelector('#veza', { state: 'hidden' });
  assert.match(await g.strana.textContent('#spilovi'), /moj špil/);
  assert.match(await g.strana.textContent('#skupoviLista'), /Moja pitanja/);
  assert.deepEqual([...g.greske], []);
  await g.kontekst.close();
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
  await strana.click('.spil button:has-text("Sigurno obriši?")');
  await strana.waitForTimeout(300);
  assert.deepEqual(Object.keys(await baza(strana)).filter(p => p.startsWith('deljeno/spilovi/')), []);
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
  return odgovor(1);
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
  await strana.waitForSelector('#gradivoPoruka.ok');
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
  assert.equal(await strana.textContent('#skriptaPoruka'), 'Gotovo. Skripta „Skripta - Biologija“: odgovoreno 3 od 3. Za pitanje 3 gradivo nema odgovor, pa je ceo odgovor iz Claude-ovog znanja (označeno). Dopuna iz Claude-ovog znanja: pitanje 1 (označeno). Claude je predložio 1 sliku: dodaješ ih dugmetom „Slike“, nije obavezno. PDF se pravi dugmetom „PDF“.');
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
  assert.deepEqual(await g.strana.locator('#skripteLista button').allTextContents(), ['PDF']);
  await g.strana.click('#skripteLista button:has-text("PDF")');
  await g.strana.waitForFunction(() => window.__preuzeto.some(f => f.filename.endsWith('.pdf')));
  assert.equal((await tekstPdf(g.strana, 'Skripta - Biologija.pdf')).slika, true);
  assert.deepEqual(g.greske, []);
  await g.kontekst.close();
});

test('naziv skripte: „Skripta - predmet knjige“ od koje su pravljene kartice, inače predmet pitanja; ručni naziv ostaje', async () => {
  const { strana, greske, kontekst } = await novaStrana(uspeh(2));
  await spremiPdf(strana);
  await strana.fill('#predmet', 'Ćelijska biologija');
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.ok');
  await strana.click('#pitanjaRucno');
  await strana.fill('#skupNaziv', 'Jun');
  await strana.fill('#skupPredmet', 'Biologija');
  await strana.fill('#skupPitanja', 'Šta je ćelija?');
  await strana.click('#skupSacuvaj');
  await strana.waitForSelector('#pitanjaPoruka.ok');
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
  const { strana, greske, kontekst } = await novaStrana(uspeh(2));
  const otvorene = () => strana.$$eval('details.panel', k => k.filter(x => x.open).map(x => x.id));
  assert.deepEqual(await otvorene(), ['panelGradivo']);
  await spremiPdf(strana);
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.ok');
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
