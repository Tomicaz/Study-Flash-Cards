# Fleš kartice

Aplikacija za učenje za ispit. Od knjiga i skripti u PDF-u, uz ispitna pitanja, Claude pravi **skriptu za ispit** sa
celim odgovorima (iz jedne ili više knjiga), a iz gotove skripte **fleš kartice** za učenje sa ponavljanjem u razmacima.
Radi **unutar Claude-a**, kao artifakt na claude.ai: Claude radi na nalogu onoga ko koristi aplikaciju (Pro, Max,
Team), bez API ključa i bez plaćanja po tokenu.

**Aplikacija:** https://claude.ai/artifact/N6umLBzdTZfhj4DJY5Dm5S

```
index.html          cela stranica: četiri kartice na rasklapanje (Gradivo, Ispitna pitanja, Skripta za ispit, Špilovi)
css/stil.css        izgled (isti font, boje, dugmad, razmaci i tema kao aplikacije u repozitorijumu Fakture)
js/app.js           tok: veza sa Claude-om → gradivo → ispitna pitanja → skripta → kartice iz skripte → učenje
js/tekst.js         čitanje i sređivanje teksta iz PDF-a, provera OCR-a, podela na delove (bez DOM-a; testira se u Node-u)
js/claude.js        modeli, uputstva Claude-u (beleške i odgovori skripte, kartice iz skripte, izdvajanje pitanja),
                    poziv Claude-a (sample), čitanje JSON-a, poruke o greškama na srpskom
js/fajlovi.js       fajlovi: Word (.docx i .doc) u pasuse sa naslovima, nabrajanjima i tabelama (bez biblioteke); ispitna pitanja
                    iz PDF/DOCX/TXT, slike i skeniran PDF kao slike
js/ucenje.js        ponavljanje u razmacima (SM-2, kao Anki)
js/skladiste.js     baza artifakta (db) ili browser (gost), CSV, rezervna kopija; opis baze na vrhu fajla
js/lokalna-baza.js  baza u browseru (IndexedDB) za goste, isti interfejs kao db
js/pdf-izvoz.js     PDF skripte za ispit, i PDF pitanja i odgovora za stare špilove iz ispitnih pitanja (jsPDF)
js/most.js          dopuna skripte sa interneta preko Claude četa: poruka za čet i provera nalepljenog odgovora
js/tema.js          svetla/tamna tema i veličina slova (preuzeto iz Faktura)
js/kartice.js       kartice na rasklapanje (preuzeto iz Faktura): otvorena je jedna, naslov se lepi uz vrh
lib/                pdf.js 3.11 (iz Faktura), jsPDF 4.2.1 (MIT)
fontovi/            Atkinson Hyperlegible Next (OFL); DejaVu Sans za PDF, podskup (slobodna licenca, DejaVu-LICENSE.txt)
test/               testovi; primeri/ su fajlovi za testove, alati/napravi_primere.py ih pravi
```

Nema koraka izgradnje: aplikacija su baš ovi fajlovi. Svaki fajl počinje komentarom koji kaže šta je u njemu, a
funkcije imaju komentar šta rade.

## Tok

Strana ima četiri kartice na rasklapanje, kao u Fakturama. Otvorena je jedna (na početku Gradivo, a kad ima špilova
Špilovi); naslov pokazuje koliko čega ima.

