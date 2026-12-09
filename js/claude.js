// Pravljenje kartica preko Claude API-ja, direktno iz browsera, ključem korisnika.
// Ključ ide samo ka api.anthropic.com; sajt nema svoj server.
import { Anthropic } from '../lib/anthropic.min.js';

// Cene u dolarima za milion tokena (ulaz, izlaz), sa platform.claude.com, decembar 2026.
export const MODELI = [
  { id: 'claude-opus-5-5', naziv: 'Claude Opus 5.5: najbolje kartice', ulaz: 4, izlaz: 20, rezerva: true },
  { id: 'claude-sonnet-5-5', naziv: 'Claude Sonnet 5.5: upola jeftiniji', ulaz: 2, izlaz: 10, rezerva: true },
  { id: 'claude-haiku-5-5', naziv: 'Claude Haiku 5.5: najjeftiniji, slabije kartice', ulaz: 0.1, izlaz: 0.5, rezerva: false },
];
export const model = id => MODELI.find(m => m.id === id) || MODELI[0];

export const GUSTINE = {
  malo: 'Napravi samo kartice za najvažnije pojmove i zaključke: otprilike jednu karticu na 400 reči teksta.',
  srednje: 'Napravi kartice za sve važne pojmove, definicije, činjenice i odnose: otprilike jednu karticu na 200 reči teksta.',
  mnogo: 'Napravi detaljne kartice koje pokrivaju gotovo sve što bi moglo da bude na ispitu: otprilike jednu karticu na 100 reči teksta.',
};

const SISTEM = `Praviš fleš kartice za učenje iz dela udžbenika ili skripte koji ti korisnik pošalje.
Tekst je dobijen iz PDF-a: naslovi počinju sa „## “, a svaki red je jedan pasus. Moguće su sitne greške OCR-a; ispravi ih u karticama.

Pravila za kartice:
- Jezik i pismo kartica su isti kao u tekstu (latinica ostaje latinica, ćirilica ćirilica).
- Jedna kartica proverava jednu stvar. Pitanje je jasno i samo za sebe, bez „prema tekstu“ ili „u ovom poglavlju“.
- Odgovor je kratak: reč, pojam, broj, formula ili najviše dve rečenice. Duže nabrajanje podeli na više kartica.
- Prednost imaju razumevanje, uzroci, posledice, poređenja i primena, a ne sitnice kao godine izdanja ili imena autora knjige.
- Koristi samo ono što piše u tekstu. Ne dodaj činjenice kojih u tekstu nema.
- Preskoči sadržaj, predgovor, spiskove literature, zahvalnice i ostale delove bez gradiva. Ako u delu nema gradiva, vrati prazan spisak.
- Formule piši običnim tekstom (npr. E = m·c², a² + b² = c²).`;

const SEMA = {
  type: 'object',
  properties: {
    kartice: {
      type: 'array',
      items: {
        type: 'object',
        properties: { pitanje: { type: 'string' }, odgovor: { type: 'string' } },
        required: ['pitanje', 'odgovor'],
        additionalProperties: false,
      },
    },
  },
  required: ['kartice'],
  additionalProperties: false,
};

export class GreskaClaude extends Error {
  constructor(poruka, { kraj = false } = {}) { super(poruka); this.kraj = kraj; }   // kraj: nema smisla nastaviti sa ostalim delovima
}

export function klijent(kljuc) {
  return new Anthropic({ apiKey: kljuc, dangerouslyAllowBrowser: true, maxRetries: 3 });
}

function zahtevZaDeo(m, { gustina, deo, izvor }) {
  const sadrzaj = `Izvor: ${izvor}${deo.naslov ? `\nPoglavlje: ${deo.naslov}` : ''}\n${GUSTINE[gustina] || GUSTINE.srednje}\n\n<tekst>\n${deo.tekst}\n</tekst>`;
  return {
    model: m.id,
    max_tokens: 32000,
    system: SISTEM,
    messages: [{ role: 'user', content: sadrzaj }],
    // Razmišljanje se plaća kao izlaz (5× skuplje od ulaza). Za kartice iz gotovog teksta dovoljno je „low“.
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SEMA } },
  };
}

// Poruka Claude-a → kartice; greška (GreskaClaude) ako je odbijena, prekinuta ili neispravna.
function karticeIzPoruke(poruka) {
  const potrosnja = { ulaz: poruka.usage?.input_tokens || 0, izlaz: poruka.usage?.output_tokens || 0 };
  if (poruka.stop_reason === 'refusal') throw Object.assign(new GreskaClaude('Claude je odbio ovaj deo teksta (bezbednosni filter). Deo je preskočen.'), { potrosnja });
  if (poruka.stop_reason === 'max_tokens') throw Object.assign(new GreskaClaude('Odgovor za ovaj deo je bio predugačak i prekinut je. Deo je preskočen; probajte manju gustinu.'), { potrosnja });
  const tekst = poruka.content.filter(b => b.type === 'text').map(b => b.text).join('');
  let kartice;
  try { kartice = JSON.parse(tekst).kartice; } catch { throw Object.assign(new GreskaClaude('Claude je vratio neispravan odgovor za ovaj deo. Deo je preskočen.'), { potrosnja }); }
  return {
    kartice: (kartice || []).filter(k => k && typeof k.pitanje === 'string' && typeof k.odgovor === 'string' && k.pitanje.trim() && k.odgovor.trim())
      .map(k => ({ pitanje: k.pitanje.trim(), odgovor: k.odgovor.trim() })),
    potrosnja,
  };
}

