// Preuzeto iz repozitorijuma Fakture (aplikacije/zajednicko/kartice.js), bez izmena. Ovde su kartice na rasklapanje
// Gradivo, Ispitna pitanja, Skripta za ispit i Špilovi.

// Kartice na rasklapanje: Izdate, Primljene i Plaćene fakture, Baza firmi i (na telefonu) Nova faktura u Fakturama,
// Obrađene fakture u Repru. Otvorena je najviše jedna: dodir na naslov je otvara (ostale se zatvore) ili zatvara.
//
// Dok kartice miruju, sve radi CSS (position: sticky), bez JavaScript-a pri skrolovanju:
// - naslov otvorene kartice, red sa pretragom i zaglavlje kolona stoje uz vrh ekrana dok se lista skroluje;
// - zatvorene kartice iznad otvorene stoje složene uz vrh ekrana, one ispod nje uz dno (slozi());
// - isto i naslov sa pretragom kartice „Dostupne stavke“ u Repru (.panel.lepljiva).
// Ovaj fajl meri visine za CSS, stavlja klase (složene kartice, zalepljen naslov) i animira otvaranje i zatvaranje.


// ---------- Visine za CSS ----------

// Red sa pretragom stoji odmah ispod naslova, pa mu treba visina naslova (na telefonu naslov ume da pređe u dva reda).
// Isto i zaglavlju kolona u „Dostupnim stavkama“ (ispod naslova sa pretragom). offsetHeight je bez uvećanja (zoom), kao
// i CSS vrednosti.
const visinaNaslova = new ResizeObserver(stavke => {
  for (const s of stavke) s.target.parentElement.style.setProperty('--naslov-visina', s.target.offsetHeight + 'px');
  osveziZum();
  slozi();   // visina naslova (uvećana slova, dva reda) menja i raspored složenih kartica
});
for (const naslov of document.querySelectorAll('details.panel > summary, .panel.lepljiva > header')) visinaNaslova.observe(naslov, { box: 'border-box' });
// Zaglavlje kolona liste stoji ispod naslova i reda sa pretragom, pa mu treba i visina tog reda.
const visinaPretrage = new ResizeObserver(stavke => {
  for (const s of stavke) s.target.parentElement.style.setProperty('--pretraga-visina', s.target.offsetHeight + 'px');
});
for (const red of document.querySelectorAll('details.panel > .pretraga-red')) visinaPretrage.observe(red, { box: 'border-box' });

// Uvećanje slova (CSS zoom na body): položaji na ekranu (getBoundingClientRect, skrol) su u pikselima ekrana, a CSS
// vrednosti i transform unutar strane u CSS pikselima, koje zoom uvećava. Pamti se, da se u animaciji ne čita stil.
let zum = 1;
const osveziZum = () => { zum = parseFloat(getComputedStyle(document.body).zoom) || 1; };
osveziZum();

const naslovKartice = k => k.querySelector(':scope > summary');
// Kartica čiji se naslov vidi (u Fakturama na računaru „Nova faktura“ nema naslov i uvek je otvorena; Baze firmi na
// telefonu nema).
const naslovVidljiv = k => naslovKartice(k).offsetParent !== null;
const kartice = () => [...document.querySelectorAll('details.panel')].filter(naslovVidljiv);


// ---------- Zalepljen naslov ----------