1. **Gradivo.** Korisnik učita PDF ili Word (.docx i stari .doc) knjige ili skripte, i više fajlova odjednom (redom; loš fajl ne
   zaustavlja ostale). Tekst se čita **u browseru** (pdf.js), bez slanja fajla bilo
   kome, i sređuje da troši što manje: uklanjaju se zaglavlja, podnožja, brojevi strana i tačkice iz sadržaja, spajaju
   se reči rastavljene crticom i pasusi preko granice strane, ligature postaju obična slova, a naslovi dobijaju „## “.
   Delovi bez gradiva (literatura, indeks, registar, sadržaj, spisak slika, o autoru…) se izbacuju i prijavljuju. PDF
   bez tekstualnog sloja (sken bez OCR-a) se odbija, uz spisak praznih strana. Sređen tekst se čuva u gradivu, pa se
   posle bira sa spiska, bez PDF-a („Tekst“ ga preuzima). Namerno nije na GitHub-u: ovaj repozitorijum je javan.
   Word se čita bez biblioteke (ZIP + XML): naslovi po stilu („heading 1–6“, „Title“, nivo u sadržaju) dobijaju
   „## “, nabrajanja „- “, red tabele postaje „ćelija | ćelija“, automatski sadržaj se preskače, a delovi bez gradiva
   se izbacuju kao kod PDF-a. Stari .doc (Word 97–2003) se čita bez biblioteke: „Compound File“ (FAT, mali tok),
   tabela komada (Windows-1252 ili UTF-16), stil pasusa iz PAPX stranica i tabele stilova (sti: naslovi, Title,
   sadržaj, nabrajanja), polja daju samo rezultat, tabele „ćelija | ćelija“; zaštićen lozinkom i Word 6/95 se odbijaju
   sa porukom. Word nema pouzdan broj strana, pa u spisku piše samo „Word“.
   Gradivo je u **folderima po predmetu**: predmet se upiše pre učitavanja PDF-a, a „Predmet“ kod knjige je premešta.
   Staro gradivo bez upisanog predmeta ide u folder predmeta skripte napravljene iz njega, inače u „Bez predmeta“.
   Otvoren je folder u koji je upravo učitan PDF i oni koje je korisnik otvorio; kad je folder jedan, otvoren je.
2. **Ispitna pitanja.** Skup pitanja se upisuje ili dodaje iz PDF-a, Word-a (.docx), teksta (.txt) ili slika
   (fotografija, sken; skeniran PDF se pretvara u slike). Claude izdvaja pitanja (sa slika ih i čita), korisnik ih
   proverava i ispravlja (jedno po redu) i čuva, sa nazivom i predmetom.
3. **Skripta za ispit.** Bira se skup pitanja i **jedna ili više knjiga** iz gradiva (knjige istog predmeta su unapred
   izabrane). Claude piše ceo odgovor na svako pitanje (vidi niže). Iz gotove skripte dugme **„Napravi kartice“** pravi
   špil (vidi „Kartice iz skripte“).
4. **Špilovi i učenje.** Špilovi su grupisani po predmetu. Učenje sa ponavljanjem u razmacima (SM-2, kao Anki):
   Opet / Teško / Dobro / Lako, tastatura razmak i 1–4 (vidi „Učenje preko celog ekrana“). „Lako“: nova kartica za 4 dana,
   kasnije razmak × 1,3. „Teško“: razmak × 0,8. Kartica sa odgovorom „Opet“ vraća se za 10 minuta; kad drugih nema,
   dolazi odmah (kao Anki „learn ahead“, 20 min). Izvoz u CSV (`pitanje;odgovor`) i uvoz CSV-a, za rezervnu kopiju i
   za Anki/Quizlet.

Svaka poruka Claude-u ide kroz mogućnost artifakta `sample` i troši ograničenje korišćenja korisnikovog naloga, kao
poruke u četu; prvi put Claude pita korisnika da li dozvoljava aplikaciji da ga koristi. Model se bira: Claude Haiku 5.5
(podrazumevano, najbrži i najmanje troši), Sonnet 5.5 ili Opus 5.5; izbor se pamti u browseru i važi za skripte i za
kartice. Ako izabrani model nije dostupan na nalogu, Claude odgovara modelom istog nivoa (`quick`, `default`,
`complex`), a aplikacija to javlja (`modelApplied`). Delovi teksta se mere procenom tokena (3 znaka po tokenu za
latinicu, 2 za ćirilicu).

## Učenje preko celog ekrana

Učenje izgleda kao Instagram Reels: preko celog ekrana je jedna kartica, bez dugmeta za odgovor. Prvi pokret nadole
(prevlačenje prsta nagore, točkić, dodirna tabla, strelica ↓, PageDown, razmak ili Enter) prikazuje odgovor; isto radi
i dodir (klik) na karticu. Ocena (dugme ili 1–4) čuva karticu, a kartica ostaje na ekranu sa ocenom; sledeća dolazi
tek istim pokretom nadole. Dok kartica nije ocenjena, pokret dalje samo kratko zatrese dugmad za ocenu. Pomeranje uvek staje tačno na kartici, ni zamah po dodirnoj tabli ne
preskače korak; dugačak odgovor se prvo pomera sam.

- Nagore (prevlačenje nadole, točkić, strelica ↑, PageUp) se vide ocenjene kartice, sa ocenom i kad se vraćaju; ocena
  se ne menja. Pokret nadole vraća do kartice koja se uči.
