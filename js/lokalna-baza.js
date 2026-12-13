// Baza u ovom browseru (IndexedDB), za goste koji ne smeju da upisuju u bazu artifakta. Ima isti deo interfejsa kao
// baza artifakta koji koristi skladiste.js: doc(put) / collection(put), get, set, update, delete; greške { code }.
// Podaci ostaju samo na ovom uređaju, u ovom browseru. Kad browser ne da IndexedDB (privatni prozor, zabranjeno
// čuvanje), memorijskaBaza radi isto, ali sve nestaje kad se strana zatvori.

const PRODAVNICA = 'dokumenti';
const objekat = v => v && typeof v === 'object' && !Array.isArray(v);
const spoji = (a, b) => {
  const r = { ...a };
  for (const [k, v] of Object.entries(b)) r[k] = objekat(v) && objekat(r[k]) ? spoji(r[k], v) : v;
  return r;
};
const greska = e => ({ code: e?.code || (e?.name === 'QuotaExceededError' ? 'quota_exceeded' : 'unavailable'), message: e?.message || String(e) });
const snimak = (put, d) => ({ id: put.split('/').pop(), exists: d !== undefined, data: () => d && structuredClone(d), metadata: { fromCache: false, hasPendingWrites: false } });

export async function lokalnaBaza(ime = 'fles-kartice') {
  const idb = await new Promise((res, rej) => {
    const z = indexedDB.open(ime, 1);
    z.onupgradeneeded = () => z.result.createObjectStore(PRODAVNICA);
    z.onsuccess = () => res(z.result);
    z.onerror = () => rej(z.error);
  });
  navigator.storage?.persist?.().catch(() => {});   // moli browser da ne briše podatke kad mu zatreba mesta

  // Jedna transakcija; radnja(prodavnica, kraj) dobija i kraj(vrednost) za rezultat.
  const posao = (nacin, radnja) => new Promise((res, rej) => {
    const t = idb.transaction(PRODAVNICA, nacin);
    let rez;
    try { radnja(t.objectStore(PRODAVNICA), v => { rez = v; }); } catch (e) { rej(greska(e)); return; }
    t.oncomplete = () => (rez instanceof Error || rez?.code ? rej(rez) : res(rez));
    t.onerror = t.onabort = () => rej(greska(t.error));
  });

  const doc = put => ({
    path: put, id: put.split('/').pop(),
    get: () => posao('readonly', (p, kraj) => { p.get(put).onsuccess = e => kraj(snimak(put, e.target.result)); }),
    set: d => posao('readwrite', p => { p.put(structuredClone(d), put); }),
    update: d => posao('readwrite', (p, kraj) => {
      p.get(put).onsuccess = e => {
        if (e.target.result === undefined) kraj({ code: 'invalid_argument', message: `nema dokumenta ${put}` });
        else p.put(spoji(e.target.result, structuredClone(d)), put);
      };
    }),
    delete: () => posao('readwrite', p => { p.delete(put); }),
    collection: pod => kolekcija(`${put}/${pod}`),
  });

  // Samo neposredni dokumenti kolekcije (bez dubljih puteva), po id-u.
  const kolekcija = put => ({
    path: put,
    doc: id => doc(`${put}/${id}`),
    get: () => posao('readonly', (p, kraj) => {
      const docs = [];
      p.openCursor(IDBKeyRange.bound(`${put}/`, `${put}/￿`)).onsuccess = e => {
        const k = e.target.result;
        if (!k) { kraj({ docs, size: docs.length, empty: !docs.length }); return; }
        if (!k.key.slice(put.length + 1).includes('/')) docs.push(snimak(k.key, k.value));
        k.continue();
      };
    }),
  });

  return { doc, collection: kolekcija };
}

// Ista baza, ali samo u memoriji strane: za browser koji ne dozvoljava IndexedDB.
export function memorijskaBaza() {
  const docs = new Map();
  const doc = put => ({
    path: put, id: put.split('/').pop(),
    get: async () => snimak(put, docs.get(put)),
    set: async d => { docs.set(put, structuredClone(d)); },
    update: async d => {
      if (!docs.has(put)) throw { code: 'invalid_argument', message: `nema dokumenta ${put}` };
      docs.set(put, spoji(docs.get(put), structuredClone(d)));
    },
    delete: async () => { docs.delete(put); },
    collection: pod => kolekcija(`${put}/${pod}`),
  });
  const kolekcija = put => ({
    path: put,
    doc: id => doc(`${put}/${id}`),
    get: async () => {
      const lista = [...docs.keys()].filter(k => k.startsWith(`${put}/`) && !k.slice(put.length + 1).includes('/')).sort()
        .map(k => snimak(k, docs.get(k)));
      return { docs: lista, size: lista.length, empty: !lista.length };
    },
  });
  return { doc, collection: kolekcija };
}