// Naslov je „zalepljen“ kad se odvojio od vrha svoje kartice (kartica je otišla gore, naslov je ostao na vrhu ekrana).
// Tada CSS boji sve iznad njega bojom strane (senka naviše). Vrh kartice je ispod njenog gornjeg okvira (traka, clientTop).
// Ovo je samo klasa; položaji su CSS (sticky), pa ništa ne zavisi od toga koliko brzo JavaScript prati skrol.
let zakazano = false;
function proveriZalepljene() {
  zakazano = false;
  for (const kartica of document.querySelectorAll('details.panel[open], .panel.lepljiva, details.panel.zalepljen')) {
    const otvorena = !(kartica instanceof HTMLDetailsElement) || kartica.open;   // .panel.lepljiva (Dostupne stavke u Repru) je uvek otvorena
    const naslov = kartica.querySelector(':scope > summary, :scope > header');
    const zalepljen = otvorena && naslov.getBoundingClientRect().top - kartica.getBoundingClientRect().top - kartica.clientTop * zum > 1;
    if (kartica.classList.contains('zalepljen') !== zalepljen) kartica.classList.toggle('zalepljen', zalepljen);
  }
}
const zakazi = () => { if (!zakazano) { zakazano = true; requestAnimationFrame(proveriZalepljene); } };
addEventListener('scroll', zakazi, { passive: true });
addEventListener('resize', () => { osveziZum(); slozi(); zakazi(); });


// ---------- Složene kartice ----------

// Samo na telefonu (na računaru kartice ostaju na svom mestu, radi preglednosti).
// Dok je jedna kartica otvorena, ostale zatvorene stoje uz ivice ekrana (CSS sticky) sa istim razmakom kao inače: one
// iznad otvorene uz vrh, one ispod uz dno. Naslov otvorene kartice se lepi ispod gornjih (--vrh-kartice). Ne učestvuju
// kartice sa data-ne-slaze („Nova faktura“) ni one čiji se naslov ne vidi.
// Razmake (da lista koja klizi ispod ne proviruje) i donju ivicu otvorene kartice iznad donjih složenih kartica crtaju
// elementi unutar samih složenih kartica (.popuna), pa se pomeraju zajedno sa njima, bez JavaScript-a pri skrolovanju.
// Kad kartice stoje na svom mestu, popune leže u razmacima koji su ionako u boji strane, a donja ivica tačno preko prave.
let otisakSlaganja = '';
const TELEFON = matchMedia('(max-width: 760px)');

function popuna(kartica, vrsta) {
  const el = document.createElement('div');
  el.className = 'popuna ' + vrsta;
  if (vrsta === 'ivica') { el.classList.add('usna'); el.append(document.createElement('div')); }
  naslovKartice(kartica).append(el);
}

function slozi() {
  if (animacija) return;   // za vreme animacije klase ostaju kakve će biti na kraju (snimljene na početku animacije)
  // Telefon: dok je neka kartica otvorena, na ekranu su samo kartice (CSS sklanja zaglavlje strane iznad vrha strane).
  document.body.classList.toggle('kartica-otvorena', TELEFON.matches && kartice().some(k => k.open));
  const ucestvuju = [...document.querySelectorAll('details.panel:not([data-ne-slaze])')].filter(naslovVidljiv);
  const otvorena = TELEFON.matches ? ucestvuju.find(k => k.open) || null : null;
  const i = ucestvuju.indexOf(otvorena);
  const gore = otvorena ? ucestvuju.slice(0, i) : [], dole = otvorena ? ucestvuju.slice(i + 1) : [];
  const razmak = otvorena ? parseFloat(getComputedStyle(otvorena.parentElement).rowGap) || 16 : 0;
  const visine = [...gore, ...dole].map(k => k.offsetHeight);
  // Isto stanje kao prošli put (ResizeObserver zove često): ništa se ne menja.
  const otisak = [otvorena && otvorena.id, gore.map(k => k.id), dole.map(k => k.id), visine, razmak].join('|');
  if (otisak === otisakSlaganja) return;
  otisakSlaganja = otisak;
  for (const k of document.querySelectorAll('details.panel')) {
    k.classList.remove('slozena-gore', 'slozena-dole');
    k.style.removeProperty('--slaganje');
    k.style.removeProperty('--vrh-kartice');
    k.style.removeProperty('--dno-slaganja');
    for (const el of k.querySelectorAll(':scope > summary > .popuna')) el.remove();
  }
  if (!otvorena) return;
  document.documentElement.style.setProperty('--razmak-kartica', razmak + 'px');
  let vrh = 0;
  for (const k of gore) {
    k.classList.add('slozena-gore');
    k.style.setProperty('--slaganje', vrh + 'px');
    popuna(k, 'ispod');
    vrh += k.offsetHeight + razmak;
  }
  otvorena.style.setProperty('--vrh-kartice', vrh + 'px');
  let dno = 0;
  for (const k of [...dole].reverse()) {
    k.classList.add('slozena-dole');
    k.style.setProperty('--slaganje', dno + 'px');
    popuna(k, 'iznad-dole');
    dno += k.offsetHeight + razmak;
  }
  if (dole.length) popuna(dole[0], 'ivica');   // donja ivica otvorene kartice, iznad prve donje
  otvorena.style.setProperty('--dno-slaganja', dno + 'px');   // otvorena kartica je bar do donjih (CSS min-height)
}


