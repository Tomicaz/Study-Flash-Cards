// Sve što aplikacija traži od Claude-a (skripta za ispit, kartice iz skripte, izdvajanje ispitnih pitanja), na nalogu
// onoga ko koristi aplikaciju (Claude Pro, Max, Team…): aplikacija radi kao artifakt na claude.ai i pita Claude-a kroz
// mogućnost „sample“. Nema API ključa ni plaćanja po tokenu; troši se ograničenje korišćenja tog naloga, kao poruke u četu.

export class GreskaClaude extends Error {
  constructor(poruka, { kraj = false } = {}) { super(poruka); this.kraj = kraj; }   // kraj: ne nastavlja se sa ostalim delovima
}

const tekstDela = (deo, izvor) => `Izvor: ${izvor}${deo.naslov ? `\nPoglavlje: ${deo.naslov}` : ''}

<tekst>
${deo.tekst}
</tekst>`;

// Modeli koje korisnik bira. Nivo (tier) je rezerva: ako izabrani model nije dostupan na nalogu, Claude odgovara modelom
// tog nivoa, bez greške. Haiku je podrazumevani: najbrži i najmanje troši ograničenje korišćenja.
export const MODELI = [
  { id: 'claude-haiku-5-5', nivo: 'quick', ime: 'Claude Haiku 5.5', opis: 'najbrži, najmanje troši' },
  { id: 'claude-sonnet-5-5', nivo: 'default', ime: 'Claude Sonnet 5.5', opis: 'bolje' },
  { id: 'claude-opus-5-5', nivo: 'complex', ime: 'Claude Opus 5.5', opis: 'najbolje, najviše troši' },
];
export const model = id => MODELI.find(m => m.id === id) || MODELI[0];

// Jedan poziv Claude-a → { json, izabraniModel: da li je odgovorio baš izabrani model }.
// Koristi se sample, a ne sample.json, jer samo sample javlja koji model je odgovorio (modelApplied).
async function pitaj(sample, tekst, { modelId, signal, slike }) {
  const m = model(modelId);
  let rez;
  try {
    rez = await sample(tekst, { signal, model: m.id, modelTier: m.nivo, ...(slike?.length ? { images: slike } : {}) });
  } catch (e) {
    throw prevedi(e);
  }
  return { json: rez.truncated ? null : izJsona(rez.text), izabraniModel: rez.modelApplied === m.id, skraceno: !!rez.truncated };
}

// ---------- Skripta za ispit ----------
// Dva koraka: (1) iz svakog dela gradiva beleške za svako pitanje na koje taj deo odgovara; (2) za svako pitanje ceo,
// uređen odgovor iz svih njegovih beleški. Šta gradivo ne pokriva, Claude dopisuje iz svog znanja, odvojeno i označeno.

const UPUTSTVO_IZVOD = `Pripremaš skriptu za ispit. Korisnik ti šalje spisak ispitnih pitanja i jedan deo udžbenika ili skripte.
Tekst je dobijen iz PDF-a: naslovi počinju sa „## “, a svaki red je jedan pasus. Moguće su sitne greške OCR-a; ispravi ih.

Za svako ispitno pitanje na koje ovaj deo teksta daje odgovor, ceo ili delimičan, izdvoj beleške: sve što ovaj deo kaže, a važno je za potpun odgovor na ispitu (pojmovi i definicije, tvrdnje i argumenti, uzroci i posledice, podele i nabrajanja, imena, godine, primeri, formule).
- Samo ono što piše u ovom tekstu, ništa iz svog znanja.
- Beleške su sažete, ali potpune: izostavi samo ponavljanja i opšta mesta, nijednu činjenicu.
- Pitanja na koja ovaj deo ne odgovara preskoči: na njih odgovaraju drugi delovi.
- Jezik i pismo isti kao u tekstu (latinica ostaje latinica, ćirilica ćirilica).
Odgovori samo JSON objektom, bez drugog teksta (prazan spisak ako ovaj deo ne odgovara ni na jedno pitanje):
{"beleske": [{"br": 1, "beleska": "…"}]}`;

