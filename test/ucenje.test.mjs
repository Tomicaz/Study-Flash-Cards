import { test } from 'node:test';
import assert from 'node:assert/strict';
import { novaKartica, oceni, zaUcenje, redZaUcenje, opisRazmaka, DAN } from '../js/ucenje.js';
import { uCsv, izCsv } from '../js/skladiste.js';

const T = Date.UTC(2026, 0, 1);

test('SM-2: dobro → 1 dan, 6 dana, pa razmak × faktor', () => {
  let k = novaKartica('p', 'o');
  k = oceni(k, 4, T); assert.equal(k.razmak, 1);
  k = oceni(k, 4, T); assert.equal(k.razmak, 6);
  k = oceni(k, 4, T); assert.equal(k.razmak, 15);
  assert.equal(k.sledeci, T + 15 * DAN);
});

test('SM-2: opet vraća karticu za 10 minuta i smanjuje lakoću, ne ispod 1,3', () => {
  let k = oceni(oceni(novaKartica('p', 'o'), 4, T), 4, T);
  k = oceni(k, 1, T);
  assert.equal(k.ponavljanja, 0);
  assert.equal(k.sledeci, T + 10 * 60 * 1000);
  for (let i = 0; i < 20; i++) k = oceni(k, 1, T);
  assert.equal(k.ef, 1.3);
});

test('lako povećava lakoću, teško skraćuje razmak', () => {
  const k = oceni(oceni(novaKartica('p', 'o'), 4, T), 4, T);
  assert.ok(oceni(k, 5, T).ef > k.ef);
  assert.ok(oceni(k, 3, T).razmak < oceni(k, 4, T).razmak);
  assert.equal(opisRazmaka(novaKartica('p', 'o'), 1, T), '10 min');
  assert.equal(opisRazmaka(novaKartica('p', 'o'), 4, T), '1 dan');
});

test('lako se razlikuje od dobrog od prvog ponavljanja (kao Anki): 4 dana, pa razmak × 1,3', () => {
  const nova = novaKartica('p', 'o');
  assert.deepEqual([3, 4, 5].map(o => opisRazmaka(nova, o, T)), ['1 dan', '1 dan', '4 dana']);
  const jednom = oceni(nova, 4, T);
  assert.deepEqual([3, 4, 5].map(o => oceni(jednom, o, T).razmak), [5, 6, 8]);
  assert.equal(oceni(oceni(jednom, 4, T), 5, T).razmak, 20);   // treće: 6 × lakoća 2,5 = 15, × 1,3
});

test('za učenje: samo dospele, najstarije prve', () => {
  const a = { ...novaKartica('a', 'a'), sledeci: T - 5 };
  const b = { ...novaKartica('b', 'b'), sledeci: T - 10 };
  const c = { ...novaKartica('c', 'c'), sledeci: T + 10 };
  assert.deepEqual(zaUcenje([a, b, c], T).map(k => k.pitanje), ['b', 'a']);
});

test('CSV: izvoz pa uvoz daje iste kartice (navodnici, ; i novi redovi)', () => {
  const kartice = [novaKartica('Šta je "ATP"?', 'Nosilac energije; adenozin-trifosfat'), novaKartica('Dva\nreda', 'ok')];
  const nazad = izCsv(uCsv(kartice));
  assert.deepEqual(nazad.map(k => [k.pitanje, k.odgovor]), kartice.map(k => [k.pitanje, k.odgovor]));
});

test('CSV: zarez i tab kao razdvajač, prazni redovi se preskaču', () => {
  assert.deepEqual(izCsv('a,b\n\nc,d\n').map(k => k.pitanje), ['a', 'c']);
  assert.deepEqual(izCsv('a\tb\r\nc\td').map(k => k.odgovor), ['b', 'd']);
});

test('red za učenje: kad dospelih nema, kartice iz narednih 20 minuta („Opet“), a ne one za sutra', () => {
  const opet = oceni(novaKartica('a', 'a'), 1, T);         // za 10 min
  const sutra = oceni(novaKartica('b', 'b'), 4, T);        // za 1 dan
  assert.deepEqual(zaUcenje([opet, sutra], T + 1000), []);
  assert.deepEqual(redZaUcenje([opet, sutra], T + 1000).map(k => k.pitanje), ['a']);
  assert.deepEqual(redZaUcenje([sutra], T + 1000), []);
});

test('niz za učenje: sledeća je prva dospela koja nije već u nizu neocenjena', async () => {
  const { sledecaUNizu } = await import('../js/ucenje.js');
  const a = { ...novaKartica('a', ''), sledeci: T - 3 }, b = { ...novaKartica('b', ''), sledeci: T - 2 };
  const c = { ...novaKartica('c', ''), sledeci: T + 5 * 60 * 1000 };   // „Opet“ pre 5 min: dolazi kad drugih nema
  assert.equal(sledecaUNizu([b, a, c], new Set(), T).pitanje, 'a');
  assert.equal(sledecaUNizu([b, a, c], new Set([a.id]), T).pitanje, 'b');
  assert.equal(sledecaUNizu([b, a, c], new Set([a.id, b.id]), T), null);   // preskočene čekaju gore u nizu
  assert.equal(sledecaUNizu([c], new Set(), T).pitanje, 'c');
});
