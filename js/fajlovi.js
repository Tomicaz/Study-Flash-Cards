// Ispitna pitanja iz fajla: tekst (TXT, DOCX, DOC, PDF sa tekstom) ili slike (fotografije, skenirani PDF) koje čita Claude.
/* global pdfjsLib */

// Fajlovi → { tekst, slike: [Blob] }. Greška (Error) sa porukom za korisnika ako format nije podržan.
export async function procitajFajlove(fajlovi) {
  const tekstovi = [], slike = [];
  for (const fajl of fajlovi) {
    const ime = fajl.name.toLowerCase();
    if (fajl.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|heic|heif)$/.test(ime)) slike.push(fajl);
    else if (ime.endsWith('.txt') || fajl.type === 'text/plain') tekstovi.push(await fajl.text());
    else if (ime.endsWith('.docx')) tekstovi.push(await docxTekst(await fajl.arrayBuffer()));
    else if (ime.endsWith('.doc')) {
      try { tekstovi.push(docPasusi(await fajl.arrayBuffer()).map(p => p.tekst).join('\n')); }
      catch (e) { throw new Error(`„${fajl.name}“: ${e.message}.`); }
    }
    else if (ime.endsWith('.pdf') || fajl.type === 'application/pdf') {
      const pdf = await pdfTekstIliSlike(await fajl.arrayBuffer());
      if (pdf.tekst) tekstovi.push(pdf.tekst); else slike.push(...pdf.slike);
    } else throw new Error(`„${fajl.name}“: podržani su PDF, Word (.docx, .doc), TXT i slike (JPG, PNG).`);
  }
  return { tekst: tekstovi.join('\n\n').trim(), slike };
}

// PDF sa tekstom → tekst; skeniran PDF (bez teksta) → slike strana, da ih pročita Claude.
async function pdfTekstIliSlike(podaci) {
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(podaci), isEvalSupported: false }).promise;
  try {
    const redovi = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const strana = await pdf.getPage(i);
      const sadrzaj = await strana.getTextContent();
      let red = '';
      for (const it of sadrzaj.items) {
        red += it.str || '';
        if (it.hasEOL) { redovi.push(red); red = ''; }
      }
      redovi.push(red);
    }
    const tekst = redovi.map(r => r.trim()).filter(Boolean).join('\n');
    if (tekst.replace(/\s/g, '').length >= 20 * pdf.numPages) return { tekst, slike: [] };
    const slike = [];
    for (let i = 1; i <= Math.min(pdf.numPages, 20); i++) {
      const strana = await pdf.getPage(i);
      const sirina = strana.getViewport({ scale: 1 }).width;
      const vp = strana.getViewport({ scale: Math.min(3, 1600 / sirina) });
      const platno = Object.assign(document.createElement('canvas'), { width: Math.ceil(vp.width), height: Math.ceil(vp.height) });
      await strana.render({ canvasContext: platno.getContext('2d'), viewport: vp }).promise;
      slike.push(await new Promise(r => platno.toBlob(r, 'image/jpeg', 0.85)));
    }
    return { tekst: '', slike };
  } finally {
    await pdf.destroy();
  }
}

// ---------- Word (.docx) ----------
// DOCX je ZIP: tekst je u word/document.xml, a imena stilova u word/styles.xml. Čita se bez biblioteke: centralni
// direktorijum ZIP-a, pa „deflate“ (DecompressionStream).

