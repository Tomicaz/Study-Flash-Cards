// Ceo sajt u pravom browseru (Chromium preko Playwright-a), sa lažnim Claude API-jem: ništa se ne plaća i ne treba ključ.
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

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS' };

// Odgovor Claude API-ja kao tok događaja (SSE), u istom obliku kao pravi /v1/messages sa stream: true.
function sse(tekst, stop = 'end_turn') {
  const dogadjaji = [
    ['message_start', { type: 'message_start', message: { id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: tekst } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 200 } }],
    ['message_stop', { type: 'message_stop' }],
  ];
  return dogadjaji.map(([d, p]) => `event: ${d}\ndata: ${JSON.stringify(p)}\n\n`).join('');
}

// opcije.maxTokena: manji delovi teksta (više poziva API-ja iz iste male skripte); opcije.pre: kod pre učitavanja strane.
async function novaStrana(api, { maxTokena, pre } = {}) {
  const kontekst = await browser.newContext();
  const strana = await kontekst.newPage();
  if (pre) await strana.addInitScript(pre);
  if (maxTokena) await strana.route('**/js/app.js', async route => {
    const odgovor = await route.fetch();
    route.fulfill({ response: odgovor, body: (await odgovor.text()).replace(/MAX_TOKENA_PO_DELU = \d+/, `MAX_TOKENA_PO_DELU = ${maxTokena}`) });
  });
  const greske = [];
  strana.on('pageerror', e => greske.push(e.message));
  strana.on('console', p => p.type() === 'error' && greske.push(p.text()));
  const zahtevi = [];
  await strana.route('https://api.anthropic.com/**', async route => {
    const req = route.request();
    // Kao pravi API: iz browsera (CORS) je dozvoljen samo /v1/messages; batches, count_tokens i ostalo vraćaju
    // „Disallowed CORS origin“ bez CORS zaglavlja, pa browser prijavi grešku mreže.
    if (new URL(req.url()).pathname !== '/v1/messages') {
      zahtevi.push({ zabranjeno: req.url() });
      return route.fulfill({ status: 400, body: 'Disallowed CORS origin' });
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    zahtevi.push({ telo: req.postDataJSON(), zaglavlja: await req.allHeaders() });
    return api(route, zahtevi.length);
  });
  await strana.goto(adresa);
  return { strana, greske, zahtevi, kontekst };
}

const kartice = n => JSON.stringify({ kartice: Array.from({ length: n }, (_, i) => ({ pitanje: `Pitanje ${i + 1}?`, odgovor: `Odgovor ${i + 1}` })) });
const uspeh = n => route => route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body: sse(kartice(n)) });