// Jedan deo gradiva → { beleske: [{ br, beleska }], izabraniModel }. Ako odgovor ne stane (skraćen), deo se deli na
// dve polovine (najviše dva puta), pa se beleške spajaju.
export async function izvodZaDeo(sample, { modelId, deo, izvor, pitanja, signal }, dubina = 0) {
  const upit = `${UPUTSTVO_IZVOD}

<ispitna_pitanja>
${pitanja.map((p, i) => `${i + 1}. ${p}`).join('\n')}
</ispitna_pitanja>

${tekstDela(deo, izvor)}`;
  const { json, izabraniModel, skraceno } = await pitaj(sample, upit, { modelId, signal });
  const redovi = deo.tekst.split('\n');
  if (skraceno && dubina < 2 && redovi.length > 1) {
    const pola = Math.ceil(redovi.length / 2);
    const delovi = [redovi.slice(0, pola), redovi.slice(pola)].map(r => ({ ...deo, tekst: r.join('\n') }));
    const [a, b] = [await izvodZaDeo(sample, { modelId, deo: delovi[0], izvor, pitanja, signal }, dubina + 1),
      await izvodZaDeo(sample, { modelId, deo: delovi[1], izvor, pitanja, signal }, dubina + 1)];
    return { beleske: [...a.beleske, ...b.beleske], izabraniModel: a.izabraniModel && b.izabraniModel };
  }
  const lista = Array.isArray(json) ? json : json?.beleske;
  if (!Array.isArray(lista)) throw new GreskaClaude('Claude je vratio neispravan odgovor za ovaj deo. Deo je preskočen.');
  return {
    beleske: lista.filter(b => b && typeof b.beleska === 'string' && b.beleska.trim() && Number.isInteger(Number(b.br))
      && Number(b.br) >= 1 && Number(b.br) <= pitanja.length).map(b => ({ br: Number(b.br), beleska: b.beleska.trim() })),
    izabraniModel,
  };
}

const UPUTSTVO_ODGOVOR = `Pišeš skriptu za ispit: ceo, uređen odgovor na jedno ispitno pitanje, na nivou studija.`;
const IZ_GRADIVA = `Dobijaš pitanje i beleške iz korisnikovog gradiva (udžbenika ili skripte).
- Osnova odgovora su beleške: sve važno iz njih ulazi u polje „odgovor“, istim značenjem i terminima kao u gradivu. U „odgovor“ ne stavljaj ništa što nije iz beleški.
- Ako beleške nisu dovoljne za potpun odgovor kakav se očekuje na ispitu, ono što nedostaje napiši iz svog znanja u polje „dopuna“ (povezan tekst, isti oblik). Ako su dovoljne, „dopuna“ je prazna.`;
const BEZ_GRADIVA = `Korisnikovo gradivo (udžbenik ili skripta) ne govori o ovom pitanju, pa ceo odgovor pišeš iz svog znanja, u polje „odgovor“; „dopuna“ je prazna. Ako pitanje zavisi od određenog udžbenika ili profesora, napiši najverovatnije tumačenje i to jednom rečenicom naglasi.`;
const PRAVILA_ODGOVORA = `Pravila:
- Ne izmišljaj. Činjenicu u koju nisi siguran izostavi.
- Odgovor počinje suštinom (jedan do dva pasusa), pa sledi razrada.
- Oblik polja „odgovor“ i „dopuna“: pasusi odvojeni praznim redom; podnaslov (samo u dužem odgovoru) u svom redu, počinje sa „### “; nabrajanje: svaka stavka u svom redu, počinje sa „- “; najvažnije pojmove i imena istakni ovako: **pojam** (umereno, najviše nekoliko u pasusu). Bez drugih oznaka: bez tabela, #, _ i rednih brojeva sa tačkom na početku reda.
- „ukratko“: 2 do 4 kratke stavke sa suštinom odgovora, za brzo ponavljanje pred ispit.
- Dužina: koliko pitanje traži; obično 150 do 600 reči, nikad više od 900.
- Jezik i pismo isti kao u pitanju (latinica ostaje latinica, ćirilica ćirilica). Formule običnim tekstom (npr. E = m·c²).
- „slika“: predlog jedne slike koja pomaže da se odgovor zapamti, i to samo kad je u odgovoru ključna ličnost (autor, naučnik, istorijska ličnost) ili delo, mesto ili predmet čiji izgled zaista pomaže. Za definicije i apstraktne pojmove: null. Oblik: {"opis": "potpis ispod slike, npr. Rene Dekart (1596–1650)", "pretraga": "naziv za pretragu slike, kao u Vikipediji na engleskom, npr. René Descartes"}.`;
const FORMAT_ODGOVORA = `Odgovori samo JSON objektom, bez drugog teksta:
{"ukratko": ["…"], "odgovor": "…", "dopuna": "", "slika": null}`;

