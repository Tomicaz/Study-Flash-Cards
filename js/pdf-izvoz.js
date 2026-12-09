// PDF sa ispitnim pitanjima i celim odgovorima. jsPDF (lib/) se učitava tek kad zatreba; slova su DejaVu Sans
// (fontovi/, podskup: latinica sa dijakriticima, ćirilica, grčka slova, matematički znaci), da srpski izgleda kako treba.

let biblioteka = null;
const ucitajBiblioteku = () => biblioteka ||= new Promise((res, rej) => {
  const skripta = Object.assign(document.createElement('script'), { src: 'lib/jspdf.umd.min.js' });
  skripta.onload = () => res(window.jspdf);
  skripta.onerror = () => { biblioteka = null; rej(new Error('Biblioteka za PDF nije učitana. Osveži stranu i pokušaj ponovo.')); };
  document.head.append(skripta);
});

async function base64(put) {
  const bajtovi = new Uint8Array(await (await fetch(put)).arrayBuffer());
  let s = '';
  for (let i = 0; i < bajtovi.length; i += 0x8000) s += String.fromCharCode(...bajtovi.subarray(i, i + 0x8000));
  return btoa(s);
}

// Prazan A4 dokument sa DejaVu slovima (obična i debela).
async function novDokument(naslov, tema) {
  const { jsPDF } = await ucitajBiblioteku();
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  const [obicna, debela] = await Promise.all([base64('fontovi/DejaVuSans.ttf'), base64('fontovi/DejaVuSans-Bold.ttf')]);
  doc.addFileToVFS('DejaVuSans.ttf', obicna);
  doc.addFont('DejaVuSans.ttf', 'DejaVu', 'normal');
  doc.addFileToVFS('DejaVuSans-Bold.ttf', debela);
  doc.addFont('DejaVuSans-Bold.ttf', 'DejaVu', 'bold');
  doc.setProperties({ title: naslov, subject: tema, creator: 'Fleš kartice iz PDF-a' });
  return doc;
}

const SIVA = [100, 100, 100], CRNA = [20, 22, 26], NARANDZASTA = [163, 95, 0];
const PT = 0.3528;   // milimetara u tački