// Odmah: jedan deo teksta → spisak kartica { pitanje, odgovor } i potrošnja { ulaz, izlaz } u tokenima.
export async function karticeZaDeo(api, { modelId, gustina, deo, izvor, signal }) {
  const m = model(modelId);
  const zahtev = zahtevZaDeo(m, { gustina, deo, izvor });
  let poruka;
  try {
    // Opus i Sonnet: ako bezbednosni filter odbije deo (npr. medicina, hemija), API sam ponavlja zahtev drugim modelom.
    const tok = m.rezerva
      ? api.beta.messages.stream({ ...zahtev, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, { signal })
      : api.messages.stream(zahtev, { signal });
    poruka = await tok.finalMessage();
  } catch (e) {
    throw prevedi(e);
  }
  return karticeIzPoruke(poruka);
}

// ---------- Batch: upola cene, rezultat za nekoliko minuta do nekoliko sati (najviše 24 h) ----------
// Batch ne prima `fallbacks`, pa deo koji bezbednosni filter odbije ostaje preskočen.

export async function posaljiBatch(api, { modelId, gustina, delovi, izvor }) {
  const m = model(modelId);
  try {
    return await api.messages.batches.create({
      requests: delovi.map((deo, i) => ({ custom_id: `deo-${i}`, params: zahtevZaDeo(m, { gustina, deo, izvor }) })),
    });
  } catch (e) { throw prevedi(e); }
}

export async function stanjeBatcha(api, id) {
  try { return await api.messages.batches.retrieve(id); } catch (e) { throw prevedi(e); }
}

export async function otkaziBatch(api, id) {
  try { return await api.messages.batches.cancel(id); } catch (e) { throw prevedi(e); }
}

// Rezultati završenog batch-a, po redu delova: { kartice, potrosnja, preskoceni: ['deo 3: …'] }.
export async function rezultatiBatcha(api, id) {
  const poDelu = [];
  const potrosnja = { ulaz: 0, izlaz: 0 };
  const preskoceni = [];
  try {
    for await (const r of await api.messages.batches.results(id)) {
      const i = Number(r.custom_id.replace('deo-', ''));
      if (r.result.type === 'succeeded') {
        try {
          const rez = karticeIzPoruke(r.result.message);
          poDelu[i] = rez.kartice;
          potrosnja.ulaz += rez.potrosnja.ulaz; potrosnja.izlaz += rez.potrosnja.izlaz;
        } catch (e) {
          if (e.potrosnja) { potrosnja.ulaz += e.potrosnja.ulaz; potrosnja.izlaz += e.potrosnja.izlaz; }
          preskoceni.push(`deo ${i + 1}: ${e.message}`);
        }
      } else {
        const zasto = { errored: `greška (${r.result.error?.error?.message || r.result.error?.type || 'nepoznata'})`, canceled: 'otkazan', expired: 'isteklo vreme (24 h)' }[r.result.type] || r.result.type;
        preskoceni.push(`deo ${i + 1}: ${zasto}.`);
      }
    }
  } catch (e) { throw prevedi(e); }
  return { kartice: poDelu.flat().filter(Boolean), potrosnja, preskoceni };
}

function prevedi(e) {
  if (e instanceof Anthropic.APIUserAbortError || e?.name === 'AbortError') return new GreskaClaude('Otkazano.', { kraj: true });
  if (e instanceof Anthropic.AuthenticationError) return new GreskaClaude('API ključ nije ispravan. Proverite ga na console.anthropic.com.', { kraj: true });
  if (e instanceof Anthropic.PermissionDeniedError) return new GreskaClaude('Ovaj API ključ nema pristup izabranom modelu.', { kraj: true });
  if (e instanceof Anthropic.RateLimitError) return new GreskaClaude('Previše zahteva za ovaj ključ ili nema dovoljno kredita. Sačekajte malo ili dopunite kredit.', { kraj: true });
  if (e instanceof Anthropic.BadRequestError) {
    const kredit = /credit|billing/i.test(e.message);
    return new GreskaClaude(kredit ? 'Na nalogu nema dovoljno kredita (console.anthropic.com → Billing).' : `Claude API je odbio zahtev: ${e.message}`, { kraj: kredit });
  }
  if (e instanceof Anthropic.APIConnectionError) return new GreskaClaude('Nema veze sa Claude API-jem. Proverite internet.', { kraj: true });
  if (e instanceof Anthropic.APIError) return new GreskaClaude(`Greška Claude API-ja (${e.status ?? '?'}): ${e.message}`);
  return new GreskaClaude(String(e?.message || e));
}

// Procena cene u dolarima: ceo tekst + uputstva na ulazu, a kartice na izlazu.
// Batch je upola cene (popust 0,5).
export const BATCH_POPUST = 0.5;
export function procenaCene(modelId, tokenaTeksta, brojDelova, popust = 1) {
  const m = model(modelId);
  const ulaz = tokenaTeksta + brojDelova * 500;
  const izlaz = Math.round(tokenaTeksta * 0.3);   // kartice + razmišljanje na nivou „low“
  return (ulaz * m.ulaz + izlaz * m.izlaz) / 1e6 * popust;
}
export const cena = (modelId, { ulaz, izlaz }, popust = 1) => (ulaz * model(modelId).ulaz + izlaz * model(modelId).izlaz) / 1e6 * popust;