// Jedno pitanje i njegove beleške (prazno: gradivo ga ne pokriva) → { ukratko, odgovor, dopuna, slika, van, izabraniModel }.
// van: ceo odgovor je iz Claude-ovog znanja. slikaDozvoljena: da li u skripti ima još mesta za predlog slike.
export async function napisiOdgovor(sample, { modelId, pitanje, beleske, slikaDozvoljena, signal }) {
  const van = !beleske.length;
  const upit = `${UPUTSTVO_ODGOVOR}
${van ? BEZ_GRADIVA : IZ_GRADIVA}

${PRAVILA_ODGOVORA}
${slikaDozvoljena ? '- Slike su retke: u celoj skripti ih je malo, pa predloži sliku samo ako je zaista vredna.' : '- „slika“ mora da bude null: skripta već ima dovoljno slika.'}

${FORMAT_ODGOVORA}

<pitanje>
${pitanje}
</pitanje>${van ? '' : `

<beleske_iz_gradiva>
${beleske.join('\n\n')}
</beleske_iz_gradiva>`}`;
  const { json, izabraniModel, skraceno } = await pitaj(sample, upit, { modelId, signal });
  if (skraceno) throw new GreskaClaude('Odgovor je bio predugačak i prekinut je. Pitanje je preskočeno.');
  const tekst = v => typeof v === 'string' ? v.trim() : '';
  if (!tekst(json?.odgovor)) throw new GreskaClaude('Claude je vratio neispravan odgovor. Pitanje je preskočeno.');
  const s = json.slika;
  return {
    ukratko: (Array.isArray(json.ukratko) ? json.ukratko : []).map(tekst).filter(Boolean).slice(0, 5),
    odgovor: tekst(json.odgovor),
    dopuna: van ? '' : tekst(json.dopuna),
    slika: slikaDozvoljena && s && tekst(s.opis) && tekst(s.pretraga) ? { opis: tekst(s.opis), pretraga: tekst(s.pretraga) } : null,
    van, izabraniModel,
  };
}

// ---------- Kartice iz skripte ----------
// Kartice se prave samo iz gotove skripte: iz celih odgovora, ne iz knjige. Dug odgovor postaje više kartica sa užim
// pitanjima. Kartica iz dela odgovora koji nije iz gradiva (dopuna iz Claude-ovog znanja, sa interneta) je označena.

const UPUTSTVO_KARTICE = `Praviš fleš kartice za učenje za ispit iz skripte: za svako ispitno pitanje dobijaš njegov ceo odgovor.
Pravila:
- Kartice zajedno pokrivaju sve što je u odgovoru važno za ispit.
- Ako je odgovor kratak (do dve rečenice), napravi jednu karticu sa ispitnim pitanjem kakvo jeste.
- Ako je odgovor dug, podeli ga na više kartica: svaka ima uže pitanje koje proverava jedan deo odgovora (npr. „Šta je …?“, „Koja su tri …?“, „Zašto …?“) i kratak odgovor (pojam, broj, formula ili najviše dve rečenice). Uže pitanje je jasno i samo za sebe, bez „prema skripti“.
- Koristi samo ono što piše u odgovoru, ništa iz svog znanja.
- Uz svaku karticu navedi broj ispitnog pitanja (polje „br“). Kartica iz dela <dopuna> ili <sa_interneta> ima "van": true, ostale "van": false.
- Jezik i pismo kartica isti kao u odgovoru (latinica ostaje latinica, ćirilica ćirilica). Formule običnim tekstom (npr. E = m·c²).
Odgovori samo JSON objektom, bez drugog teksta:
{"kartice": [{"br": 1, "pitanje": "…", "odgovor": "…", "van": false}]}`;

// Odgovor iz skripte kao tekst za Claude-a; delovi koji nisu iz gradiva su u svojim oznakama.
const tekstOdgovora = odg => [
  odg.van ? `<dopuna>\n${odg.odgovor}\n</dopuna>` : odg.odgovor,
  odg.dopuna && `<dopuna>\n${odg.dopuna}\n</dopuna>`,
  odg.internet?.tekst && `<sa_interneta>\n${odg.internet.tekst}\n</sa_interneta>`,
].filter(Boolean).join('\n\n');

// Pitanja sa odgovorima iz skripte ([{ br, pitanje, odgovor }]) → { kartice: [{ br, pitanje, odgovor, van }], izabraniModel }.
// Kartice sa brojem pitanja koje nije poslato se odbacuju.
export async function karticeIzSkripte(sample, { modelId, stavke, signal }) {
  const upit = `${UPUTSTVO_KARTICE}

${stavke.map(s => `<pitanje br="${s.br}">\n${s.pitanje}\n</pitanje>\n<odgovor br="${s.br}">\n${tekstOdgovora(s.odgovor)}\n</odgovor>`).join('\n\n')}`;
  const { json, izabraniModel } = await pitaj(sample, upit, { modelId, signal });
  const lista = Array.isArray(json) ? json : json?.kartice;
  if (!Array.isArray(lista)) throw new GreskaClaude('Claude je vratio neispravan odgovor za ovaj deo. Deo je preskočen.');
  const poslata = new Set(stavke.map(s => s.br));
  const tekst = v => typeof v === 'string' ? v.trim() : '';
  return {
    kartice: lista.filter(k => k && tekst(k.pitanje) && tekst(k.odgovor) && poslata.has(Number(k.br)))
      .map(k => ({ br: Number(k.br), pitanje: tekst(k.pitanje), odgovor: tekst(k.odgovor), van: k.van === true })),
    izabraniModel,
  };
}

