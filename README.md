# Fleš kartice iz PDF-a

Statički sajt (GitHub Pages) koji od OCR-ovane skripte ili knjige pravi fleš kartice za učenje.

1. Korisnik učita PDF. Tekst se čita **u browseru** (pdf.js), bez servera i bez tokena.
2. Tekst se sređuje da troši što manje tokena: uklanjaju se zaglavlja, podnožja, brojevi strana i tačkice iz sadržaja,
   spajaju se reči rastavljene crticom i pasusi preko granice strane, ligature postaju obična slova, a naslovi dobijaju
   „## “. Delovi bez gradiva (literatura, indeks, registar, sadržaj, spisak slika, o autoru…) se izbacuju i prijavljuju.
   PDF bez tekstualnog sloja (sken bez OCR-a) se odbija, uz spisak praznih strana.
3. Tekst se deli na delove od najviše ~8.000 tokena (po poglavljima kad je moguće), i za svaki deo Claude vraća
   kartice kao JSON (structured outputs). Pre slanja se vide broj tokena i procena cene. Razmišljanje modela je na
   nivou `low`, jer se plaća kao izlaz (5× skuplje od ulaza).
   Delovi se šalju jedan po jedan, sa streaming-om. Tokeni se procenjuju bez API-ja (`count_tokens` nije dozvoljen iz
   browsera): 3 znaka po tokenu za latinicu, 2 za ćirilicu, namerno na višu stranu. Posle slanja se prikaže prava potrošnja.
   Kartice se upisuju posle svakog dela u špil kakav je u browseru u tom trenutku, pa se za vreme pravljenja može učiti,
   uvoziti, menjati i brisati bez gubitka. Novi PDF učitan za to vreme ne menja posao koji je počeo.

   Batch API (upola cene) se ne može koristiti sa ovog sajta: Anthropic dozvoljava pozive iz browsera (CORS) samo za
   `/v1/messages`, a `/v1/messages/batches` i `/v1/messages/count_tokens` odbija („Disallowed CORS origin“). Za batch bi
   trebao mali posrednik (npr. Cloudflare Worker), koji ključ korisnika samo prosleđuje.
4. Učenje sa ponavljanjem u razmacima (SM-2, kao Anki): Opet / Teško / Dobro / Lako, tastatura razmak i 1–4.
   Kartica sa odgovorom „Opet“ vraća se za 10 minuta; kad drugih nema, dolazi odmah (kao Anki „learn ahead“, 20 min).
5. Špilovi se čuvaju u browseru (localStorage, `fk-spilovi`). Izvoz i uvoz CSV-a (`pitanje;odgovor`) za rezervnu kopiju
   i za Anki/Quizlet.

## Claude API ključ

Sajt nema svoj server, pa svaki korisnik unosi **svoj** Anthropic API ključ (console.anthropic.com → API Keys).
Ključ ostaje u browseru (sessionStorage, ili localStorage ako se označi „Zapamti“) i šalje se samo na
`api.anthropic.com`. Content-Security-Policy u `index.html` ne dozvoljava nijednu drugu adresu ni spoljnu skriptu.

Svi GitHub Pages sajtovi istog naloga (`tomicaz.github.io/…`) dele isti localStorage. Zato imena počinju sa `fk-`
(nema sudara sa Fakturama i ostalima), ali zapamćen ključ može da pročita i svaki drugi sajt na toj adresi. Ko to ne
želi, ne označava „Zapamti“; potpuno odvajanje traži poseban domen.
Troškove plaća vlasnik ključa. Claude pretplata (claude.ai) se ovde ne može koristiti; API se plaća posebno.

Modeli: Claude Opus 5.5 (podrazumevano), Sonnet 5.5, Haiku 5.5. Za Opus i Sonnet je uključen `fallbacks: "default"`:
ako bezbednosni filter odbije neki deo (npr. medicina, hemija), API sam ponavlja zahtev drugim modelom.

## Raspored

```
index.html          cela stranica
css/stil.css        izgled (isti font, boje, dugmad i tema kao aplikacije u repozitorijumu Fakture)
js/app.js           tok: ključ → PDF → kartice → špilovi → učenje
js/tekst.js         čitanje i sređivanje teksta iz PDF-a, provera OCR-a, podela na delove (bez DOM-a; testira se u Node-u)
js/claude.js        poziv Claude API-ja, uputstvo za kartice, JSON šema, cene, poruke o greškama na srpskom
js/ucenje.js        SM-2
js/skladiste.js     localStorage i CSV
js/tema.js          svetla/tamna tema i veličina slova (preuzeto iz Faktura)
lib/                pdf.js 3.11 (iz Faktura) i Anthropic TypeScript SDK 1.18 spakovan za browser (anthropic.min.js)
fontovi/            Atkinson Hyperlegible Next (OFL)
test/               testovi; primeri/ su PDF-ovi za testove, alati/napravi_primere.py ih pravi
```

Nema koraka izgradnje: sajt su baš ovi fajlovi.

## Testovi

Treba Node.js 20+ i Playwright sa Chromium-om (`npm install && npx playwright install chromium`).

```
npm test            sve (oko 5 s): sređivanje teksta, SM-2, CSV i ceo sajt u browseru sa lažnim Claude API-jem
npm run test:brzo   bez browsera
```

Test u browseru ne troši kredit: zahtevi ka `api.anthropic.com` se presreću i dobijaju odgovor u istom obliku kao pravi API.

## Objavljivanje na GitHub Pages

Settings → Pages → Source: *Deploy from a branch*, grana `main`, folder `/ (root)`. Sajt je tada na
`https://tomicaz.github.io/Study-Flash-Cards/`. Za privatan repozitorijum GitHub Pages traži plaćeni plan (Pro);
na besplatnom planu repozitorijum mora biti javan. Ključ korisnika nije u kodu, pa javni repozitorijum nije rizik.

## Osvežavanje Anthropic SDK-a

```
mkdir /tmp/sdk && cd /tmp/sdk && npm init -y && npm i @anthropic-ai/sdk esbuild
echo 'export { default as Anthropic } from "@anthropic-ai/sdk";' > ulaz.js
npx esbuild ulaz.js --bundle --format=esm --minify --platform=browser --outfile=<repo>/lib/anthropic.min.js
```

Posle toga `npm test`.
