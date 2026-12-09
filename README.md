# Fleš kartice iz PDF-a

Aplikacija koja od OCR-ovane skripte ili knjige pravi fleš kartice za učenje. Radi **unutar Claude-a**, kao artifakt
na claude.ai: kartice pravi Claude na nalogu onoga ko je koristi (Pro, Max, Team), bez API ključa i bez plaćanja po
tokenu.

**Aplikacija:** https://claude.ai/artifact/N6umLBzdTZfhj4DJY5Dm5S

Strana ima četiri kartice na rasklapanje, kao u Fakturama: Gradivo, Ispitna pitanja, Skripta za ispit i Špilovi.
Otvorena je jedna (na početku Špilovi, a dok njih nema Gradivo); naslov pokazuje koliko čega ima.

1. Korisnik učita PDF. Tekst se čita **u browseru** (pdf.js), bez slanja fajla bilo kome.
2. Tekst se sređuje da troši što manje: uklanjaju se zaglavlja, podnožja, brojevi strana i tačkice iz sadržaja,
   spajaju se reči rastavljene crticom i pasusi preko granice strane, ligature postaju obična slova, a naslovi dobijaju
   „## “. Delovi bez gradiva (literatura, indeks, registar, sadržaj, spisak slika, o autoru…) se izbacuju i prijavljuju.
   PDF bez tekstualnog sloja (sken bez OCR-a) se odbija, uz spisak praznih strana.
   Sređen tekst se čuva u **gradivu** (privatno, na Claude nalogu korisnika), pa se sledeći put bira sa spiska, bez PDF-a.
   Namerno nije na GitHub-u: aplikacija u Claude-u ne može da piše na GitHub, a ovaj repozitorijum je javan (knjige bi
   bile dostupne svima).
