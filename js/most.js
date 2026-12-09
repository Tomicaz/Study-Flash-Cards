// Dopuna skripte sa interneta preko običnog Claude četa. Aplikacija u Claude-u ne može na internet (ni Claude koga
// ona pita), a Claude u četu može da pretražuje. Zato aplikacija sastavi poruku za čet, korisnik je nalepi u čet sa
// uključenom pretragom, a odgovor (JSON) nalepi nazad; aplikacija ga proveri i spoji u skriptu.
import { izJsona } from './claude.js';

export const OZNAKA_DOPUNE = 'skripta-dopuna';
const NAJVISE_ZNAKOVA_ODGOVORA = 2500;   // po pitanju u poruci, da poruka ostane razumne dužine

// Skripta i njeni odgovori → tekst poruke za Claude čet.
export function porukaZaCet(sk, odgovori, slika) {
  const pitanja = sk.pitanja.map((p, i) => {
    const o = odgovori[i + 1];
    const stanje = !o ? 'Odgovor još nije napisan.'
      : o.van ? 'U gradivu NEMA odgovora (napisan je samo iz opšteg znanja, bez izvora). Napiši ceo odgovor iz pouzdanih izvora.'
      : `Odgovor iz gradiva:\n${o.odgovor.length > NAJVISE_ZNAKOVA_ODGOVORA ? o.odgovor.slice(0, NAJVISE_ZNAKOVA_ODGOVORA) + ' […]' : o.odgovor}`;
    return `<pitanje br="${i + 1}">\n${p}\n\n${stanje}\n</pitanje>`;
  }).join('\n\n');
  return `Pomozi mi da dopunim skriptu za ispit${sk.predmet ? ` iz predmeta „${sk.predmet}“` : ''}. Ispod su ispitna pitanja i ono što je već napisano iz mog gradiva.

Za svako pitanje pretraži internet (enciklopedije, univerzitetski i stručni izvori; Vikipedija samo kao polazište) i napiši DOPUNU: samo ono što u odgovoru iz gradiva nedostaje za potpun odgovor na ispitu, ili što treba ispraviti. Ne ponavljaj ono što već piše. Ako je odgovor iz gradiva potpun, to pitanje izostavi. Gde u gradivu nema odgovora, napiši ceo odgovor.
- Svaka dopuna ima izvore koje si stvarno koristio (naslov i adresa).
- Jezik i pismo isti kao u pitanju. Pasusi odvojeni praznim redom; nabrajanje „- “ na početku reda; najvažnije pojmove istakni ovako: **pojam**.
- Slike: za najviše ${slika} ${slika === 1 ? 'pitanje' : 'pitanja'} u celoj skripti predloži po jednu sliku sa Wikimedia Commons koja pomaže da se odgovor zapamti (npr. portret ključne ličnosti ili autora). Daj adresu stranice slike (https://commons.wikimedia.org/wiki/File:…) i kratak potpis.

Na kraju odgovori JEDNIM JSON blokom (\`\`\`json … \`\`\`), tačno ovog oblika, jer ga kopiram nazad u aplikaciju:
{"oznaka": "${OZNAKA_DOPUNE}", "skripta": "${sk.id}", "dopune": [{"br": 1, "tekst": "…", "izvori": [{"naslov": "…", "url": "https://…"}]}], "slike": [{"br": 1, "url": "https://commons.wikimedia.org/wiki/File:…", "opis": "…"}]}

${pitanja}`;
}

const adresa = v => typeof v === 'string' && /^https:\/\/\S+$/.test(v.trim()) ? v.trim() : '';
const tekst = v => typeof v === 'string' ? v.trim() : '';

// Nalepljen odgovor iz četa → { dopune: [{ br, tekst, izvori }], slike: [{ br, url, opis }] }. Greška sa porukom za korisnika.
export function procitajDopunu(nalepljeno, sk) {
  const json = izJsona(nalepljeno || '');
  if (!json || json.oznaka !== OZNAKA_DOPUNE) throw new Error('U nalepljenom tekstu nema dopune za skriptu. Kopiraj ceo Claude-ov odgovor, zajedno sa JSON blokom na kraju.');
  if (json.skripta && json.skripta !== sk.id) throw new Error('Ova dopuna je za drugu skriptu.');
  const br = b => Number.isInteger(Number(b)) && Number(b) >= 1 && Number(b) <= sk.pitanja.length ? Number(b) : 0;
  const dopune = (Array.isArray(json.dopune) ? json.dopune : []).map(d => ({
    br: br(d?.br), tekst: tekst(d?.tekst),
    izvori: (Array.isArray(d?.izvori) ? d.izvori : []).map(i => ({ naslov: tekst(i?.naslov), url: adresa(i?.url) })).filter(i => i.url).slice(0, 8),
  })).filter(d => d.br && d.tekst);
  const slike = (Array.isArray(json.slike) ? json.slike : []).map(s => ({ br: br(s?.br), url: adresa(s?.url), opis: tekst(s?.opis) }))
    .filter(s => s.br && s.url);
  if (!dopune.length && !slike.length) throw new Error('Dopuna je prazna: Claude nije dodao ništa ni za jedno pitanje.');
  return { dopune, slike };
}
