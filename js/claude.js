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

export class GreskaClaude extends Error {
  constructor(poruka, { kraj = false } = {}) { super(poruka); this.kraj = kraj; }   // kraj: ne nastavlja se sa ostalim delovima
}

const FORMAT = `Odgovori samo JSON objektom, bez drugog teksta, ovog oblika:
{"kartice": [{"pitanje": "…", "odgovor": "…"}]}`;

export const prompt = ({ gustina, deo, izvor }) => `${UPUTSTVO}

${GUSTINE[gustina] || GUSTINE.srednje}

${FORMAT}

Izvor: ${izvor}${deo.naslov ? `\nPoglavlje: ${deo.naslov}` : ''}

<tekst>
${deo.tekst}
</tekst>`;

// Modeli koje korisnik bira. Nivo (tier) je rezerva: ako izabrani model nije dostupan na nalogu, Claude odgovara modelom
// tog nivoa, bez greške. Haiku je podrazumevani: najbrži i najmanje troši ograničenje korišćenja.
export const MODELI = [
  { id: 'claude-haiku-5-5', nivo: 'quick', ime: 'Claude Haiku 5.5', opis: 'najbrži, najmanje troši' },
  { id: 'claude-sonnet-5-5', nivo: 'default', ime: 'Claude Sonnet 5.5', opis: 'bolje kartice' },
  { id: 'claude-opus-5-5', nivo: 'complex', ime: 'Claude Opus 5.5', opis: 'najbolje, najviše troši' },
];
export const model = id => MODELI.find(m => m.id === id) || MODELI[0];

// Jedan deo teksta → { kartice: [{ pitanje, odgovor }], izabraniModel: da li je odgovorio baš izabrani model }.
// Koristi se sample, a ne sample.json, jer samo sample javlja koji model je odgovorio (modelApplied).
export async function karticeZaDeo(sample, { modelId, gustina, deo, izvor, signal }) {
  const m = model(modelId);
  let rez;
  try {
    rez = await sample(prompt({ gustina, deo, izvor }), { signal, model: m.id, modelTier: m.nivo });
  } catch (e) {
    throw prevedi(e);
  }
  const odgovor = rez.truncated ? null : izJsona(rez.text);
  const kartice = Array.isArray(odgovor) ? odgovor : odgovor?.kartice;
  if (!Array.isArray(kartice)) throw new GreskaClaude('Claude je vratio neispravan odgovor za ovaj deo. Deo je preskočen.');
  return {
    kartice: kartice
      .filter(k => k && typeof k.pitanje === 'string' && typeof k.odgovor === 'string' && k.pitanje.trim() && k.odgovor.trim())
      .map(k => ({ pitanje: k.pitanje.trim(), odgovor: k.odgovor.trim() })),
    izabraniModel: rez.modelApplied === m.id,
  };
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
    case 'refused': return new GreskaClaude('Claude je odbio ovaj deo teksta. Deo je preskočen.');
    case 'invalid_json': return new GreskaClaude('Claude je vratio neispravan odgovor za ovaj deo. Deo je preskočen.');
    case 'empty_completion': return new GreskaClaude('Claude nije vratio ništa za ovaj deo. Deo je preskočen.');
    case 'prompt_too_large': return new GreskaClaude('Ovaj deo je predugačak za Claude-a. Deo je preskočen.');
    case 'upstream_error': return new GreskaClaude('Veza sa Claude-om je prekinuta.', { kraj: true });
    default: return new GreskaClaude(`Claude nije dostupan (${e?.code || e?.message || e}).`, { kraj: true });
  }
}