// ---------- Otvaranje i zatvaranje ----------
//
// Animacija ide od slike strane pre promene do slike posle nje. Obe se snime odmah, u istom koraku, dok se ekran ne
// crta: početak (kako je sada) i kraj (kartice otvorene i zatvorene, složene, strana skrolovana gde treba). Zatim se u
// svakom frejmu, po istoj krivoj:
// - strana skroluje od početnog do krajnjeg skrola;
// - svaki blok strane (kartica, poruka ispod nje, „Nova faktura“) pomera pravom linijom od svog mesta na ekranu na
//   početku do mesta na kraju;
// - sadržaj kartice koja se otvara izvlači iz njenog naslova (klizi nadole ispod naslova), a sadržaj kartice koja se
//   zatvara uvlači nazad u naslov. Ispod ivice do koje se sadržaj vidi je zavesa u boji strane, sa donjom ivicom kartice
//   na vrhu (zaobljeni uglovi i linija), pa kartica sve vreme izgleda kao cela kartica koja raste ili se smanjuje.
// Skrol i svi pomaci se postavljaju u istom frejmu (JavaScript), pa se ništa ne razilazi.
// Za to vreme ništa nije zalepljeno (CSS .u-pokretu) i raspored se ne menja: kartica koja se zatvara ostaje otvorena, a
// svaki blok transform pomeri sa mesta gde ga raspored stavlja na mesto gde treba da bude u tom trenutku. Na kraju se
// kartica stvarno zatvori, i strana tada izgleda tačno kao snimljeni kraj.
// Svaki blok je iznad blokova pre sebe, a zavesa kartice odmah iznad nje: sve što je na strani posle kartice prelazi
// preko njene zavese, a ništa ne prelazi preko kartice pre sebe.
// Blok koji je ceo van ekrana na početku ili na kraju (npr. „Nova faktura“ ispod duge liste, zaglavlje strane iznad
// liste skrolovane duboko) kreće, odnosno završava, odmah uz ivicu ekrana, do svog suseda, a ne sa svog pravog mesta
// daleko od ekrana: tako ulazi na ekran i izlazi sa njega zajedno sa susedom (poredjaj()). Blok koji se ne vidi ni na
// početku ni na kraju se za to vreme ne crta.

const BEZ_POKRETA = matchMedia('(prefers-reduced-motion: reduce)');
const TRAJANJE = 500;
// Kriva kao kod iPhone-a (brz polazak, dugo i meko usporavanje): cubic-bezier(0.32, 0.72, 0, 1).
const TACKE = [0.32, 0.72, 0, 1];
function kriva(t) {
  const [x1, y1, x2, y2] = TACKE;
  const b = (u, a, c) => 3 * (1 - u) * (1 - u) * u * a + 3 * (1 - u) * u * u * c + u * u * u;
  let od = 0, ka = 1, u = t;
  for (let i = 0; i < 24; i++) { u = (od + ka) / 2; if (b(u, x1, x2) < t) od = u; else ka = u; }   // x(u) = t
  return b(u, y1, y2);
}
const USNA = 7;   // visina donje ivice kartice na vrhu zavese, CSS px (kao .usna)

