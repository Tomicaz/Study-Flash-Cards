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

// DOCX je ZIP; tekst je u word/document.xml. Čita se bez biblioteke: centralni direktorijum ZIP-a, pa „deflate“.
export async function docxTekst(podaci) {
  const v = new DataView(podaci);
  let kraj = podaci.byteLength - 22;
  while (kraj >= 0 && v.getUint32(kraj, true) !== 0x06054b50) kraj--;
  if (kraj < 0) throw new Error('Fajl nije ispravan .docx.');
  let p = v.getUint32(kraj + 16, true);
  for (let i = v.getUint16(kraj + 10, true); i > 0; i--) {
    const metod = v.getUint16(p + 10, true), velicina = v.getUint32(p + 20, true);
    const duzImena = v.getUint16(p + 28, true), duzDodatka = v.getUint16(p + 30, true), duzKomentara = v.getUint16(p + 32, true);
    const lokalno = v.getUint32(p + 42, true);
    if (new TextDecoder().decode(new Uint8Array(podaci, p + 46, duzImena)) === 'word/document.xml') {
      const pocetak = lokalno + 30 + v.getUint16(lokalno + 26, true) + v.getUint16(lokalno + 28, true);
      const sazeto = new Uint8Array(podaci, pocetak, velicina);
      const xml = metod === 0 ? sazeto
        : await new Response(new Blob([sazeto]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
      return tekstIzWorda(new TextDecoder().decode(xml));
    }
    p += 46 + duzImena + duzDodatka + duzKomentara;
  }
  throw new Error('U .docx fajlu nema teksta.');
}

// Pasusi (w:p) iz document.xml, red po pasus; tab i prelom reda postaju razmak.
function tekstIzWorda(xml) {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const dok = new DOMParser().parseFromString(xml, 'application/xml');
  return [...dok.getElementsByTagNameNS(W, 'p')].map(pasus => [...pasus.getElementsByTagNameNS(W, '*')]
    .map(el => el.localName === 't' ? el.textContent : el.localName === 'tab' || el.localName === 'br' ? ' ' : '').join('').trim())
    .filter(Boolean).join('\n');
}
