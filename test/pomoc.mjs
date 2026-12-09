// Zajedničko za testove: čitanje PDF-a istim pdf.js-om koji koristi sajt.
import Module from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const KOREN = fileURLToPath(new URL('..', import.meta.url));
// pdf.min.js je UMD skripta; paket je "type": "module", pa se ovde izvršava kao CommonJS (inače pdf.js misli da je u
// browseru i traži document).
function ucitajCjs(putanja) {
  const m = new Module(putanja);
  m.filename = putanja;
  m.paths = Module._nodeModulePaths(KOREN);
  m._compile(readFileSync(putanja, 'utf8'), putanja);
  return m.exports;
}
const pdfjsLib = ucitajCjs(KOREN + 'lib/pdf.min.js');
// Bez pravog worker-a: pdf.js tada koristi globalThis.pdfjsWorker u istoj niti.
globalThis.pdfjsWorker = ucitajCjs(KOREN + 'lib/pdf.worker.min.js');

export async function stranePdf(ime) {
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(readFileSync(KOREN + 'test/primeri/' + ime)), isEvalSupported: false, verbosity: 0 }).promise;
  const strane = [];
  for (let i = 1; i <= pdf.numPages; i++) strane.push((await (await pdf.getPage(i)).getTextContent()).items);
  await pdf.destroy();
  return strane;
}