- Sledeća kartica je prva iz reda za učenje, ili „Gotovo za sada“ kad je red prazan; ta poruka se svakog minuta
  proverava, pa kartica sa „Opet“ dođe kad dospe. Escape ili „Završi učenje“ zatvaraju učenje.

## Skripta za ispit

Za izabran skup ispitnih pitanja i izabrane knjige Claude pravi skriptu sa celim odgovorima. Naziv je sam „Skripta -
predmet“: predmet knjige iz ranije skripte, inače predmet ispitnih pitanja (može da se promeni). Kad je izabrano više
knjiga, njihov tekst se spaja redom i Claude čita sve (uz imena knjiga), a predmet skripte posle prelazi na sve njih.
Dva koraka:
1. **Beleške:** gradivo se deli na delove od ~16.000 tokena; iz svakog dela Claude izdvaja beleške za pitanja na koja taj
   deo odgovara (samo iz teksta). Ako odgovor ne stane, deo se deli na pola (najviše dva puta).
2. **Odgovori:** za svako pitanje jedna poruka sa svim njegovim beleškama. Claude vraća okvir „Ukratko“ (2–4 stavke),
   ceo odgovor iz beleški (pasusi, podnaslovi `### `, nabrajanja `- `, istaknuti pojmovi `**…**`), posebno „dopunu“ iz
   svog znanja kad beleške nisu dovoljne, i ponekad predlog slike (ključna ličnost, delo, mesto). Pitanje bez beleški
   dobija ceo odgovor iz Claude-ovog znanja, označen. Predloga slika je najviše max(2, pitanja/5).

Posle svakog dela i svakog odgovora sve je sačuvano; posle prekida „Nastavi“ ide dalje bez ponovnog slanja gradiva.

**Slike:** aplikacija u Claude-u ne može da preuzme sliku sa interneta (CSP artifakta dozvoljava samo `data:` i `blob:`).
Zato Claude predloži sliku i pojam za pretragu, „Potraži“ otvara Wikimedia Commons, a korisnik sačuvanu sliku doda
jednim klikom. Slika se smanjuje u JPEG ispod ~190 KB (jedan dokument baze) i ulazi u PDF sa potpisom.

**Dopuna sa interneta (most preko četa):** Claude kog aplikacija pita nema pretragu interneta, a Claude u četu je ima.
„Dopuni sa interneta“ sastavlja poruku (pitanja, odgovori iz gradiva, tačan JSON oblik odgovora, `js/most.js`), korisnik
je nalepi u Claude čet sa uključenom pretragom, a Claude-ov odgovor nalepi nazad. Aplikacija proverava JSON (oznaka,
id skripte, brojevi pitanja, samo `https://` adrese) i dodaje dopune sa izvorima i predloge slika sa tačnom adresom.

**PDF** (`pdfSkripta` u `js/pdf-izvoz.js`): naslovna strana, sadržaj sa brojevima strana, pitanje sa brojem u oznaci,
plavi okvir „Ukratko“, slika sa potpisom, odgovor iz gradiva, zeleni okvir „Sa interneta“ sa izvorima, narandžasti
„Dopuna iz Claude-ovog znanja“; zaglavlje, podnožje „strana / ukupno“. Tekst se prvo prelama u redove, pa slaže na
strane; okvir koji pređe stranu dobija pozadinu na obe. Vlasnikove skripte vide svi kojima je podelio aplikaciju (mogu
da izvezu PDF), a tuđe samo njihov vlasnik.

## Kartice iz skripte

Kartice se prave **samo iz skripte**, ne direktno iz gradiva: Claude tada čita gotove, proverene odgovore umesto celih
knjiga, pa troši manje, a kartice idu redom ispitnih pitanja.

- Odgovori skripte se dele u grupe (najviše 8 pitanja i ~3.000 tokena po grupi); svaka grupa je jedna poruka Claude-u.
  Uz odgovor iz gradiva idu i dopuna iz Claude-ovog znanja i dopuna sa interneta, označene.
- Dugi odgovori se dele na više kartica sa užim pitanjima. Kartica iz dela odgovora koji nije iz gradiva je označena
  („nije iz gradiva, proveri“).