let animacija = null;   // animacija koja traje (dodir na naslov za to vreme čeka njen kraj)
// Otvorena ili zatvorena, kako je karticu postavio ovaj kod: toggle za te promene se preskače (vidi spoljnaPromena).
const poznato = new WeakMap();
function postavi(kartica, otvorena) {
  poznato.set(kartica, otvorena);
  if (kartica.open !== otvorena) kartica.open = otvorena;
}

// Blokovi strane koji se vide, odozgo nadole: ono što je iznad roditelja kartica (zaglavlje strane), pa deca roditelja
// (kartice, poruke ispod njih, delovi forme) po redu na ekranu: CSS order („Nova faktura“ je na telefonu poslednja,
// iako je u HTML-u prva), pa redosled u HTML-u. Ono što ne stoji u toku strane (fixed, absolute) se ne računa, osim
// zaglavlja strane, koje je absolute iznad vrha strane dok je kartica otvorena (body.kartica-otvorena).
function blokovi(roditelj) {
  const uToku = el => el.getClientRects().length > 0 && !/^(fixed|absolute)$/.test(getComputedStyle(el).position);
  const iznad = [];
  for (let el = roditelj.previousElementSibling; el; el = el.previousElementSibling) {
    if (el.getClientRects().length > 0 && getComputedStyle(el).position !== 'fixed') iznad.unshift(el);
  }
  return [...iznad, ...[...roditelj.children].filter(uToku)
    .map((el, i) => [parseFloat(getComputedStyle(el).order) || 0, i, el])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, , el]) => el)];
}

// Gde je koji blok na ekranu (px ekrana): vrh i ivica (dokle se vidi). Za otvorenu karticu: vrh je vrh njenog naslova
// (naslov može biti zalepljen, a kartica daleko iznad ekrana), ivica je dno kartice, ali ne niže od složene kartice ispod
// nje (tu njenu donju ivicu crta popuna) ni od dna ekrana (tada su zaobljeni uglovi ispod ekrana); skrolovano: koliko je
// sadržaja otišlo iznad dna naslova.
function snimi(bl, razmak) {
  const g = bl.map(el => {
    const r = el.getBoundingClientRect();
    if (!(el.matches('details.panel[open]') && naslovVidljiv(el))) return { vrh: r.top, ivica: r.bottom };
    const n = naslovKartice(el).getBoundingClientRect();
    return { vrh: n.top, dnoNaslova: n.bottom, dno: r.bottom, skrolovano: n.top - r.top };
  });
  g.forEach((b, i) => {
    if (b.dno === undefined) return;
    b.ivica = Math.min(b.dno, innerHeight + USNA * zum);
    for (const p of g.slice(i + 1)) if (p.vrh < b.dno) b.ivica = Math.min(b.ivica, p.vrh - razmak);
    b.ivica = Math.max(b.ivica, b.dnoNaslova);
  });
  return g;
}

// Blok koji je ceo van ekrana stoji odmah uz ivicu ekrana, do svog suseda, umesto na svom mestu daleko od ekrana: blokovi
// posle prve kartice koja se menja, celi ispod ekrana, odmah ispod onoga što je iznad njih (ili odmah ispod ekrana), a
// blokovi pre nje, celi iznad ekrana, odmah iznad onoga što je ispod njih (npr. zaglavlje strane kad se zatvara kartica
// skrolovana duboko u listu: ulazi na ekran zajedno sa karticama, a ne kasnije, sa svog mesta daleko gore).
function poredjaj(g, prvi, razmak) {
  let dole = -Infinity;
  for (let i = prvi; i < g.length; i++) {
    const b = g[i];
    if (i > prvi && b.vrh >= innerHeight) pomeri(b, Math.min(b.vrh, Math.max(innerHeight, dole + razmak)));
    dole = Math.max(dole, b.ivica);
  }
  let gore = Infinity;
  for (let i = prvi; i >= 0; i--) {
    const b = g[i], h = b.ivica - b.vrh;
    if (i < prvi && b.ivica <= 0) pomeri(b, Math.max(b.vrh, Math.min(-h, gore - razmak - h)));
    gore = Math.min(gore, b.vrh);
  }
}
function pomeri(b, vrh) { b.ivica += vrh - b.vrh; b.vrh = vrh; }