3. Bira se koja poglavlja (naslovi „## “) idu u kartice. Poglavlja istog PDF-a koja su već u nekom špilu se ne nude
   (mogu da se prikažu), a kad se špil obriše, opet se nude. Broj delova, tokeni, tekst za slanje i predlog naziva
   špila prate izbor. Uz špil se unosi predmet; uneti predmeti se pamte i nude sledeći put.
4. Izabrani tekst se deli na delove od najviše ~8.000 tokena (po poglavljima kad je moguće; procena: 3 znaka po tokenu za
   latinicu, 2 za ćirilicu). Svaki deo je jedna poruka Claude-u (mogućnost artifakta `sample`), koja vraća kartice kao
   JSON. Troši se ograničenje korišćenja korisnikovog naloga, kao poruke u četu; prvi put Claude pita korisnika da li
   dozvoljava aplikaciji da ga koristi.
   Model se bira: Claude Haiku 5.5 (podrazumevano, najbrži i najmanje troši), Sonnet 5.5 ili Opus 5.5; izbor se pamti u
   browseru. Ako izabrani model nije dostupan na nalogu, Claude odgovara modelom istog nivoa (`quick`, `default`,
   `complex`), a aplikacija to javlja (`modelApplied`).
   **Ispitna pitanja** (nije obavezno): skup pitanja se dodaje iz PDF-a, Word-a (.docx), teksta (.txt) ili slika
   (fotografija, sken; skeniran PDF se pretvara u slike). Claude izdvaja pitanja (sa slika ih i čita), korisnik ih
   proverava i ispravlja (jedno po redu) i čuva, sa nazivom i predmetom. Kad je skup izabran („Kartice iz“), kartice se
   prave samo za ta pitanja: svaki deo gradiva ide uz spisak pitanja, odgovori se uzimaju isključivo iz tog dela, dugi
   odgovori se dele na više kartica sa užim pitanjima, kartice idu redom pitanja. Uz kartice Claude vraća i ceo
   odgovor na svako pitanje (iz svakog dela gradiva koji ga pominje), koji se čuva u špilu. Za pitanja bez odgovora u
   gradivu, posle svih delova, jedan poziv traži odgovor iz Claude-ovog znanja (internet aplikaciji u Claude-u nije
   dostupan); te kartice i odgovori su označeni („nije iz gradiva, proveri“). Ako se taj korak prekine, „Dovrši“ ga
   završava. **„Pitanja i odgovori (PDF)“** izvozi sva pitanja sa celim odgovorima (A4, DejaVu Sans: latinica i
   ćirilica, broj strane, oznaka za odgovore van gradiva). Špil iz pitanja ne troši poglavlja. Bez skupa kartice se
   prave iz celog izabranog gradiva.
5. Posle svakog dela kartice i napredak („urađeno N od M delova“) su sačuvani. Ako se pravljenje prekine (ograničenje
   korišćenja, otkazivanje, zatvorena strana), napravljene kartice ostaju, a kad se kasnije izabere **isti PDF**
   (prepoznaje se po otisku teksta), dugme „Nastavi“ nastavlja od prvog neurađenog dela.
6. Učenje sa ponavljanjem u razmacima (SM-2, kao Anki): Opet / Teško / Dobro / Lako, tastatura razmak i 1–4.
   „Lako“ kao u Anki-ju: nova kartica za 4 dana, kasnije razmak × 1,3. „Teško“: razmak × 0,8.
   Kartica sa odgovorom „Opet“ vraća se za 10 minuta; kad drugih nema, dolazi odmah (kao Anki „learn ahead“, 20 min).
7. Špilovi su grupisani po predmetu i čuvaju se u bazi artifakta (`db`), u privatnom delu korisnika (`data/users/<id>/`): isti su na svakom
   uređaju, a ne vidi ih niko drugi, ni vlasnik artifakta. Izvoz u CSV (`pitanje;odgovor`, kroz `downloads`) i uvoz
   CSV-a, za rezervnu kopiju i za Anki/Quizlet.

## Skripta za ispit

Za izabran skup ispitnih pitanja i izabrano gradivo Claude pravi skriptu sa celim odgovorima. Naziv je sam „Skripta -
predmet“: predmet knjige od koje su pravljene kartice, inače predmet ispitnih pitanja (može da se promeni). Dva koraka:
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

## Deljenje

**Vlasnikovo vide svi, a ono što dodaju drugi samo oni.** Gradivo i ispitna pitanja koja doda vlasnik aplikacije
čuvaju se u `deljeno/` u bazi artifakta (pravilo baze: čita svako ko vidi aplikaciju, piše samo vlasnik). Svako ih
vidi u listama, označene „od vlasnika aplikacije“, i može od njih da pravi svoje kartice, ali ne i da ih menja ili
briše. Vlasnikovi špilovi se u `deljeno/` prepisuju kao **ogledalo bez napretka** (posle svake izmene); drugi ih vide
u „Od vlasnika aplikacije“, dodaju sebi („Dodaj sebi“, kasnije „Dodaj nove (N)“ kad vlasnik doda kartice) i uče sa
svojim napretkom. Vlasnikovo napravljeno pre ovoga prelazi u `deljeno/` samo, pri prvom otvaranju.

Vlasnik deli aplikaciju na claude.ai (Share): ljude poziva mejlom kao **Viewer** (ili deli link). Gost tada:
- ne može da menja aplikaciju;
- pravi kartice na **svom** Claude nalogu (troši svoje ograničenje korišćenja, ne vlasnikovo);
- ne sme da upisuje u bazu artifakta, pa se njegovi špilovi, napredak, gradivo i ispitna pitanja čuvaju u
  **njegovom browseru** (IndexedDB, `js/lokalna-baza.js`, isti interfejs kao baza artifakta) i ne zauzimaju vlasnikovu
  bazu. Ostaju samo na tom uređaju i browser može da ih obriše (naročito Safari na iPhone-u), pa aplikacija gostu to
  jasno kaže i nudi **rezervnu kopiju**.

Pravo upisa se određuje na početku: `user.can("data.write")`; kad platforma ne kaže (gost iz druge organizacije),
probni upis u `data/users/<id>/proba` (gost dobija `invalid_argument`). Vlasnik i Editori čuvaju u bazi artifakta.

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
                                          izvor: { pdf, poglavlja: [otisak…], otisak, delova, gotovo, gustina }
data/users/<id>/podesavanja               { predmeti: [naziv…] }
data/users/<id>/gradivo/knjige/<pdf>      { ime, sacuvano, brojStrana, usteda, upozorenje, izbaceno, delova }
data/users/<id>/gradivo/knjige/<pdf>/tekst/<n>   { tekst }   (sređen tekst, po 100.000 znakova)
data/users/<id>/ispitna/skupovi/<id>      { naziv, predmet, dodato, pitanja: [tekst…] }
izvor.pitanja (špil iz ispitnih pitanja): { naziv, lista: [tekst…], pokrivena: [broj…] }
data/users/<id>/skripte/spisak/<id>       { naziv, predmet, skup, pitanja, gradivo: [{ id, ime }], otisak, delova, gotovo,
                                            odgovoreno, van, dopunjeno, predlozi, slike, internet }  (poslednjih šest: brojevi pitanja)
…/skripte/spisak/<id>/izvodi/<n>          { beleske: [{ br, beleska }] }
…/skripte/spisak/<id>/odgovori/<br>       { ukratko, odgovor, dopuna, van, slika: { opis, pretraga, url? } | null, internet?: { tekst, izvori } }
…/skripte/spisak/<id>/slike/<br>          { podaci: data:image/jpeg…, sirina, visina }
data/users/<id>/<spilId>/kartice/<n>      { kartice: { <idKartice>: { r, pitanje, odgovor, ef, razmak, ponavljanja, sledeci } } }
```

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

## Raspored

```
index.html          cela stranica
css/stil.css        izgled (isti font, boje, dugmad i tema kao aplikacije u repozitorijumu Fakture)
js/app.js           tok: veza sa Claude-om → PDF → kartice → špilovi → učenje
js/tekst.js         čitanje i sređivanje teksta iz PDF-a, provera OCR-a, podela na delove (bez DOM-a; testira se u Node-u)
js/claude.js        modeli, uputstva (kartice, kartice iz ispitnih pitanja, izdvajanje pitanja, beleške i odgovori
                    skripte), poziv Claude-a (sample),
                    čitanje JSON-a, poruke o greškama na srpskom
js/fajlovi.js       ispitna pitanja iz fajla: tekst iz PDF/DOCX/TXT (DOCX bez biblioteke), slike i skeniran PDF kao slike
js/ucenje.js        SM-2
js/skladiste.js     baza artifakta (db) ili browser (gost), CSV, rezervna kopija
js/lokalna-baza.js  baza u browseru (IndexedDB) za goste, isti interfejs kao db
js/pdf-izvoz.js     PDF sa ispitnim pitanjima i celim odgovorima, i PDF skripte za ispit (jsPDF)
js/most.js          dopuna skripte sa interneta preko Claude četa: poruka za čet i provera nalepljenog odgovora
js/tema.js          svetla/tamna tema i veličina slova (preuzeto iz Faktura)
js/kartice.js       kartice na rasklapanje (preuzeto iz Faktura): otvorena je jedna, naslov se lepi uz vrh, na telefonu
                    se ostale slažu uz ivice ekrana
lib/                pdf.js 3.11 (iz Faktura), jsPDF 4.2.1 (MIT)
fontovi/            Atkinson Hyperlegible Next (OFL); DejaVu Sans za PDF, podskup (slobodna licenca, DejaVu-LICENSE.txt)
test/               testovi; primeri/ su PDF-ovi za testove, alati/napravi_primere.py ih pravi
```

Nema koraka izgradnje: aplikacija su baš ovi fajlovi.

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
Mogućnosti artifakta: `sample` (sa slikama), `db`, `user`, `downloads`.