async function izZipa(podaci, imena) {
  const v = new DataView(podaci);
  let kraj = podaci.byteLength - 22;
  while (kraj >= 0 && v.getUint32(kraj, true) !== 0x06054b50) kraj--;
  if (kraj < 0) throw new Error('Fajl nije ispravan .docx.');
  const izlaz = {};
  let p = v.getUint32(kraj + 16, true);
  for (let i = v.getUint16(kraj + 10, true); i > 0; i--) {
    const metod = v.getUint16(p + 10, true), velicina = v.getUint32(p + 20, true);
    const duzImena = v.getUint16(p + 28, true), duzDodatka = v.getUint16(p + 30, true), duzKomentara = v.getUint16(p + 32, true);
    const lokalno = v.getUint32(p + 42, true);
    const ime = new TextDecoder().decode(new Uint8Array(podaci, p + 46, duzImena));
    if (imena.includes(ime)) {
      const pocetak = lokalno + 30 + v.getUint16(lokalno + 26, true) + v.getUint16(lokalno + 28, true);
      const sazeto = new Uint8Array(podaci, pocetak, velicina);
      const sadrzaj = metod === 0 ? sazeto
        : await new Response(new Blob([sazeto]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
      izlaz[ime] = new TextDecoder().decode(sadrzaj);
    }
    p += 46 + duzImena + duzDodatka + duzKomentara;
  }
  return izlaz;
}

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const wAtribut = (el, ime) => el?.getAttributeNS(W, ime) ?? el?.getAttribute(`w:${ime}`) ?? null;
const dete = (el, ime) => [...(el?.children || [])].find(c => c.namespaceURI === W && c.localName === ime) || null;

// DOCX → [{ tekst, naslov }]. Broj strana se ne čita: docProps/app.xml ga često nosi netačnog (iz šablona).
// Naslovi: stilovi „heading 1–6“ i „Title“ (i lokalizovani, po nivou u sadržaju), ili pasus sa nivoom u sadržaju.
// Nabrajanja dobijaju „- “, red tabele postaje jedan red „ćelija | ćelija“; sadržaj (stilovi „toc“) se preskače.
export async function docxPasusi(podaci) {
  const fajlovi = await izZipa(podaci, ['word/document.xml', 'word/styles.xml']);
  if (!fajlovi['word/document.xml']) throw new Error('U .docx fajlu nema teksta.');
  const xml = t => new DOMParser().parseFromString(t, 'application/xml');
  const naslovi = new Set(), sadrzaj = new Set(), liste = new Set();
  if (fajlovi['word/styles.xml']) {
    for (const st of xml(fajlovi['word/styles.xml']).getElementsByTagNameNS(W, 'style')) {
      const id = wAtribut(st, 'styleId'), ime = (wAtribut(dete(st, 'name'), 'val') || '').toLowerCase();
      const nivo = wAtribut(dete(dete(st, 'pPr'), 'outlineLvl'), 'val');
      if (/^(heading [1-6]|title)$/.test(ime) || (nivo !== null && Number(nivo) < 6)) naslovi.add(id);
      if (/^toc/.test(ime)) sadrzaj.add(id);
      if (dete(dete(st, 'pPr'), 'numPr') || /^list (bullet|number)/.test(ime)) liste.add(id);
    }
  }
  const tekstPasusa = p => [...p.getElementsByTagNameNS(W, '*')]
    .map(el => el.localName === 't' ? el.textContent : el.localName === 'tab' || el.localName === 'br' ? ' ' : '').join('').replace(/\s+/g, ' ').trim();
  const pasusi = [];
  const telo = dete(xml(fajlovi['word/document.xml']).documentElement, 'body');
  for (const el of telo?.children || []) {
    if (el.localName === 'p') {
      const pPr = dete(el, 'pPr'), stil = wAtribut(dete(pPr, 'pStyle'), 'val');
      const tekst = tekstPasusa(el);
      if (!tekst || sadrzaj.has(stil)) continue;
      const naslov = naslovi.has(stil) || (wAtribut(dete(pPr, 'outlineLvl'), 'val') ?? 9) < 6;
      pasusi.push({ naslov, tekst: !naslov && (dete(pPr, 'numPr') || liste.has(stil)) ? '- ' + tekst : tekst });
    } else if (el.localName === 'tbl') {
      for (const red of el.getElementsByTagNameNS(W, 'tr')) {
        const celije = [...red.children].filter(c => c.localName === 'tc')
          .map(c => [...c.getElementsByTagNameNS(W, 'p')].map(tekstPasusa).filter(Boolean).join(' ')).filter(Boolean);
        if (celije.length) pasusi.push({ naslov: false, tekst: celije.join(' | ') });
      }
    }
  }
  return pasusi;
}

// Za ispitna pitanja: običan tekst, pasus po red.
export async function docxTekst(podaci) {
  return (await docxPasusi(podaci)).map(p => p.tekst).join('\n');
}

// ---------- Stari Word (.doc, Word 97–2003) ----------
// .doc je „Compound File“ (kao mali disk sa FAT tabelom). Tekst je u toku WordDocument, raspoređen po „tabeli
// komada“ (CLX u toku 0Table/1Table): svaki komad je ili 1 bajt po znaku (Windows-1252) ili UTF-16. Stil pasusa je
// u PAPX stranicama (FKP, po 512 bajtova); šta je stil kaže njegov ugrađeni broj (sti) iz tabele stilova (STSH):
// 1–9 „heading“, 62 „Title“, 19–27 „toc“ (sadržaj, preskače se), 47–58 nabrajanja.

function compoundFile(podaci) {
  if (podaci.byteLength < 1024) throw new Error('fajl nije ispravan .doc');
  const v = new DataView(podaci);
  if (v.getUint32(0, true) !== 0xe011cfd0 || v.getUint32(4, true) !== 0xe11ab1a1) throw new Error('fajl nije ispravan .doc');
  const sektor = 1 << v.getUint16(30, true), mali = 1 << v.getUint16(32, true);
  const pocetak = n => (n + 1) * sektor;
  // FAT: sektori iz DIFAT-a (109 u zaglavlju, ostali u lancu DIFAT sektora).
  const fatSektori = [];
  for (let i = 0; i < 109; i++) { const s = v.getUint32(76 + i * 4, true); if (s < 0xfffffffa) fatSektori.push(s); }
  for (let s = v.getUint32(68, true), n = v.getUint32(72, true); n > 0 && s < 0xfffffffa; n--) {
    const po = sektor / 4 - 1;
    for (let i = 0; i < po; i++) { const x = v.getUint32(pocetak(s) + i * 4, true); if (x < 0xfffffffa) fatSektori.push(x); }
    s = v.getUint32(pocetak(s) + po * 4, true);
  }
  const fat = [];
  for (const s of fatSektori) for (let i = 0; i < sektor / 4; i++) fat.push(v.getUint32(pocetak(s) + i * 4, true));
  const lanac = (s, tabela) => { const l = []; while (s < 0xfffffffa && l.length <= tabela.length) { l.push(s); s = tabela[s]; } return l; };
  const procitaj = (s, velicina) => {
    const izlaz = new Uint8Array(velicina);
    let p = 0;
    for (const x of lanac(s, fat)) { const n = Math.min(sektor, velicina - p); if (n <= 0) break; izlaz.set(new Uint8Array(podaci, pocetak(x), n), p); p += n; }
    return izlaz;
  };
  // Imenik: zapisi po 128 bajtova; koren (tip 5) nosi „mali tok“ za tokove manje od granice (obično 4096 bajtova).
  const imenik = procitaj(v.getUint32(48, true), lanac(v.getUint32(48, true), fat).length * sektor);
  const di = new DataView(imenik.buffer);
  const tokovi = {};
  let koren = null;
  for (let o = 0; o + 128 <= imenik.length; o += 128) {
    const duz = di.getUint16(o + 64, true);
    if (!duz) continue;
    const ime = new TextDecoder('utf-16le').decode(imenik.subarray(o, o + duz - 2));
    const zapis = { tip: imenik[o + 66], s: di.getUint32(o + 116, true), velicina: di.getUint32(o + 120, true) };
    if (zapis.tip === 5) koren = zapis; else if (zapis.tip === 2) tokovi[ime] = zapis;
  }
  const granica = v.getUint32(56, true);
  let miniFat = null, miniTok = null;
  return ime => {
    const t = tokovi[ime];
    if (!t) return null;
    if (t.velicina >= granica) return procitaj(t.s, t.velicina);
    if (!miniTok) {
      miniTok = procitaj(koren.s, koren.velicina);
      const mf = procitaj(v.getUint32(60, true), v.getUint32(64, true) * sektor);
      miniFat = [...new Uint32Array(mf.buffer, 0, mf.length / 4)];
    }
    const izlaz = new Uint8Array(t.velicina);
    let p = 0;
    for (const x of lanac(t.s, miniFat)) { const n = Math.min(mali, t.velicina - p); if (n <= 0) break; izlaz.set(miniTok.subarray(x * mali, x * mali + n), p); p += n; }
    return izlaz;
  };
}

// .doc → [{ tekst, naslov }]: glavni tekst dokumenta, pasus po pasus; red tabele postaje „ćelija | ćelija“.
export function docPasusi(podaci) {
  const tok = compoundFile(podaci);
  const wd = tok('WordDocument');
  if (!wd) throw new Error('fajl nije ispravan .doc');
  const w = new DataView(wd.buffer);
  if (w.getUint16(0, true) !== 0xa5ec) throw new Error('fajl nije ispravan .doc');
  if (w.getUint16(2, true) < 101) throw new Error('Word 6/95 format nije podržan; sačuvaj ga kao .docx ili PDF');
  const zastava = w.getUint16(10, true);
  if (zastava & 0x0100) throw new Error('Word fajl je zaštićen lozinkom; sačuvaj ga bez zaštite');
  const tabela = tok(zastava & 0x0200 ? '1Table' : '0Table');
  if (!tabela) throw new Error('fajl nije ispravan .doc');
  const t = new DataView(tabela.buffer);
  // FIB: FibBase (32) → csw + fibRgW → cslw + fibRgLw (ccpText je 4. broj) → cbRgFcLcb + parovi (fc, lcb).
  const csw = w.getUint16(32, true), rgLw = 34 + csw * 2 + 2, cslw = w.getUint16(34 + csw * 2, true);
  const ccpText = w.getInt32(rgLw + 12, true);
  const parovi = rgLw + cslw * 4 + 2;
  const par = i => [w.getUint32(parovi + i * 8, true), w.getUint32(parovi + i * 8 + 4, true)];

  // Tabela komada (CLX): preskače se Prc (0x01), pa Pcdt (0x02) sa PlcPcd.
  let [o, duz] = par(33);
  const kraj = o + duz;
  while (o < kraj && tabela[o] === 0x01) o += 3 + t.getUint16(o + 1, true);
  if (tabela[o] !== 0x02) throw new Error('fajl nije ispravan .doc');
  const lcb = t.getUint32(o + 1, true), plc = o + 5, n = (lcb - 4) / 12;
  const komadi = [];
  for (let i = 0; i < n; i++) {
    const fc = t.getUint32(plc + (n + 1) * 4 + i * 8 + 2, true), sazet = !!(fc & 0x40000000);
    komadi.push({ cp: t.getUint32(plc + i * 4, true), cpKraj: t.getUint32(plc + (i + 1) * 4, true), sazet, fc: sazet ? (fc & 0x3fffffff) / 2 : fc });
  }
  const win = new TextDecoder('windows-1252'), utf = new TextDecoder('utf-16le');
  let tekst = '';
  for (const k of komadi) {
    if (k.cp >= ccpText) break;
    const znakova = Math.min(k.cpKraj, ccpText) - k.cp;
    tekst += k.sazet ? win.decode(wd.subarray(k.fc, k.fc + znakova)) : utf.decode(wd.subarray(k.fc, k.fc + znakova * 2));
  }
  const fcZnaka = cp => { const k = komadi.find(x => cp >= x.cp && cp < x.cpKraj); return k ? k.fc + (cp - k.cp) * (k.sazet ? 1 : 2) : -1; };

  // Stil pasusa po FC-u njegovog kraja: PlcBtePapx → FKP stranice → (fc od–do, istd).
  const stilovi = [];
  [o, duz] = par(13);
  const m = (duz - 4) / 8;
  for (let i = 0; i < m; i++) {
    const fkp = (t.getUint32(o + (m + 1) * 4 + i * 4, true) & 0x3fffff) * 512;
    if (fkp + 512 > wd.length) continue;
    const crun = wd[fkp + 511];
    for (let j = 0; j < crun; j++) {
      const b = wd[fkp + (crun + 1) * 4 + j * 13] * 2;
      let istd = 0, lista = false;
      if (b) {
        const cb = wd[fkp + b], p0 = fkp + b + (cb ? 1 : 2), kraj = p0 + (cb ? 2 * cb - 1 : 2 * wd[fkp + b + 1]);
        istd = w.getUint16(p0, true);
        // sprm-ovi pasusa: sprmPIlfo (0x460B) ≠ 0 znači nabrajanje
        for (let q = p0 + 2; q + 2 <= kraj && q + 2 <= wd.length;) {
          const sprm = w.getUint16(q, true), spra = sprm >> 13;
          if (sprm === 0x460b && w.getUint16(q + 2, true)) lista = true;
          q += 2 + ([1, 1, 2, 4, 2, 2, 0, 3][spra] || (sprm === 0xd608 ? w.getUint16(q + 2, true) + 1 : wd[q + 2] + 1));
        }
      }
      stilovi.push({ od: w.getUint32(fkp + j * 4, true), do: w.getUint32(fkp + (j + 1) * 4, true), istd, lista });
    }
  }
  // sti po istd iz STSH (par 1): Stshi, pa za svaki stil dužina (2 bajta) i STD čija prva 2 bajta nose sti.
  const sti = [];
  [o, duz] = par(1);
  if (duz) {
    let q = o + 2 + t.getUint16(o, true);
    for (let i = 0, cstd = t.getUint16(o + 2, true); i < cstd && q + 2 <= o + duz; i++) {
      const cb = t.getUint16(q, true);
      sti.push(cb ? t.getUint16(q + 2, true) & 0x0fff : 0x0ffe);
      q += 2 + cb;
    }
  }
  const vrsta = istd => { const x = sti[istd] ?? (istd >= 1 && istd <= 9 ? istd : 0);
    return x >= 1 && x <= 9 || x === 62 ? 'naslov' : x >= 19 && x <= 27 ? 'sadrzaj' : x >= 47 && x <= 58 ? 'lista' : ''; };
  const stilKraja = cp => { const fc = fcZnaka(cp); return stilovi.find(s => fc >= s.od && fc < s.do) || { istd: 0, lista: false }; };

  // Polja (\x13 kod \x14 rezultat \x15): ostaje samo rezultat. Tabela: \x07 kraj ćelije, \x07\x07 kraj reda.
  const pasusi = [];
  let uPolju = 0, uKodu = false, red = '';
  for (let cp = 0; cp < tekst.length; cp++) {
    const z = tekst[cp];
    if (z === '\x13') { uPolju++; uKodu = true; continue; }
    if (z === '\x14') { uKodu = false; continue; }
    if (z === '\x15') { uPolju = Math.max(0, uPolju - 1); uKodu = false; continue; }
    if (uPolju && uKodu) continue;
    if (z === '\r' || z === '\x0c' || (z === '\x07' && tekst[cp - 1] === '\x07')) {
      const cist = red.replace(/\x07$/, '').split('\x07').map(c => c.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' | ');
      const { istd, lista } = stilKraja(cp), celija = red.includes('\x07'), v = celija ? '' : vrsta(istd);
      if (cist && v !== 'sadrzaj') pasusi.push({ naslov: v === 'naslov', tekst: !celija && v !== 'naslov' && (lista || v === 'lista') ? '- ' + cist : cist });
      red = '';
      continue;
    }
    red += z === '\x0b' || z === '\t' ? ' ' : z === '\x1e' ? '-' : /[\x00-\x06\x08\x1f]/.test(z) ? '' : z;
  }
  return pasusi;
}