// Krajnji skrol: kartica koja se otvara ima naslov na vrhu ekrana, ispod složenih kartica (koliko ispod vrha kaže CSS
// promenljiva, pa je to scroll-margin). Kad se samo zatvara: na telefonu se strana vraća na vrh (vidi se i zaglavlje,
// koje je dok je kartica otvorena bilo sklonjeno), a na računaru naslov ostaje gde je bio. Pregledač pazi na kraj strane.
function krajnjiSkrol(otvara, zatvara, vrhNaslova) {
  if (otvara) {
    otvara.style.scrollMarginTop = 'calc(var(--lepljenje) + var(--vrh-kartice, 0px))';
    otvara.scrollIntoView({ block: 'start' });
    otvara.style.removeProperty('scroll-margin-top');
  } else scrollTo(0, TELEFON.matches ? 0 : scrollY + zatvara.getBoundingClientRect().top - vrhNaslova);
  return scrollY;
}

// Dodir na naslov: otvorena kartica se zatvara; zatvorena se otvara, a otvorene se zatvaraju.
function prebaci(kartica) {
  if (kartica.open) animiraj(null, [kartica]);
  else animiraj(kartica, kartice().filter(k => k.open));
}

function animiraj(otvara, zatvara) {
  const menjaju = otvara ? [otvara, ...zatvara] : zatvara;
  const roditelj = menjaju[0].parentElement;
  const bl = blokovi(roditelj);
  const razmak = (parseFloat(getComputedStyle(roditelj).rowGap) || 0) * zum;

  // Početak: strana kakva je sada. Pamte se i zalepljeni red sa pretragom i zaglavlje kolona kartice koja se zatvara.
  const s0 = scrollY, pocetak = snimi(bl, razmak);
  const lepljivi = zatvara.flatMap(k => [...k.querySelectorAll(':scope > .pretraga-red, th')])
    .filter(el => el.getClientRects().length).map(el => ({ el, vrh: el.getBoundingClientRect().top }));

  // Kraj: kartice otvorene i zatvorene, složene, strana skrolovana gde treba.
  for (const k of zatvara) postavi(k, false);
  if (otvara) postavi(otvara, true);
  slozi();
  const s1 = krajnjiSkrol(otvara, zatvara[0], otvara ? 0 : pocetak[bl.indexOf(zatvara[0])].vrh);
  const kraj = snimi(bl, razmak);
  if (BEZ_POKRETA.matches) return proveriZalepljene();

  // Za vreme animacije: kartice koje se zatvaraju su još otvorene, ništa nije zalepljeno, strana je na početnom skrolu.
  const a = animacija = { s0, s1, otvara, zatvara, roditelj, lepljivi, pokretni: [], sadrzaji: [], zavese: [], spolja: new Set() };
  for (const k of zatvara) postavi(k, true);
  roditelj.classList.add('u-pokretu');
  scrollTo(0, s0);

  // Svaki blok ide od svog vrha na početku do vrha na kraju. Blok iznad kartica koje se menjaju, koji samo ide sa
  // stranom (ni na početku ni na kraju nije zalepljen), ostaje kakav je.
  const prvi = Math.min(...menjaju.map(k => bl.indexOf(k)));
  poredjaj(pocetak, prvi, razmak);
  poredjaj(kraj, prvi, razmak);
  const naEkranu = g => g.ivica > 0 && g.vrh < innerHeight;
  const sad = bl.map(el => el.getBoundingClientRect().top);   // gde ga raspored stavlja, na početnom skrolu
  bl.forEach((el, i) => {
    const p = pocetak[i], kr = kraj[i];
    if (i < prvi && Math.abs(p.vrh - sad[i]) < 0.01 && Math.abs(kr.vrh - (sad[i] - (s1 - s0))) < 0.01) return;
    Object.assign(el.style, { position: 'relative', zIndex: 10 + 2 * i, willChange: 'transform' });
    if (!menjaju.includes(el) && !naEkranu(p) && !naEkranu(kr)) el.style.visibility = 'hidden';
    a.pokretni.push({ el, od: p.vrh, ka: kr.vrh, T: 0 });
  });

  // Kartica koja se otvara ili zatvara: sadržaj klizi ispod naslova tako da uz ivicu stoji uvek isti red sadržaja
  // (sidro): poslednji red koji će se videti kad se kartica otvori, odnosno onaj koji se sada vidi uz ivicu.
  // Zavesa ide sa ivicom; usna na njenom vrhu je donja ivica kartice.
  for (const k of menjaju) {
    const i = bl.indexOf(k), p = pocetak[i], kr = kraj[i];
    const visina = naslovKartice(k).getBoundingClientRect().height;   // naslov otvorene kartice
    const redUzIvicu = g => g.ivica - g.vrh - visina + (g.skrolovano || 0);   // od početka sadržaja
    a.sadrzaji.push({ od: p, ka: kr, visina, sidro: k === otvara ? redUzIvicu(kr) : redUzIvicu(p),
      deca: [...k.children].filter(el => el !== naslovKartice(k)) });
    k.classList.add('menja-se');
    const zavesa = document.createElement('div');
    zavesa.className = 'zavesa-kartice';
    zavesa.innerHTML = '<div class="usna"><div></div></div>';
    Object.assign(zavesa.style, { left: k.offsetLeft + 'px', width: k.offsetWidth + 'px', height: innerHeight / zum + 2 * USNA + 'px', zIndex: 11 + 2 * i, willChange: 'transform' });
    roditelj.append(zavesa);
    a.zavese.push(zavesa);
    a.pokretni.push({ el: zavesa, od: p.ivica - USNA * zum, ka: kr.ivica - USNA * zum, T: 0 });
  }
  for (const s of a.sadrzaji) for (const el of s.deca) el.style.willChange = 'transform';

  // Prvi frejm odmah (pre nego što se ekran nacrta), pa zalepljeni redovi kartice koja se zatvara ostanu gde su bili:
  // pomere se za koliko su bili zalepljeni i dalje idu sa sadržajem.
  frejm(a, 0);
  const pomaci = lepljivi.map(({ el, vrh }) => vrh - el.getBoundingClientRect().top);
  lepljivi.forEach(({ el }, i) => el.style.setProperty('top', pomaci[i] / zum + 'px', 'important'));

  // Prst ne skroluje stranu dok traje animacija (skrol vodi animacija).
  addEventListener('touchmove', bezSkrola, { passive: false });
  addEventListener('wheel', bezSkrola, { passive: false });
  // Vreme teče od frejma posle prvog: prvi ume da traje duže (crta se sadržaj kartice koja se otvara), pa bi pokret
  // inače krenuo skokom.
  let t0 = null;
  const dalje = vreme => {
    if (t0 === null) t0 = vreme - 1000 / 60;
    const t = Math.min(1, (vreme - t0) / TRAJANJE);
    if (t < 1) { frejm(a, kriva(t)); requestAnimationFrame(dalje); }
    else zavrsi(a);
  };
  requestAnimationFrame(dalje);
}
const bezSkrola = e => e.preventDefault();

