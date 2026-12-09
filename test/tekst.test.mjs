import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stranePdf } from './pomoc.mjs';
import { ocistiDokument, proveraOcr, podeliNaDelove, poglavlja, redoviStrane, procenaTokena, BEZ_GRADIVA } from '../js/tekst.js';

test('skripta: uklanja zaglavlja, podnožja, brojeve strana i sadržaj', async () => {
  const r = ocistiDokument(await stranePdf('skripta.pdf'));
  assert.equal(r.brojStrana, 7);
  assert.deepEqual(r.prazneStrane, []);
  assert.ok(proveraOcr(r).ok);
  assert.doesNotMatch(r.tekst, /Biologija za prvi razred/);
  assert.doesNotMatch(r.tekst, /Priredio/);
  assert.doesNotMatch(r.tekst, /\.\.\.\./);
  assert.doesNotMatch(r.tekst, /Sadržaj/);
  assert.doesNotMatch(r.tekst, /^\d+$/m);
});

test('skripta: literatura na kraju se izbacuje i prijavljuje', async () => {
  const r = ocistiDokument(await stranePdf('skripta.pdf'));
  assert.doesNotMatch(r.tekst, /Literatura|Campbell|Zavod za udžbenike/);
  assert.deepEqual(r.izbaceno.map(d => d.naslov), ['Literatura']);
  assert.ok(r.izbaceno[0].tokena > 25);
});

test('naslovi bez gradiva: ceo naslov, ne deo', () => {
  for (const n of ['Literatura', '12. Literatura', 'INDEKS', 'Predmetni registar', 'Литература', 'References', 'Reference:'])
    assert.ok(BEZ_GRADIVA.test(n), n);
  for (const n of ['Indeks telesne mase', 'Literatura u renesansi', 'Reference i pokazivači u C++'])
    assert.ok(!BEZ_GRADIVA.test(n), n);
});

test('skripta: spaja rastavljene reči i pasus preko granice strane, prepoznaje naslove', async () => {
  const { tekst } = ocistiDokument(await stranePdf('skripta.pdf'));
  assert.match(tekst, /koja kontroliše prolazak/);
  assert.match(tekst, /ugljen-dioksida/);   // prava crtica ostaje
  assert.match(tekst, /dok životinjske ćelije nemaju ćelijski zid\./);
  assert.deepEqual(tekst.split('\n').filter(r => r.startsWith('## ')), ['## Ćelija i njeni delovi', '## Fotosinteza']);
});

test('sken bez OCR-a se odbija', async () => {
  const r = ocistiDokument(await stranePdf('sken.pdf'));
  assert.deepEqual(r.prazneStrane, [1, 2, 3]);
  assert.equal(proveraOcr(r).ok, false);
});

test('delimičan OCR: više od pola praznih strana se odbija, manje prolazi', () => {
  assert.equal(proveraOcr({ tekst: 'nešto', brojStrana: 10, prazneStrane: [1, 2, 3, 4, 5, 6] }).ok, false);
  assert.equal(proveraOcr({ tekst: 'nešto', brojStrana: 10, prazneStrane: [1, 10] }).ok, true);
});

test('ligature i meke crtice', () => {
  const k = (str, x, y) => ({ str, transform: [11, 0, 0, 11, x, y], width: str.length * 6, height: 11 });
  const redovi = redoviStrane([k('ﬁzika i ﬂuidi', 60, 700), k('pro­ces', 60, 685)]);
  assert.deepEqual(redovi.map(r => r.tekst), ['fizika i fluidi', 'proces']);
});

test('podela na delove: poštuje granicu, čuva naslov kao kontekst, ne gubi tekst', () => {
  const pasus = 'Ovo je jedna rečenica o gradivu. '.repeat(30).trim();
  const tekst = ['## Prvo poglavlje', pasus, pasus, '## Drugo poglavlje', pasus].join('\n');
  const delovi = podeliNaDelove(tekst, 400);   // 1200 znakova
  assert.ok(delovi.length >= 2);
  for (const d of delovi) assert.ok(d.tekst.length <= 1200 + 1, `deo od ${d.tekst.length} znakova`);
  assert.equal(delovi.at(-1).naslov, 'Drugo poglavlje');
  const bezNaslova = s => s.split('\n').filter(r => !r.startsWith('## ')).join(' ').replace(/\s+/g, ' ');
  assert.equal(bezNaslova(delovi.map(d => d.tekst).join('\n')), bezNaslova(tekst));
});

test('predugačak pasus se deli po rečenicama', () => {
  const pasus = 'Kratka rečenica broj jedan. '.repeat(200);
  const delovi = podeliNaDelove(pasus, 300);
  assert.ok(delovi.length > 1);
  assert.ok(delovi.every(d => d.tekst.length <= 900 + 1));
});

test('procena tokena: ćirilica se računa skuplje od latinice, pa i delovi ćirilicom ostaju u granici', () => {
  assert.equal(procenaTokena('abcdef'), 2);
  assert.equal(procenaTokena('абвгде'), 3);
  const pasus = 'Ово је једна реченица о градиву. '.repeat(40).trim();
  const delovi = podeliNaDelove(['## Прво поглавље', pasus, pasus, pasus].join('\n'), 400);
  assert.ok(delovi.length >= 3);
  for (const d of delovi) assert.ok(procenaTokena(d.tekst) <= 401, `deo od ${procenaTokena(d.tekst)} tokena`);
});

test('poglavlja: po naslovima, uvod bez naslova posebno, spojena daju isti tekst', () => {
  const tekst = ['Uvodni pasus.', '## Prvo', 'Pasus jedan.', 'Pasus dva.', '## Drugo', 'Pasus tri.'].join('\n');
  const p = poglavlja(tekst);
  assert.deepEqual(p.map(x => x.naslov), ['', 'Prvo', 'Drugo']);
  assert.equal(p[1].tekst, '## Prvo\nPasus jedan.\nPasus dva.');
  assert.equal(p.map(x => x.tekst).join('\n'), tekst);
  assert.ok(p.every(x => x.tokena > 0));
  assert.deepEqual(poglavlja(''), []);
  assert.deepEqual(podeliNaDelove(''), []);   // ništa izabrano: nema delova
  assert.deepEqual(poglavlja('## Samo naslov\nTekst.').map(x => x.naslov), ['Samo naslov']);
});