- Špil se zove „Kartice - predmet“ (iz „Skripta - predmet“) i pamti iz koje je skripte. Posle svake grupe sve je
  sačuvano. Posle prekida (ograničenje korišćenja, otkazivanje, zatvorena strana) „Nastavi kartice“ ide od prve
  neurađene grupe. Grupa koju Claude odbije ili vrati neispravno se preskače, a „Dopuni kartice (N)“ je kasnije ponovo
  pokušava; isto dugme pravi kartice i za pitanja na koja je skripta kasnije dobila odgovor.
- Brisanje špila usred pravljenja zaustavlja pravljenje; brisanje skripte ne briše njen špil.

Stari špilovi napravljeni direktno iz PDF-a ili iz ispitnih pitanja (pre skripti) ostaju i uče se isto, a za špil iz
ispitnih pitanja i dalje radi „Pitanja i odgovori (PDF)“. Nedovršeni stari špil se više ne nastavlja.

## Deljenje

**Vlasnikovo vide svi, a ono što dodaju drugi samo oni.** Gradivo i ispitna pitanja koja doda vlasnik aplikacije
čuvaju se u `deljeno/` u bazi artifakta (pravilo baze: čita svako ko vidi aplikaciju, piše samo vlasnik). Svako ih
vidi u listama, označene „od vlasnika aplikacije“, i može da ih koristi (iz vlasnikove skripte pravi svoje kartice i
PDF), ali ne i da ih menja ili briše. Vlasnikovi špilovi se u `deljeno/` prepisuju kao **ogledalo bez napretka** (posle svake izmene); drugi ih vide
u „Od vlasnika aplikacije“, dodaju sebi („Dodaj sebi“, kasnije „Dodaj nove (N)“ kad vlasnik doda kartice) i uče sa
svojim napretkom. Vlasnikovo napravljeno pre ovoga prelazi u `deljeno/` samo, pri prvom otvaranju.

Vlasnik deli aplikaciju na claude.ai (Share): ljude poziva mejlom kao **Viewer** (ili deli link). Gost tada:
- ne može da menja aplikaciju ni vlasnikovo gradivo, pitanja, skripte i špilove;
- pravi skripte i kartice na **svom** Claude nalogu (troši svoje ograničenje korišćenja, ne vlasnikovo);
- ne sme da upisuje u bazu artifakta, pa se njegovi špilovi, napredak, gradivo i ispitna pitanja čuvaju u
  **njegovom browseru** (IndexedDB, `js/lokalna-baza.js`, isti interfejs kao baza artifakta) i ne zauzimaju vlasnikovu
  bazu. Ostaju samo na tom uređaju i browser može da ih obriše (naročito Safari na iPhone-u), pa aplikacija gostu to
  jasno kaže i nudi **rezervnu kopiju**. Kad browser ne da IndexedDB (privatni prozor, zabranjeno čuvanje), gost i dalje
  vidi i uči vlasnikovo, a svoje drži u memoriji strane (`memorijskaBaza`), uz upozorenje da nestaje kad zatvori stranu.

Ko je pozvan kao **Editor** čuva svoje u svom delu baze artifakta (`data/users/<id>/`), pa ga ima na svakom uređaju, ali
Editor može i da objavi novu verziju aplikacije. Zato Editor samo za ljude od poverenja; za ostale Viewer.

Pravo upisa se određuje na početku probnim upisom u `data/users/<id>/proba` (ko nema pravo dobija `invalid_argument`),
ne sa `user.can("data.write")`: to pitanje govori o deljenim dokumentima, koje piše samo vlasnik.

Pravila baze (mogućnost `db`): van `data/users/` piše samo vlasnik (`deljeno/` čita svako ko vidi aplikaciju), a svako
ko sme da piše (Contributor, Editor) piše samo svoj deo:

```
{ path: "",                  read: "view", write: "owner" }
{ path: "deljeno",           read: "view", write: "owner" }
{ path: "data/users/{self}", write: "interact" }
```

**Rezervna kopija** (svi korisnici): jedan JSON sa špilovima (i napretkom), gradivom (sa tekstom), ispitnim
pitanjima, skriptama (sa beleškama, odgovorima i slikama) i predmetima. Vraćanje dodaje samo ono čega nema (po id-u). Gde preuzimanje fajlova nije dozvoljeno, kopija
ide u clipboard, a vraća se nalepljivanjem teksta.

## Zašto ne GitHub Pages sa Claude Pro nalogom

