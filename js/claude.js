// Pravljenje kartica preko Claude-a, na nalogu onoga ko koristi aplikaciju (Claude Pro, Max, Team…): aplikacija radi
// kao artifakt na claude.ai i pita Claude-a kroz mogućnost „sample“. Nema API ključa ni plaćanja po tokenu; troši se
// ograničenje korišćenja tog naloga, kao poruke u četu.

export const GUSTINE = {
  malo: 'Napravi samo kartice za najvažnije pojmove i zaključke: otprilike jednu karticu na 400 reči teksta.',
  srednje: 'Napravi kartice za sve važne pojmove, definicije, činjenice i odnose: otprilike jednu karticu na 200 reči teksta.',
  mnogo: 'Napravi detaljne kartice koje pokrivaju gotovo sve što bi moglo da bude na ispitu: otprilike jednu karticu na 100 reči teksta.',
};

const UPUTSTVO = `Praviš fleš kartice za učenje iz dela udžbenika ili skripte koji ti korisnik pošalje.
Tekst je dobijen iz PDF-a: naslovi počinju sa „## “, a svaki red je jedan pasus. Moguće su sitne greške OCR-a; ispravi ih u karticama.

Pravila za kartice:
- Jezik i pismo kartica su isti kao u tekstu (latinica ostaje latinica, ćirilica ćirilica).
- Jedna kartica proverava jednu stvar. Pitanje je jasno i samo za sebe, bez „prema tekstu“ ili „u ovom poglavlju“.
- Odgovor je kratak: reč, pojam, broj, formula ili najviše dve rečenice. Duže nabrajanje podeli na više kartica.
- Prednost imaju razumevanje, uzroci, posledice, poređenja i primena, a ne sitnice kao godine izdanja ili imena autora knjige.
- Koristi samo ono što piše u tekstu. Ne dodaj činjenice kojih u tekstu nema.
- Preskoči sadržaj, predgovor, spiskove literature, zahvalnice i ostale delove bez gradiva. Ako u delu nema gradiva, vrati prazan spisak.
- Formule piši običnim tekstom (npr. E = m·c², a² + b² = c²).`;

// Kad korisnik ima ispitna pitanja: kartice samo za njih, a odgovori samo iz poslatog dela gradiva.
const UPUTSTVO_PITANJA = `Praviš fleš kartice za učenje za ispit. Korisnik ti šalje spisak ispitnih pitanja koja će sigurno biti na ispitu i jedan deo udžbenika ili skripte.
Tekst je dobijen iz PDF-a: naslovi počinju sa „## “, a svaki red je jedan pasus. Moguće su sitne greške OCR-a; ispravi ih u karticama.

Pravila:
- Za svako ispitno pitanje na koje ovaj deo teksta daje odgovor, ceo ili delimičan, napravi kartice. Pitanja na koja ovaj deo ne odgovara preskoči: na njih odgovaraju drugi delovi.
- Odgovor uzimaj isključivo iz ovog teksta. Ne dodaj ništa što u tekstu ne piše, ni iz opšteg znanja.
- Ako je odgovor kratak (do dve rečenice), napravi jednu karticu sa ispitnim pitanjem kakvo jeste.
- Ako je odgovor dug, podeli ga na više kartica: svaka ima uže pitanje koje proverava jedan deo odgovora (npr. „Šta je …?“, „Koja su tri … ?“, „Zašto …?“) i kratak odgovor, a sve kartice tog pitanja zajedno pokrivaju ceo odgovor iz teksta. Uže pitanje je jasno i samo za sebe, bez „prema tekstu“.
- Uz svaku karticu navedi broj ispitnog pitanja na koje se odnosi (polje „br“).
- Za svako pitanje na koje odgovaraš napiši i ceo odgovor iz ovog teksta (polje „odgovori“): povezan tekst kakav bi se izgovorio na ispitu, sa svim što ovaj deo teksta kaže o tom pitanju, bez skraćivanja na natuknice. Pasuse odvoji praznim redom.
- Jezik i pismo kartica su isti kao u tekstu (latinica ostaje latinica, ćirilica ćirilica).
- Formule piši običnim tekstom (npr. E = m·c², a² + b² = c²).`;

export class GreskaClaude extends Error {
  constructor(poruka, { kraj = false } = {}) { super(poruka); this.kraj = kraj; }   // kraj: ne nastavlja se sa ostalim delovima
}

const FORMAT = `Odgovori samo JSON objektom, bez drugog teksta, ovog oblika:
{"kartice": [{"pitanje": "…", "odgovor": "…"}]}`;
const FORMAT_PITANJA = `Odgovori samo JSON objektom, bez drugog teksta, ovog oblika (prazni spiskovi ako ovaj deo ne odgovara ni na jedno pitanje):
{"odgovori": [{"br": 1, "odgovor": "…"}], "kartice": [{"br": 1, "pitanje": "…", "odgovor": "…"}]}`;