// Jedan frejm animacije; k ide od 0 do 1 (po krivoj). Prvo skrol, pa se pročita gde raspored stavlja svaki blok (bez
// našeg pomaka T), pa se svaki pomeri tamo gde treba da bude; sadržaj kartica se pomera unutar njih.
function frejm(a, k) {
  const izmedju = (od, ka) => od + (ka - od) * k;
  scrollTo(0, izmedju(a.s0, a.s1));
  const tu = a.pokretni.map(p => p.el.getBoundingClientRect().top - p.T);
  a.pokretni.forEach((p, i) => {
    p.T = izmedju(p.od, p.ka) - tu[i];
    p.el.style.transform = `translateY(${p.T / zum}px)`;
  });
  for (const s of a.sadrzaji) {
    const vidljivo = izmedju(s.od.ivica, s.ka.ivica) - izmedju(s.od.vrh, s.ka.vrh) - s.visina;   // koliko se sadržaja vidi ispod naslova
    for (const el of s.deca) el.style.transform = `translateY(${(vidljivo - s.sidro) / zum}px)`;
  }
}

// Kraj animacije: kartice se stvarno zatvore, sve se vrati u mirno stanje (CSS), strana na krajnjem skrolu.
function zavrsi(a) {
  removeEventListener('touchmove', bezSkrola);
  removeEventListener('wheel', bezSkrola);
  for (const k of a.zatvara) postavi(k, false);
  a.roditelj.classList.remove('u-pokretu');
  for (const { el } of a.pokretni) for (const s of ['transform', 'position', 'z-index', 'will-change', 'visibility']) el.style.removeProperty(s);
  for (const s of a.sadrzaji) for (const el of s.deca) { el.style.removeProperty('transform'); el.style.removeProperty('will-change'); }
  for (const k of [a.otvara, ...a.zatvara]) if (k) k.classList.remove('menja-se');
  for (const { el } of a.lepljivi) el.style.removeProperty('top');
  for (const z of a.zavese) z.remove();
  animacija = null;
  slozi();
  scrollTo(0, a.s1);
  proveriZalepljene();
  for (const k of a.spolja) spoljnaPromena(k);   // aplikacija je otvorila ili zatvorila karticu dok je animacija trajala
  if (a.sledeci) return prebaci(a.sledeci);
  if (a.otvara && a.otvara.open) dotera(a.otvara);
}

