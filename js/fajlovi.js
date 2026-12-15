// Ispitna pitanja iz fajla: tekst (TXT, DOCX, PDF sa tekstom) ili slike (fotografije, skenirani PDF) koje čita Claude.
/* global pdfjsLib */

// Fajlovi → { tekst, slike: [Blob] }. Greška (Error) sa porukom za korisnika ako format nije podržan.
export async function procitajFajlove(fajlovi) {
  const tekstovi = [], slike = [];
  for (const fajl of fajlovi) {
    const ime = fajl.name.toLowerCase();
    if (fajl.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|heic|heif)$/.test(ime)) slike.push(fajl);
    else if (ime.endsWith('.txt') || fajl.type === 'text/plain') tekstovi.push(await fajl.text());
    else if (ime.endsWith('.docx')) tekstovi.push(await docxTekst(await fajl.arrayBuffer()));
    else if (ime.endsWith('.pdf') || fajl.type === 'application/pdf') {
      const pdf = await pdfTekstIliSlike(await fajl.arrayBuffer());
      if (pdf.tekst) tekstovi.push(pdf.tekst); else slike.push(...pdf.slike);
    } else if (ime.endsWith('.doc')) throw new Error(`„${fajl.name}“ je stari Word format (.doc). Sačuvaj ga kao .docx ili PDF.`);
    else throw new Error(`„${fajl.name}“: podržani su PDF, DOCX, TXT i slike (JPG, PNG).`);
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