Anthropic ne dozvoljava da aplikacije van claude.ai i Claude Code-a koriste Claude pretplatu (Free, Pro, Max): to je u
uslovima korišćenja od februara 2026, a API takve pokušaje odbija. Sa GitHub Pages bi trebao API ključ koji se plaća
posebno. Unutar claude.ai artifakt sme da pita Claude-a na nalogu korisnika, pa je zato aplikacija tamo.
Otvorena bilo gde drugde (npr. `tomicaz.github.io/Study-Flash-Cards/`), strana samo upućuje na adresu u Claude-u.

## Baza

```
data/users/<id>/<spilId>                  { naziv, predmet, napravljen, izvor | null }
                                          izvor (špil iz skripte): { skripta: { id, naziv }, grupe: [{ pitanja: [br…] }],
                                                                     delova, gotovo, preskoceno: [br…] }
data/users/<id>/podesavanja               { predmeti: [naziv…] }
data/users/<id>/gradivo/knjige/<pdf>      { ime, predmet, sacuvano, brojStrana, usteda, upozorenje, izbaceno, delova }
data/users/<id>/gradivo/knjige/<pdf>/tekst/<n>   { tekst }   (sređen tekst, po 100.000 znakova)
data/users/<id>/ispitna/skupovi/<id>      { naziv, predmet, dodato, pitanja: [tekst…] }
data/users/<id>/skripte/spisak/<id>       { naziv, predmet, skup, pitanja, gradivo: [{ id, ime }], otisak, delova, gotovo,
                                            odgovoreno, van, dopunjeno, predlozi, slike, internet }  (poslednjih šest: brojevi pitanja)
…/skripte/spisak/<id>/izvodi/<n>          { beleske: [{ br, beleska }] }
…/skripte/spisak/<id>/odgovori/<br>       { ukratko, odgovor, dopuna, van, slika: { opis, pretraga, url? } | null, internet?: { tekst, izvori } }
…/skripte/spisak/<id>/slike/<br>          { podaci: data:image/jpeg…, sirina, visina }
data/users/<id>/<spilId>/kartice/<n>      { kartice: { <idKartice>: { r, br, van, pitanje, odgovor, ef, razmak, ponavljanja, sledeci } } }
```

Stari špilovi (napravljeni pre skripti) imaju `izvor.pdf` i `izvor.pitanja`; uče se isto, ali se više ne nastavljaju.
Kartice su u dokumentima po 200 (dokument sme najviše 256 KiB), a ocena kartice upisuje samo nju. Strana drži špilove
u memoriji kao jedini izvor istine i upisuje jedan upis za drugim po dokumentu, pa se pravljenje, učenje, uvoz,
izmena i brisanje ne gaze.

Deljeno (piše samo vlasnik):

```
deljeno/gradivo/knjige/<pdf>(/tekst/<n>)       vlasnikovo gradivo
deljeno/ispitna/skupovi/<id>                   vlasnikova ispitna pitanja
deljeno/skripte/spisak/<id>(/…)                vlasnikove skripte za ispit (isti oblik kao privatne)
deljeno/spilovi/spisak/<id>                    { naziv, predmet, napravljen, delova, pitanja }
deljeno/spilovi/spisak/<id>/kartice/<n>        { kartice: { <idKartice>: { r, pitanje, odgovor, br, van } } }  (bez napretka)
```

## Testovi

Treba Node.js 20+ i Playwright sa Chromium-om (`npm install && npx playwright install chromium`).

```
npm test            sve: sređivanje teksta, SM-2, CSV i cela aplikacija u browseru sa lažnim Claude okruženjem
npm run test:brzo   bez browsera
```

Test u browseru ne pita pravog Claude-a: `window.claude` (sample, db, user, downloads) je zamenjen lažnim, sa bazom
koja preživljava ponovno učitavanje strane.

## Objavljivanje

Artifakt objavljuje Claude (claude.ai ili Claude Code sa claude.ai nalogom), alatom za objavljivanje iz fajlova:
`index.html`, `css/`, `js/`, `lib/*.js` i `fontovi/*.woff2`, `fontovi/*.ttf`, na artifakt `aae325db-7e57-4791-8638-32d72dc1eef1`.
Mogućnosti artifakta: `sample` (sa slikama), `db` (sa pravilima iz „Deljenje“), `user`, `downloads`.
