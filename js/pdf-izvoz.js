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

const SIVA = [100, 100, 100], CRNA = [20, 22, 26], NARANDZASTA = [163, 95, 0];
const PT = 0.3528;   // milimetara u tački

// { naslov, podnaslov, stavke: [{ br, pitanje, odgovor, van, kartice: [{ pitanje, odgovor }] }] } → Blob (PDF, A4)
export async function pdfPitanja({ naslov, podnaslov, stavke }) {
  const { jsPDF } = await ucitajBiblioteku();
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  const [obicna, debela] = await Promise.all([base64('fontovi/DejaVuSans.ttf'), base64('fontovi/DejaVuSans-Bold.ttf')]);
  doc.addFileToVFS('DejaVuSans.ttf', obicna);
  doc.addFont('DejaVuSans.ttf', 'DejaVu', 'normal');
  doc.addFileToVFS('DejaVuSans-Bold.ttf', debela);
  doc.addFont('DejaVuSans-Bold.ttf', 'DejaVu', 'bold');
  doc.setProperties({ title: naslov, subject: podnaslov, creator: 'Fleš kartice iz PDF-a' });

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