const UPUTSTVO_IZVLACENJE = `Korisnik ti šalje ispitna pitanja: tekst iz fajla, slike (fotografije ili skenove), ili oboje.
Izvuci spisak pitanja.
- Svako pitanje prepiši tačno kako je napisano, istim jezikom i pismom. Ispravi samo očigledne greške prepoznavanja slova.
- Bez rednog broja ili oznake na početku (1., 1), a), •…).
- Ako pitanje ima podpitanja (a, b, c…), ostaju u istom pitanju, u jednom redu.
- Naslove, uputstva, bodove, imena i ostalo što nije pitanje izostavi.
- Ako nema nijednog pitanja, vrati prazan spisak.
Odgovori samo JSON objektom, bez drugog teksta: {"pitanja": ["…", "…"]}`;

// Tekst i/ili slike → spisak ispitnih pitanja (stringovi).
export async function izvuciPitanja(sample, { modelId, tekst, slike, signal }) {
  const upit = `${UPUTSTVO_IZVLACENJE}${tekst?.trim() ? `\n\n<tekst_iz_fajla>\n${tekst.trim()}\n</tekst_iz_fajla>` : ''}${slike?.length ? `\n\nPriloženo slika: ${slike.length}.` : ''}`;
  const { json } = await pitaj(sample, upit, { modelId, signal, slike });
  const pitanja = Array.isArray(json) ? json : json?.pitanja;
  if (!Array.isArray(pitanja)) throw new GreskaClaude('Claude nije vratio spisak pitanja. Pokušaj ponovo.');
  return pitanja.filter(p => typeof p === 'string' && p.trim()).map(p => p.trim().replace(/\s+/g, ' '));
}

// JSON iz odgovora: ceo odgovor, ili sadržaj bloka ```, ili tekst od prve { do poslednje }. Inače null.
export function izJsona(tekst) {
  const blok = tekst.match(/```(?:json)?\s*([\s\S]*?)```/);
  for (const kandidat of [tekst, blok?.[1], tekst.slice(tekst.indexOf('{'), tekst.lastIndexOf('}') + 1)]) {
    try { if (kandidat?.trim()) return JSON.parse(kandidat); } catch { /* sledeći */ }
  }
  return null;
}

// Greška mogućnosti „sample“ ({ code, message }) → poruka na srpskom.
function prevedi(e) {
  switch (e?.code) {
    case 'cancelled': return new GreskaClaude('Otkazano.', { kraj: true });
    case 'rate_limited': return new GreskaClaude(e.reason === 'usage_limit'
      ? 'Dostignuto je ograničenje korišćenja Claude-a na tvom nalogu.'
      : 'Claude trenutno prima previše zahteva.', { kraj: true });
    case 'not_granted': return new GreskaClaude('Aplikaciji nije dozvoljeno da koristi Claude-a. Dozvola se daje pri prvom pravljenju kartica.', { kraj: true });
    case 'session_expired': return new GreskaClaude('Sesija je istekla. Prijavi se ponovo na claude.ai.', { kraj: true });
    case 'sampling_disabled': return new GreskaClaude('Claude nije dostupan za ovaj nalog.', { kraj: true });
    case 'images_unavailable': return new GreskaClaude('Slike ne mogu da se pošalju Claude-u u ovom prikazu. Otvori aplikaciju na claude.ai.', { kraj: true });
    case 'image_rejected': return new GreskaClaude('Claude ne može da pročita ovu sliku (vrsta ili veličina). Probaj JPG ili PNG.', { kraj: true });
    case 'refused': return new GreskaClaude('Claude je odbio ovaj deo teksta. Deo je preskočen.');
    case 'invalid_json': return new GreskaClaude('Claude je vratio neispravan odgovor za ovaj deo. Deo je preskočen.');
    case 'empty_completion': return new GreskaClaude('Claude nije vratio ništa za ovaj deo. Deo je preskočen.');
    case 'prompt_too_large': return new GreskaClaude('Ovaj deo je predugačak za Claude-a. Deo je preskočen.');
    case 'upstream_error': return new GreskaClaude('Veza sa Claude-om je prekinuta.', { kraj: true });
    default: return new GreskaClaude(`Claude nije dostupan (${e?.code || e?.message || e}).`, { kraj: true });
  }
}