// { naslov, podnaslov, stavke: [{ br, pitanje, odgovor, van, kartice: [{ pitanje, odgovor }] }] } → Blob (PDF, A4)
export async function pdfPitanja({ naslov, podnaslov, stavke }) {
  const doc = await novDokument(naslov, podnaslov);

  const SIRINA = 210, VISINA = 297, MARGINA = 20, DNO = VISINA - 22, SIRINA_TEKSTA = SIRINA - 2 * MARGINA;
  let y = MARGINA;   // vrh sledećeg reda

  const redovi = (tekst, velicina, debljina, uvuceno = 0) => {
    doc.setFont('DejaVu', debljina);
    doc.setFontSize(velicina);
    return doc.splitTextToSize(tekst, SIRINA_TEKSTA - uvuceno);
  };
  const visinaReda = (velicina, prored) => velicina * PT * prored;
  const pisi = (tekst, { velicina = 11, debljina = 'normal', boja = CRNA, prored = 1.45, uvuceno = 0 } = {}) => {
    const h = visinaReda(velicina, prored);
    for (const red of redovi(tekst, velicina, debljina, uvuceno)) {
      if (y + h > DNO) { doc.addPage(); y = MARGINA; }
      doc.setFont('DejaVu', debljina);
      doc.setFontSize(velicina);
      doc.setTextColor(...boja);
      doc.text(red, MARGINA + uvuceno, y + h * 0.78);
      y += h;
    }
  };

  pisi(naslov, { velicina: 18, debljina: 'bold', prored: 1.25 });
  y += 1;
  if (podnaslov) pisi(podnaslov, { velicina: 10, boja: SIVA });
  y += 6;

  for (const s of stavke) {
    // Pitanje ne ostaje samo na dnu strane: sa njim ide bar prvi red odgovora.
    const naslovH = redovi(`${s.br}. ${s.pitanje}`, 12, 'bold').length * visinaReda(12, 1.35) + visinaReda(11, 1.45) * 2;
    if (y + naslovH > DNO) { doc.addPage(); y = MARGINA; }
    pisi(`${s.br}. ${s.pitanje}`, { velicina: 12, debljina: 'bold', prored: 1.35 });
    y += 1.5;
    if (s.van) {
      pisi('Odgovor nije iz gradiva: napisao ga je Claude iz svog znanja. Proveri ga.', { velicina: 9.5, debljina: 'bold', boja: NARANDZASTA });
      y += 1;
    }
    if (s.odgovor) {
      for (const pasus of s.odgovor.split(/\n\s*\n|\n/).map(p => p.trim()).filter(Boolean)) {
        pisi(pasus);
        y += 2;
      }
    } else if (s.kartice?.length) {
      for (const k of s.kartice) { pisi(`${k.pitanje} ${k.odgovor}`, { uvuceno: 4 }); y += 1; }
    } else {
      pisi('Odgovor nije nađen.', { boja: SIVA });
    }
    y += 5;
  }

  // Podnožje: naslov i broj strane.
  const strana = doc.getNumberOfPages();
  for (let i = 1; i <= strana; i++) {
    doc.setPage(i);
    doc.setFont('DejaVu', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(...SIVA);
    doc.text(`${naslov} · strana ${i} od ${strana}`, SIRINA / 2, VISINA - 12, { align: 'center' });
  }
  return doc.output('blob');
}

// ---------- Skripta za ispit ----------
// Naslovna strana, sadržaj sa brojevima strana, pa pitanja: broj u plavoj oznaci, okvir „Ukratko“, slika sa potpisom,
// ceo odgovor (podnaslovi, nabrajanja, istaknuti pojmovi), narandžasti okvir za dopunu iz Claude-ovog znanja i zeleni
// za dopunu sa interneta (iz Claude četa), sa izvorima.
// Raspored ide u dva koraka: tekst se prvo prelomi u redove (svaki zna svoju visinu i kako se crta), pa se redovi
// slažu na strane; okvir koji pređe na sledeću stranu dobija pozadinu na obe.

const PLAVA = [29, 92, 135], SVETLO_PLAVA = [233, 242, 249], NARANDZASTA_POZADINA = [253, 242, 224], LINIJA = [214, 220, 226];
const ZELENA = [46, 125, 50], ZELENA_POZADINA = [233, 245, 234];

// „**pojam**“ → reči sa oznakom debljine. spojeno: nastavak prethodne reči bez razmaka (npr. „**pojam**:“).
function reci(tekst) {
  const izlaz = [];
  let bezRazmakaNaKraju = false;
  tekst.split('**').forEach((komad, i) => {
    komad = komad.replace(/[*_]{2}/g, '');
    const nastavak = izlaz.length && bezRazmakaNaKraju && /^\S/.test(komad);
    if (komad) bezRazmakaNaKraju = /\S$/.test(komad);
    komad.split(/\s+/).filter(Boolean).forEach((r, k) => izlaz.push({ r, debela: i % 2 === 1, spojeno: !k && nastavak }));
  });
  return izlaz;
}

// Odgovor (pasusi, „### podnaslov“, „- stavka“) → blokovi.
function blokovi(tekst) {
  const izlaz = [];
  for (const red of String(tekst || '').split('\n').map(r => r.trim())) {
    if (!red) continue;
    if (/^#{2,4}\s+/.test(red)) izlaz.push({ vrsta: 'podnaslov', tekst: red.replace(/^#+\s+/, '').replace(/\*\*/g, '') });
    else if (/^[-•*]\s+/.test(red)) izlaz.push({ vrsta: 'stavka', tekst: red.replace(/^[-•*]\s+/, '') });
    else izlaz.push({ vrsta: 'pasus', tekst: red });
  }
  return izlaz;
}

export async function pdfSkripta({ naslov, predmet, skup, gradivo, datum, stavke }) {
  const doc = await novDokument(naslov, `Skripta za ispit${predmet ? ': ' + predmet : ''}`);
  const SIRINA = 210, VISINA = 297, LEVO = 20, DESNO = 190, VRH = 24, DNO = 278, SIRINA_TEKSTA = DESNO - LEVO;
  let y = VRH;

  const font = (velicina, debljina = 'normal', boja = CRNA) => { doc.setFont('DejaVu', debljina); doc.setFontSize(velicina); doc.setTextColor(...boja); };
  const sirinaTeksta = (t, velicina, debljina) => { doc.setFont('DejaVu', debljina); doc.setFontSize(velicina); return doc.getTextWidth(t); };
  const visinaReda = (velicina, prored = 1.5) => velicina * PT * prored;

  // Tekst sa istaknutim pojmovima → redovi { h, crtaj(x, y) } širine najviše „sirina“.
  function prelomi(tekst, { velicina = 10.5, boja = CRNA, sirina = SIRINA_TEKSTA, prored = 1.5, debela = false } = {}) {
    const razmak = sirinaTeksta(' ', velicina, 'normal');
    const redovi = [];
    let red = [], x = 0;
    const zavrsi = () => { if (red.length) redovi.push({ delovi: red, w: x }); red = []; x = 0; };
    for (const { r, debela: d, spojeno } of reci(tekst)) {
      const debljina = debela || d ? 'bold' : 'normal';
      let w = sirinaTeksta(r, velicina, debljina);
      if (spojeno && red.length && x + w <= sirina) { red.push({ t: r, x, debljina, spojeno: true }); x += w; continue; }
      if (x && x + razmak + w > sirina) zavrsi();
      if (w > sirina) {   // reč duža od reda (npr. adresa): deli se po slovima
        let komad = '';
        for (const z of r) {
          if (sirinaTeksta(komad + z, velicina, debljina) > sirina) { red.push({ t: komad, x: 0, debljina }); zavrsi(); komad = ''; }
          komad += z;
        }
        w = sirinaTeksta(komad, velicina, debljina);
        red.push({ t: komad, x: 0, debljina });
        x = w;
        continue;
      }
      red.push({ t: r, x: x ? x + razmak : 0, debljina });
      x = (x ? x + razmak : 0) + w;
    }
    zavrsi();
    const h = visinaReda(velicina, prored);
    return redovi.map(({ delovi, w }) => ({ h, w, crtaj: (x0, y0) => {
      // susedne reči iste debljine se crtaju zajedno
      let i = 0;
      while (i < delovi.length) {
        let j = i, t = delovi[i].t;
        while (j + 1 < delovi.length && delovi[j + 1].debljina === delovi[i].debljina && !delovi[j + 1].spojeno) t += ' ' + delovi[++j].t;
        font(velicina, delovi[i].debljina, boja);
        doc.text(t, x0 + delovi[i].x, y0 + h * 0.74);
        i = j + 1;
      }
    } }));
  }
  const razmakRed = h => ({ h, razmak: true, crtaj: () => {} });

  // Odgovor → redovi (podnaslovi, pasusi, stavke sa uvlakom).
  function redoviOdgovora(tekst, { sirina = SIRINA_TEKSTA, boja = CRNA } = {}) {
    const izlaz = [];
    let prethodna = null;
    for (const b of blokovi(tekst)) {
      if (prethodna === 'stavka' && b.vrsta !== 'stavka') izlaz.push(razmakRed(1.6));
      prethodna = b.vrsta;
      if (b.vrsta === 'podnaslov') {
        if (izlaz.length) izlaz.push(razmakRed(2.5));
        const r = prelomi(b.tekst, { velicina: 11.5, debela: true, boja: PLAVA, sirina, prored: 1.35 });
        r.forEach((x, i) => { x.zadrzi = true; if (i === r.length - 1) x.zadrziSledeci = 2; });
        izlaz.push(...r, razmakRed(1));
      } else if (b.vrsta === 'stavka') {
        const r = prelomi(b.tekst, { sirina: sirina - 6, boja });
        r.forEach((x, i) => {
          const crtaj = x.crtaj;
          x.crtaj = (x0, y0) => {
            if (!i) { doc.setFillColor(...PLAVA); doc.circle(x0 + 2, y0 + x.h * 0.5, 0.7, 'F'); }
            crtaj(x0 + 6, y0);
          };
        });
        izlaz.push(...r, razmakRed(1.2));
      } else {
        izlaz.push(...prelomi(b.tekst, { sirina, boja }), razmakRed(2.6));
      }
    }
    while (izlaz.length && izlaz[izlaz.length - 1].razmak) izlaz.pop();
    return izlaz;
  }

  const novaStrana = () => { doc.addPage(); y = VRH; };
  // Redovi na strane; razmak na vrhu strane se preskače, a podnaslov ne ostaje sam na dnu.
  function slozi(redovi, x = LEVO) {
    redovi.forEach((r, i) => {
      const zajedno = r.zadrziSledeci ? redovi.slice(i + 1, i + 1 + r.zadrziSledeci).reduce((n, s) => n + s.h, 0) : 0;
      if (y + r.h + zajedno > DNO) { if (r.razmak) return; novaStrana(); }
      if (r.razmak && y === VRH) return;
      r.crtaj(x, y);
      y += r.h;
    });
  }
  // Okvir sa pozadinom i trakom levo; na prelomu strane svaki komad dobija svoju pozadinu.
  function okvir(redovi, { pozadina, traka, unutra = 4 }) {
    const x = LEVO, w = SIRINA_TEKSTA, uvucen = LEVO + unutra + 2;
    let i = 0;
    while (i < redovi.length) {
      if (y + unutra * 2 + redovi[i].h > DNO) novaStrana();
      let h = 0, j = i;
      while (j < redovi.length && y + unutra * 2 + h + redovi[j].h <= DNO) h += redovi[j++].h;
      while (j > i + 1 && redovi[j - 1].razmak) h -= redovi[--j].h;
      doc.setFillColor(...pozadina);
      doc.roundedRect(x, y, w, h + unutra * 2, 1.5, 1.5, 'F');
      doc.setFillColor(...traka);
      doc.rect(x, y, 1.4, h + unutra * 2, 'F');
      let yy = y + unutra;
      for (let k = i; k < j; k++) { redovi[k].crtaj(uvucen, yy); yy += redovi[k].h; }
      y += h + unutra * 2;
      i = j;
      while (i < redovi.length && redovi[i].razmak) i++;
      if (i < redovi.length) novaStrana();
    }
  }
  const oznaka = (tekst, boja) => ({ h: visinaReda(8, 1.6), crtaj: (x0, y0) => {
    font(8, 'bold', boja);
    doc.text(tekst, x0, y0 + visinaReda(8, 1.6) * 0.72);
  } });

  // ---- Naslovna strana ----
  doc.setFillColor(...PLAVA);
  doc.rect(0, 0, SIRINA, 104, 'F');
  doc.setGState(new doc.GState({ opacity: 0.09 }));
  doc.setFillColor(255, 255, 255);
  doc.circle(182, 22, 46, 'F');
  doc.circle(205, 92, 30, 'F');
  doc.setGState(new doc.GState({ opacity: 1 }));
  font(10, 'bold', [214, 230, 242]);
  doc.text('SKRIPTA ZA ISPIT', LEVO, 34);
  y = 40;
  for (const r of prelomi(naslov, { velicina: 25, debela: true, boja: [255, 255, 255], sirina: 150, prored: 1.18 }).slice(0, 3)) { r.crtaj(LEVO, y); y += r.h; }
  if (predmet) { y += 2; font(13, 'normal', [214, 230, 242]); doc.text(predmet, LEVO, y + 5); }

  const odgovoreno = stavke.filter(s => s.odgovor).length;
  const podaci = [
    ['Ispitna pitanja', `${skup} (${stavke.length})`],
    ['Gradivo', gradivo.join(', ') || '—'],
    ['Odgovoreno', `${odgovoreno} od ${stavke.length}`],
    ['Napravljeno', datum],
  ];
  y = 122;
  for (const [l, v] of podaci) {
    font(8.5, 'bold', SIVA);
    doc.text(l.toUpperCase(), LEVO, y + 3.6);
    const r = prelomi(v, { velicina: 11, sirina: SIRINA_TEKSTA - 42, prored: 1.4 });
    r.forEach((x, i) => x.crtaj(LEVO + 42, y + i * x.h - 0.6));
    y += Math.max(1, r.length) * visinaReda(11, 1.4) + 3.5;
  }
  y += 8;
  doc.setDrawColor(...LINIJA);
  doc.setLineWidth(0.3);
  doc.line(LEVO, y, DESNO, y);
  y += 8;
  font(11, 'bold');
  doc.text('Kako čitati skriptu', LEVO, y + 4);
  y += 10;
  const legenda = [
    [SVETLO_PLAVA, PLAVA, 'Ukratko: suština odgovora, za brzo ponavljanje pred ispit.'],
    [ZELENA_POZADINA, ZELENA, 'Sa interneta: dopuna iz izvora sa interneta, uz spisak izvora.'],
    [NARANDZASTA_POZADINA, NARANDZASTA, 'Dopuna iz Claude-ovog znanja: toga nema u gradivu. Proveri pre ispita.'],
  ];
  for (const [poz, traka, t] of legenda) {
    doc.setFillColor(...poz); doc.roundedRect(LEVO, y, 12, 8, 1, 1, 'F');
    doc.setFillColor(...traka); doc.rect(LEVO, y, 1.4, 8, 'F');
    prelomi(t, { velicina: 10, sirina: SIRINA_TEKSTA - 18 }).forEach((r, i) => r.crtaj(LEVO + 18, y + 1.2 + i * r.h));
    y += 12;
  }
  prelomi('Odgovori su napisani iz tvog gradiva. Sve što nije iz gradiva je u okviru u boji: zeleno sa interneta, narandžasto iz Claude-ovog znanja.',
    { velicina: 9.5, boja: SIVA, prored: 1.45 }).forEach(r => { r.crtaj(LEVO, y + 2); y += r.h; });

  // ---- Sadržaj: unapred se odvoji onoliko strana koliko mu treba, a popunjava se na kraju ----
  const SIRINA_SADRZAJA = SIRINA_TEKSTA - 22;
  const redoviSadrzaja = stavke.map(s => prelomi(s.pitanje, { velicina: 10, sirina: SIRINA_SADRZAJA, prored: 1.4 }));
  const stranaSadrzaja = [];
  {
    let yy = VRH + 14, strana = 0;
    for (const r of redoviSadrzaja) {
      const h = r.length * r[0].h + 2.2;
      if (yy + h > DNO) { strana++; yy = VRH; }
      stranaSadrzaja.push({ strana, y: yy });
      yy += h;
    }
    for (let i = 0; i <= strana; i++) doc.addPage();
  }
  const prvaSadrzaja = 2;

  // ---- Pitanja ----
  const stranaPitanja = [];
  novaStrana();
  for (const [n, s] of stavke.entries()) {
    const naslovRedovi = prelomi(s.pitanje, { velicina: 13, debela: true, sirina: SIRINA_TEKSTA - 16, prored: 1.32 });
    const naslovH = naslovRedovi.reduce((h, r) => h + r.h, 0);
    // Pitanje počinje na novoj strani ako do dna nema mesta za naslov i početak odgovora.
    if (n && y + 14 + naslovH + 40 > DNO) novaStrana();
    else if (n && y > VRH) {
      y += 7;
      doc.setDrawColor(...LINIJA); doc.setLineWidth(0.3); doc.line(LEVO, y, DESNO, y);
      y += 7;
    }
    stranaPitanja.push(doc.getNumberOfPages());
    // Broj u plavoj oznaci, pitanje pored.
    doc.setFillColor(...PLAVA);
    doc.roundedRect(LEVO, y + 0.4, 11, 7.4, 1.6, 1.6, 'F');
    font(11, 'bold', [255, 255, 255]);
    doc.text(String(s.br), LEVO + 5.5, y + 5.6, { align: 'center' });
    for (const r of naslovRedovi) { r.crtaj(LEVO + 16, y); y += r.h; }
    y += 4;

    const o = s.odgovor;
    if (!o) {
      slozi(prelomi('Odgovor još nije napisan.', { boja: SIVA }));
      continue;
    }
    if (o.van) {
      okvir([oznaka('CEO ODGOVOR JE IZ CLAUDE-OVOG ZNANJA', NARANDZASTA),
        ...prelomi('U gradivu nema odgovora na ovo pitanje. Proveri ga pre ispita.', { velicina: 9.5, sirina: SIRINA_TEKSTA - 10, prored: 1.4 })],
      { pozadina: NARANDZASTA_POZADINA, traka: NARANDZASTA, unutra: 3 });
      y += 4;
    }
    if (o.ukratko?.length) {
      const redovi = [oznaka('UKRATKO', PLAVA)];
      for (const u of o.ukratko) {
        const r = prelomi(u, { velicina: 10, sirina: SIRINA_TEKSTA - 16, prored: 1.42 });
        r.forEach((x, i) => {
          const crtaj = x.crtaj;
          x.crtaj = (x0, y0) => {
            if (!i) { doc.setFillColor(...PLAVA); doc.circle(x0 + 1.6, y0 + x.h * 0.5, 0.75, 'F'); }
            crtaj(x0 + 5, y0);
          };
        });
        redovi.push(...r, razmakRed(0.8));
      }
      okvir(redovi, { pozadina: SVETLO_PLAVA, traka: PLAVA });
      y += 5;
    }
    if (s.slika) {
      const { podaci, sirina, visina, opis } = s.slika;
      const odnos = visina / sirina;
      let w = Math.min(odnos > 1 ? 62 : 105, SIRINA_TEKSTA), h = w * odnos;
      if (h > 80) { h = 80; w = h / odnos; }
      const potpis = opis ? prelomi(opis, { velicina: 8.5, boja: SIVA, sirina: Math.max(w, 70), prored: 1.35 }) : [];
      const ukupno = h + 3 + potpis.reduce((n, r) => n + r.h, 0);
      if (y + ukupno > DNO) novaStrana();
      const x = LEVO + (SIRINA_TEKSTA - w) / 2;
      doc.addImage(podaci, 'JPEG', x, y, w, h);
      doc.setDrawColor(...LINIJA); doc.setLineWidth(0.25); doc.rect(x, y, w, h);
      y += h + 2;
      for (const r of potpis) { r.crtaj(LEVO + (SIRINA_TEKSTA - r.w) / 2, y); y += r.h; }
      y += 5;
    }
    slozi(redoviOdgovora(o.odgovor));
    if (o.internet?.tekst) {
      y += 5;
      const izvori = o.internet.izvori || [];
      okvir([oznaka('SA INTERNETA', ZELENA), razmakRed(1), ...redoviOdgovora(o.internet.tekst, { sirina: SIRINA_TEKSTA - 10 }),
        ...(izvori.length ? [razmakRed(2.5), oznaka('IZVORI', ZELENA), ...izvori.flatMap((iz, i) =>
          prelomi(`${i + 1}. ${iz.naslov ? iz.naslov + ': ' : ''}${iz.url}`, { velicina: 8.5, boja: SIVA, sirina: SIRINA_TEKSTA - 10, prored: 1.4 }))] : [])],
      { pozadina: ZELENA_POZADINA, traka: ZELENA });
    }
    if (o.dopuna) {
      y += 5;
      okvir([oznaka('DOPUNA IZ CLAUDE-OVOG ZNANJA · NIJE IZ GRADIVA, PROVERI', NARANDZASTA), razmakRed(1),
        ...redoviOdgovora(o.dopuna, { sirina: SIRINA_TEKSTA - 10 })], { pozadina: NARANDZASTA_POZADINA, traka: NARANDZASTA });
    }
  }

  // ---- Sadržaj (sada se znaju strane) ----
  const ukupnoStrana = doc.getNumberOfPages();
  stavke.forEach((s, i) => {
    const { strana, y: yy } = stranaSadrzaja[i];
    doc.setPage(prvaSadrzaja + strana);
    if (i === 0) { font(17, 'bold', PLAVA); doc.text('Sadržaj', LEVO, VRH + 4); }
    font(10, 'bold', PLAVA);
    doc.text(`${s.br}.`, LEVO + 7, yy + redoviSadrzaja[i][0].h * 0.74, { align: 'right' });
    redoviSadrzaja[i].forEach((r, k) => r.crtaj(LEVO + 10, yy + k * r.h));
    // tačkice od kraja poslednjeg reda do broja strane
    const poslednji = redoviSadrzaja[i][redoviSadrzaja[i].length - 1];
    const yRed = yy + (redoviSadrzaja[i].length - 1) * poslednji.h + poslednji.h * 0.74;
    font(10, 'normal', [150, 158, 166]);
    for (let x = LEVO + 10 + poslednji.w + 2.5; x < DESNO - 9; x += 2.2) doc.text('.', x, yRed);
    font(10, 'bold', CRNA);
    doc.text(String(stranaPitanja[i]), DESNO, yRed, { align: 'right' });
  });

  // ---- Zaglavlje i podnožje (sve osim naslovne) ----
  for (let i = 2; i <= ukupnoStrana; i++) {
    doc.setPage(i);
    font(8, 'normal', SIVA);
    doc.text(naslov.length > 70 ? naslov.slice(0, 68) + '…' : naslov, LEVO, 13);
    if (predmet) doc.text(predmet, DESNO, 13, { align: 'right' });
    doc.setDrawColor(...LINIJA); doc.setLineWidth(0.3); doc.line(LEVO, 15.5, DESNO, 15.5);
    font(8.5, 'normal', SIVA);
    doc.text(`${i} / ${ukupnoStrana}`, SIRINA / 2, VISINA - 11, { align: 'center' });
  }
  return doc.output('blob');
}