// Lista u kartici ume da stigne tek posle otvaranja (sa servera), pa strana tada nije bila dovoljno duga da naslov dođe
// do vrha. Dok sadržaj raste (najviše 3 s) i dok korisnik sam ne skroluje, naslov se glatko dovede do vrha.
function dotera(kartica) {
  const naslov = naslovKartice(kartica);
  let skrol = scrollY;
  const posmatrac = new ResizeObserver(() => {
    if (!kartica.open || animacija || Math.abs(scrollY - skrol) > 1) return posmatrac.disconnect();   // korisnik je skrolovao
    naslov.scrollIntoView({ block: 'start', behavior: 'smooth' });
    setTimeout(() => { skrol = scrollY; }, 400);
  });
  posmatrac.observe(kartica);
  setTimeout(() => posmatrac.disconnect(), 3000);
}

document.addEventListener('click', e => {
  const naslov = e.target.closest('details.panel > summary');
  if (!naslov) return;
  e.preventDefault();
  if (e.target.closest('button')) return;   // dugme u naslovu (npr. „Osveži iz eFaktura“) radi svoje, kartica se ne otvara
  if (animacija) animacija.sledeci = naslov.parentElement;   // dodir dok animacija traje: izvrši se kad se završi
  else prebaci(naslov.parentElement);
});

// Kartica koju otvori ili zatvori aplikacija (ne dodir na naslov), npr. „Nova faktura“ kad se faktura menja: bez
// animacije. Otvorena zatvara ostale i dolazi na vrh ekrana; zatvorena, ako je naslov bio zalepljen, vraća stranu na
// naslov. (toggle ne putuje naviše kroz stranu, pa se hvata na putu nadole: treći argument true.)
document.addEventListener('toggle', e => {
  const k = e.target;
  if (!(k instanceof HTMLDetailsElement) || !k.classList.contains('panel')) return;
  if (animacija) animacija.spolja.add(k);   // sredi se na kraju animacije
  else spoljnaPromena(k);
}, true);

function spoljnaPromena(k) {
  if (poznato.get(k) === k.open) return;   // promena iz ovog koda (ili nije ni bilo promene)
  poznato.set(k, k.open);
  if (k.open && naslovVidljiv(k)) for (const druga of kartice()) if (druga !== k && druga.open) postavi(druga, false);
  slozi();
  const naslov = naslovKartice(k);
  if (k.open) requestAnimationFrame(() => naslov.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  else if (naslov.getBoundingClientRect().top < 0) naslov.scrollIntoView({ block: 'start' });
  zakazi();
}