// Pitanja na koja gradivo nije dalo odgovor: Claude odgovara iz opšteg znanja (internet mu nije dostupan iz aplikacije).
const UPUTSTVO_DOPUNA = `Praviš fleš kartice za učenje za ispit. Za ispitna pitanja ispod korisnikovo gradivo (udžbenik ili skripta) nije dalo odgovor, pa odgovaraš iz svog znanja.
Pravila:
- Odgovor je tačan, stručan i na nivou studija, onakav kakav se očekuje na ispitu. Ne izmišljaj: ako pitanje zavisi od određenog udžbenika, profesora ili nije jasno, napiši najverovatnije tumačenje i to jednom rečenicom naglasi u odgovoru.
- Ceo odgovor (polje „odgovori“): povezan tekst kakav bi se izgovorio na ispitu, pasusi odvojeni praznim redom.
- Kartice: ako je odgovor kratak (do dve rečenice), jedna kartica sa ispitnim pitanjem; ako je dug, više kartica sa užim pitanjima koje zajedno pokrivaju ceo odgovor. Uz svaku karticu broj ispitnog pitanja (polje „br“).
- Jezik i pismo isti kao u pitanju (latinica ostaje latinica, ćirilica ćirilica). Formule običnim tekstom.
Odgovori samo JSON objektom, bez drugog teksta:
{"odgovori": [{"br": 1, "odgovor": "…"}], "kartice": [{"br": 1, "pitanje": "…", "odgovor": "…"}]}`;

const tekstDela = (deo, izvor) => `Izvor: ${izvor}${deo.naslov ? `\nPoglavlje: ${deo.naslov}` : ''}

<tekst>
${deo.tekst}
</tekst>`;

// pitanja: spisak ispitnih pitanja, ili null za kartice iz celog teksta.
export const prompt = ({ gustina, deo, izvor, pitanja }) => pitanja?.length
  ? `${UPUTSTVO_PITANJA}

${FORMAT_PITANJA}

<ispitna_pitanja>
${pitanja.map((p, i) => `${i + 1}. ${p}`).join('\n')}
</ispitna_pitanja>

${tekstDela(deo, izvor)}`
  : `${UPUTSTVO}

${GUSTINE[gustina] || GUSTINE.srednje}

${FORMAT}

${tekstDela(deo, izvor)}`;

// Modeli koje korisnik bira. Nivo (tier) je rezerva: ako izabrani model nije dostupan na nalogu, Claude odgovara modelom
// tog nivoa, bez greške. Haiku je podrazumevani: najbrži i najmanje troši ograničenje korišćenja.
export const MODELI = [
  { id: 'claude-haiku-5-5', nivo: 'quick', ime: 'Claude Haiku 5.5', opis: 'najbrži, najmanje troši' },
  { id: 'claude-sonnet-5-5', nivo: 'default', ime: 'Claude Sonnet 5.5', opis: 'bolje kartice' },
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

// Jedan deo teksta → { kartice: [{ pitanje, odgovor, br? }], odgovori: [{ br, odgovor }], izabraniModel }. Sa ispitnim
// pitanjima kartice i celi odgovori nose broj pitanja (br, od 1); oni sa brojem van spiska se odbacuju.
export async function karticeZaDeo(sample, { modelId, gustina, deo, izvor, pitanja, signal }) {
  const { json, izabraniModel } = await pitaj(sample, prompt({ gustina, deo, izvor, pitanja }), { modelId, signal });
  return { ...procitajKartice(json, pitanja?.length || 0), izabraniModel };
}

// Ispitna pitanja bez odgovora u gradivu ([{ br, tekst }]) → odgovori iz Claude-ovog znanja, u istom obliku.
export async function dopuniOdgovore(sample, { modelId, pitanja, brojPitanja, signal }) {
  const spisak = pitanja.map(p => `${p.br}. ${p.tekst}`).join('\n');
  const upit = `${UPUTSTVO_DOPUNA}\n\n<ispitna_pitanja_bez_odgovora>\n${spisak}\n</ispitna_pitanja_bez_odgovora>`;
  const { json, izabraniModel } = await pitaj(sample, upit, { modelId, signal });
  const dozvoljeni = new Set(pitanja.map(p => p.br));
  const rez = procitajKartice(json, brojPitanja);
  return {
    kartice: rez.kartice.filter(k => dozvoljeni.has(k.br)),
    odgovori: rez.odgovori.filter(o => dozvoljeni.has(o.br)),
    izabraniModel,
  };
}

// JSON odgovora → kartice (i celi odgovori kad ima ispitnih pitanja: brojPitanja > 0).
function procitajKartice(json, brojPitanja) {
  const kartice = Array.isArray(json) ? json : json?.kartice;
  if (!Array.isArray(kartice)) throw new GreskaClaude('Claude je vratio neispravan odgovor za ovaj deo. Deo je preskočen.');
  const brOk = br => Number.isInteger(br) && br >= 1 && br <= brojPitanja;
  return {
    kartice: kartice
      .filter(k => k && typeof k.pitanje === 'string' && typeof k.odgovor === 'string' && k.pitanje.trim() && k.odgovor.trim())
      .map(k => brojPitanja ? { pitanje: k.pitanje.trim(), odgovor: k.odgovor.trim(), br: Number(k.br) } : { pitanje: k.pitanje.trim(), odgovor: k.odgovor.trim() })
      .filter(k => !brojPitanja || brOk(k.br)),
    odgovori: !brojPitanja || !Array.isArray(json?.odgovori) ? [] : json.odgovori
      .filter(o => o && typeof o.odgovor === 'string' && o.odgovor.trim() && brOk(Number(o.br)))
      .map(o => ({ br: Number(o.br), odgovor: o.odgovor.trim() })),
  };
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