test('PDF → kartice → učenje → izvoz', async () => {
  const { strana, greske, zahtevi, kontekst } = await novaStrana(uspeh(3));
  await strana.fill('#kljuc', 'sk-ant-test');
  await strana.setInputFiles('#pdf', join(KOREN, 'test/primeri/skripta.pdf'));
  await strana.waitForSelector('#pdfRezultat:not([hidden])');
  assert.equal(await strana.textContent('#brStrana'), '7');
  assert.match(await strana.textContent('#izbaceno'), /Literatura/);
  assert.match(await strana.inputValue('#ocistenTekst'), /^## Ćelija i njeni delovi/);
  assert.match(await strana.textContent('#procenaCene'), /\$/);
  assert.equal(await strana.inputValue('#nazivSpila'), 'skripta');

  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.ok');
  assert.match(await strana.textContent('#pravljenjePoruka'), /Gotovo: 3 kartice u špilu „skripta“/);
  // Zahtev: izabrani model, struktuirani JSON, tekst iz PDF-a, ključ korisnika, direktan pristup iz browsera.
  const { telo, zaglavlja } = zahtevi[0];
  assert.equal(telo.model, 'claude-opus-5-5');
  assert.equal(telo.output_config.format.type, 'json_schema');
  assert.equal(telo.output_config.effort, 'low');
  assert.doesNotMatch(telo.messages[0].content, /Campbell/);   // literatura se ne šalje
  assert.equal(telo.fallbacks, 'default');
  assert.equal(telo.stream, true);
  assert.match(telo.messages[0].content, /Fotosinteza je proces/);
  assert.doesNotMatch(telo.messages[0].content, /Studentski centar/);
  assert.equal(zaglavlja.authorization, 'Bearer sk-ant-test');   // SDK 1.x šalje ključ ovako (API verzija 2026-10-21)
  assert.equal(zaglavlja['anthropic-dangerous-direct-browser-access'], 'true');

  // Špil i učenje
  await strana.click('.spil button:has-text("Uči")');
  assert.equal(await strana.textContent('#ucenjePitanje'), 'Pitanje 1?');
  await strana.keyboard.press('Space');
  assert.equal(await strana.textContent('#ucenjeOdgovor'), 'Odgovor 1');
  await strana.keyboard.press('3');   // Dobro → 1 dan
  assert.equal(await strana.textContent('#ucenjePitanje'), 'Pitanje 2?');
  await strana.click('#prikaziOdgovor');
  await strana.click('#ocene button:has-text("Opet")');   // vraća se za 10 minuta, ne sada
  await strana.click('#prikaziOdgovor');
  await strana.click('#ocene button:has-text("Lako")');
  // Kad dospelih nema, ponavlja se i kartica na koju je odgovor bio „Opet“ (dospeva za 10 min), kao u Anki-ju.
  assert.equal(await strana.textContent('#ucenjePitanje'), 'Pitanje 2?');
  await strana.keyboard.press('Space');
  await strana.keyboard.press('3');
  assert.match(await strana.textContent('#ucenjePitanje'), /Gotovo za sada. Ponovljeno: 4/);
  assert.match(await strana.textContent('.spil small'), /3 kartice, za ponavljanje sada: 0/);

  // Posle ponovnog otvaranja strane špil je tu (localStorage), a ključ nije zapamćen jer nije označeno „Zapamti“.
  await strana.reload();
  assert.match(await strana.textContent('.spil .ime'), /skripta/);
  assert.equal(await strana.evaluate(() => localStorage.getItem('fk-kljuc')), null);

  const [preuzimanje] = await Promise.all([strana.waitForEvent('download'), strana.click('.spil button:has-text("Izvezi CSV")')]);
  assert.equal(preuzimanje.suggestedFilename(), 'skripta.csv');
  assert.deepEqual(zahtevi.filter(z => z.zabranjeno), []);   // samo /v1/messages, koji API dozvoljava iz browsera
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('sken bez OCR-a: jasna poruka, nema slanja', async () => {
  const { strana, zahtevi, kontekst } = await novaStrana(uspeh(1));
  await strana.setInputFiles('#pdf', join(KOREN, 'test/primeri/sken.pdf'));
  await strana.waitForSelector('#pdfPoruka.err');
  assert.match(await strana.textContent('#pdfPoruka'), /OCR/);
  assert.equal(await strana.isHidden('#pdfRezultat'), true);
  assert.equal(zahtevi.length, 0);
  await kontekst.close();
});

test('pogrešan ključ: poruka na srpskom, bez praznog špila', async () => {
  const { strana, zahtevi, kontekst } = await novaStrana(route => route.fulfill({
    status: 401, headers: { ...CORS, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }),
  }));
  await strana.fill('#kljuc', 'sk-ant-pogresan');
  await strana.setInputFiles('#pdf', join(KOREN, 'test/primeri/skripta.pdf'));
  await strana.waitForSelector('#pdfRezultat:not([hidden])');
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.err');
  assert.match(await strana.textContent('#pravljenjePoruka'), /API ključ nije ispravan/);
  assert.equal(zahtevi.length, 1);   // 401 se ne ponavlja, i ostali delovi se ne šalju
  assert.match(await strana.textContent('#spilovi'), /Još nema špilova/);
  await kontekst.close();
});

test('Haiku ne šalje fallbacks; zapamćen ključ ostaje posle ponovnog otvaranja', async () => {
  const { strana, zahtevi, kontekst } = await novaStrana(uspeh(1));
  await strana.fill('#kljuc', 'sk-ant-test');
  await strana.check('#zapamtiKljuc');
  await strana.selectOption('#model', 'claude-haiku-5-5');
  await strana.setInputFiles('#pdf', join(KOREN, 'test/primeri/skripta.pdf'));
  await strana.waitForSelector('#pdfRezultat:not([hidden])');
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.ok');
  assert.equal(zahtevi[0].telo.model, 'claude-haiku-5-5');
  assert.equal(zahtevi[0].telo.fallbacks, undefined);
  await strana.reload();
  assert.equal(await strana.inputValue('#kljuc'), 'sk-ant-test');
  assert.equal(await strana.inputValue('#model'), 'claude-haiku-5-5');
  await kontekst.close();
});

test('uvoz CSV-a i izmena kartice', async () => {
  const { strana, greske, kontekst } = await novaStrana(uspeh(1));
  await strana.setInputFiles('#uvozCsv', { name: 'reci.csv', mimeType: 'text/csv', buffer: Buffer.from('pas;dog\nmačka;cat\n') });
  await strana.waitForSelector('#spiloviPoruka.ok');
  await strana.click('.spil button:has-text("Kartice")');
  await strana.locator('#izmenaLista textarea').nth(1).fill('the dog');
  await strana.click('#izmenaSacuvaj');
  const spil = await strana.evaluate(() => JSON.parse(localStorage.getItem('fk-spilovi'))[0]);
  assert.equal(spil.naziv, 'reci');
  assert.deepEqual(spil.kartice.map(k => [k.pitanje, k.odgovor]), [['pas', 'the dog'], ['mačka', 'cat']]);
  assert.deepEqual(greske, []);
  await kontekst.close();
});


// Odgovor API-ja koji čeka dok ga test ne pusti: da se nešto uradi dok Claude još pravi kartice.
function zadrzan(n) {
  let pusti;
  const cekaj = new Promise(r => { pusti = r; });
  return { pusti: () => pusti(), api: async route => { await cekaj; return uspeh(n)(route); } };
}

test('izmene tokom pravljenja ostaju: uvoz CSV-a se ne gubi', async () => {
  const z = zadrzan(2);
  const { strana, greske, kontekst } = await novaStrana(z.api);
  await strana.fill('#kljuc', 'sk-ant-test');
  await strana.setInputFiles('#pdf', join(KOREN, 'test/primeri/skripta.pdf'));
  await strana.waitForSelector('#pdfRezultat:not([hidden])');
  await strana.click('#napravi');
  await strana.setInputFiles('#uvozCsv', { name: 'reci.csv', mimeType: 'text/csv', buffer: Buffer.from('pas;dog\n') });
  await strana.waitForSelector('#spiloviPoruka.ok');
  z.pusti();
  await strana.waitForSelector('#pravljenjePoruka.ok');
  const spilovi = await strana.evaluate(() => JSON.parse(localStorage.getItem('fk-spilovi')).map(s => [s.naziv, s.kartice.length]));
  assert.deepEqual(spilovi.sort(), [['reci', 1], ['skripta', 2]]);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('novi PDF tokom pravljenja ne kvari posao koji traje', async () => {
  const z = zadrzan(2);
  const { strana, greske, zahtevi, kontekst } = await novaStrana(z.api);
  await strana.fill('#kljuc', 'sk-ant-test');
  await strana.setInputFiles('#pdf', join(KOREN, 'test/primeri/skripta.pdf'));
  await strana.waitForSelector('#pdfRezultat:not([hidden])');
  await strana.click('#napravi');
  await strana.setInputFiles('#pdf', join(KOREN, 'test/primeri/sken.pdf'));   // odbija se, pa je dokument prazan
  await strana.waitForSelector('#pdfPoruka.err');
  z.pusti();
  await strana.waitForSelector('#pravljenjePoruka.ok');
  assert.match(await strana.textContent('#pravljenjePoruka'), /Gotovo: 2 kartice u špilu „skripta“/);
  assert.equal(await strana.isHidden('#otkazi'), true);
  assert.equal(zahtevi.length, 1);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

const STARI_SPIL = { id: 'stari', naziv: 'Stari', napravljen: 0, kartice: [{ id: 'k1', pitanje: 'P?', odgovor: 'O', ef: 2.5, razmak: 0, ponavljanja: 0, sledeci: 0 }] };
const sStarimSpilom = `if (!sessionStorage.getItem('test')) { sessionStorage.setItem('test', '1'); localStorage.setItem('fk-spilovi', ${JSON.stringify(JSON.stringify([STARI_SPIL]))}); }`;
const spremiPdf = async strana => {
  await strana.fill('#kljuc', 'sk-ant-test');
  await strana.setInputFiles('#pdf', join(KOREN, 'test/primeri/skripta.pdf'));
  await strana.waitForSelector('#pdfRezultat:not([hidden])');
};

test('učenje drugog špila dok Claude pravi kartice ostaje sačuvano', async () => {
  const z = zadrzan(2);
  const { strana, greske, kontekst } = await novaStrana(z.api, { pre: sStarimSpilom });
  await spremiPdf(strana);
  await strana.click('#napravi');
  await strana.click('.spil:has-text("Stari") button:has-text("Uči")');
  await strana.keyboard.press('Space');
  await strana.keyboard.press('4');   // Lako
  z.pusti();
  await strana.waitForSelector('#pravljenjePoruka.ok');
  const spilovi = await strana.evaluate(() => JSON.parse(localStorage.getItem('fk-spilovi')));
  assert.deepEqual(spilovi.map(s => [s.naziv, s.kartice.length]), [['skripta', 2], ['Stari', 1]]);
  assert.equal(spilovi[1].kartice[0].ponavljanja, 1);   // ocena nije pregažena
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('špil obrisan dok se pravi: pravljenje staje i špil se ne vraća', async () => {
  let pusti;
  const cekaj = new Promise(r => { pusti = r; });
  const { strana, greske, zahtevi, kontekst } = await novaStrana(async (route, n) => { if (n > 1) await cekaj; return uspeh(2)(route); }, { maxTokena: 150 });
  await spremiPdf(strana);
  assert.ok(Number(await strana.textContent('#brDelova')) >= 3);
  strana.on('dialog', d => d.accept());
  await strana.click('#napravi');
  await strana.waitForSelector('.spil:has-text("skripta")');   // prvi deo je gotov, drugi čeka
  await strana.click('.spil:has-text("skripta") button:has-text("Obriši")');
  pusti();
  await strana.waitForSelector('#pravljenjePoruka.err');
  assert.match(await strana.textContent('#pravljenjePoruka'), /je obrisan, pa je pravljenje prekinuto/);
  assert.equal(zahtevi.length, 2);
  assert.match(await strana.textContent('#spilovi'), /Još nema špilova/);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('pun prostor u browseru: jasna greška, a ne „Gotovo“', async () => {
  const pre = `{ const s = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) {
    if (k === 'fk-spilovi') throw new DOMException('pun', 'QuotaExceededError'); return s.call(this, k, v); }; }`;
  const { strana, greske, kontekst } = await novaStrana(uspeh(2), { pre });
  await spremiPdf(strana);
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.err');
  assert.match(await strana.textContent('#pravljenjePoruka'), /Nema mesta u browseru/);
  await strana.setInputFiles('#uvozCsv', { name: 'reci.csv', mimeType: 'text/csv', buffer: Buffer.from('pas;dog\n') });
  await strana.waitForSelector('#spiloviPoruka.err');
  assert.match(await strana.textContent('#spiloviPoruka'), /Nema mesta u browseru/);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('stara imena u localStorage se prenose, a tuđa vrednost pod istim imenom ostaje', async () => {
  const pre = `if (!sessionStorage.getItem('test')) { sessionStorage.setItem('test', '1');
    localStorage.setItem('spilovi-v1', ${JSON.stringify(JSON.stringify([STARI_SPIL]))});
    localStorage.setItem('kljuc', 'tudja-vrednost'); localStorage.setItem('model', 'claude-haiku-5-5'); }`;
  const { strana, kontekst } = await novaStrana(uspeh(1), { pre });
  assert.match(await strana.textContent('#spilovi'), /Stari/);
  const ls = await strana.evaluate(() => ({ ...localStorage }));
  assert.equal(ls['spilovi-v1'], undefined);
  assert.equal(ls.kljuc, 'tudja-vrednost');   // nije API ključ, pripada drugoj aplikaciji
  assert.equal(ls['fk-kljuc'], undefined);
  assert.equal(await strana.inputValue('#model'), 'claude-haiku-5-5');
  await kontekst.close();
});

test('rezervni model: potrošnja oba pokušaja, po ceni svakog modela', async () => {
  // Kao pravi tok kad izabrani model odbije deo pre ikakvog izlaza: blok „fallback“ je prvi, a usage.iterations ima oba pokušaja.
  const dogadjaji = [
    ['message_start', { type: 'message_start', message: { id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'fallback', from: { model: 'claude-opus-5-5' }, to: { model: 'claude-sonnet-5-5' }, trigger: { type: 'refusal', category: null } } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: kartice(1) } }],
    ['content_block_stop', { type: 'content_block_stop', index: 1 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 200, iterations: [
      { type: 'message', model: 'claude-opus-5-5', input_tokens: 1000, output_tokens: 0 },
      { type: 'fallback_message', model: 'claude-sonnet-5-5', input_tokens: 1000, output_tokens: 200 },
    ] } }],
    ['message_stop', { type: 'message_stop' }],
  ];
  const telo = dogadjaji.map(([d, p]) => `event: ${d}\ndata: ${JSON.stringify(p)}\n\n`).join('');
  const { strana, greske, kontekst } = await novaStrana(route => route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body: telo }));
  await spremiPdf(strana);
  await strana.click('#napravi');
  await strana.waitForSelector('#pravljenjePoruka.ok');
  const p = await strana.textContent('#pravljenjePoruka');
  assert.match(p, /Gotovo: 1 kartica u/);
  assert.match(p, /Potrošeno 2\.000 \+ 200 tokena/);
  assert.match(p, /rezervni model/);
  assert.deepEqual(greske, []);
  await kontekst.close();
});

test('izmena kartica ne briše kartice dodate dok je spisak bio otvoren', async () => {
  const { strana, greske, kontekst } = await novaStrana(uspeh(1), { pre: sStarimSpilom });
  await strana.click('.spil:has-text("Stari") button:has-text("Kartice")');
  await strana.evaluate(() => {   // kao da je Claude u međuvremenu dodao karticu u ovaj špil
    const s = JSON.parse(localStorage.getItem('fk-spilovi'));
    s[0].kartice.push({ id: 'k2', pitanje: 'Nova?', odgovor: 'Da', ef: 2.5, razmak: 0, ponavljanja: 0, sledeci: 0 });
    localStorage.setItem('fk-spilovi', JSON.stringify(s));
  });
  await strana.locator('#izmenaLista textarea').nth(1).fill('Izmenjeno');
  await strana.click('#izmenaSacuvaj');
  const k = await strana.evaluate(() => JSON.parse(localStorage.getItem('fk-spilovi'))[0].kartice.map(k => [k.pitanje, k.odgovor]));
  assert.deepEqual(k, [['P?', 'Izmenjeno'], ['Nova?', 'Da']]);
  assert.deepEqual(greske, []);
  await kontekst.close();
});
