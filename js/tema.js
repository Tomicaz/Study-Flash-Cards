// Svetla i tamna tema, i veličina slova. Podrazumevana je svetla tema (tamna ako je Claude prikazuje tamno) i 100% slova;
// izbor se pamti u browseru. Učitava se u <head>, da se stranica odmah iscrta kako treba.
(() => {
  const koren = document.documentElement;
  const procitaj = kljuc => { try { return localStorage.getItem(kljuc); } catch { return null; } };
  const upisi = (kljuc, v) => { try { localStorage.setItem(kljuc, v); } catch { /* ostaje samo do zatvaranja */ } };
  koren.dataset.tema = procitaj('tema') || (koren.dataset.theme === 'dark' ? 'tamna' : 'svetla');

  // Veličina slova: cela strana se srazmerno uvećava (CSS zoom = uvećanje ekrana × izbor korisnika), pa se sve
  // (polja, dugmad, tabele) širi zajedno sa slovima. Granice: 80–150%, na telefonu od 100%, jer iPhone sam
  // uvećava stranu kad je slovo u polju manje od 16 px. Na uskom ekranu gornja granica je niža, da sadržaju
  // ostane bar 260 tačaka širine (npr. iPhone SE: najviše 120%).
  const NAJVISE = Math.min(1.5, Math.max(1, Math.floor(window.innerWidth / 260 * 10) / 10));
  const NAJMANJE = matchMedia('(pointer: coarse)').matches ? 1 : 0.8;
  const ogranici = v => Math.min(NAJVISE, Math.max(NAJMANJE, Math.round(v * 10) / 10));
  let velicina = ogranici(Number(procitaj('velicina-slova')) || 1);
  const primeni = () => koren.style.setProperty('--korisnik', velicina);
  primeni();

  document.addEventListener('DOMContentLoaded', () => {
    // Prekidač „Tamna tema“ (kao prekidač eFaktura): uključen je tamna tema.
    const prekidac = document.getElementById('temaPrekidac');
    prekidac.checked = koren.dataset.tema === 'tamna';
    prekidac.addEventListener('change', () => {
      koren.dataset.tema = prekidac.checked ? 'tamna' : 'svetla';
      upisi('tema', koren.dataset.tema);
    });

    // Aa vraća na 100%, strelice povećavaju i smanjuju za 10%.
    const procenat = document.getElementById('slovaProcenat');
    const vece = document.getElementById('slovaVece');
    const manje = document.getElementById('slovaManje');
    const prikazi = () => {
      procenat.textContent = `${Math.round(velicina * 100)}%`;
      vece.disabled = velicina >= NAJVISE;
      manje.disabled = velicina <= NAJMANJE;
    };
    const postavi = v => {
      velicina = ogranici(v);
      upisi('velicina-slova', velicina);
      primeni();
      prikazi();
      window.dispatchEvent(new Event('velicina-slova'));   // npr. polje „Opis“ ponovo računa visinu
    };
    vece.addEventListener('click', () => postavi(velicina + 0.1));
    manje.addEventListener('click', () => postavi(velicina - 0.1));
    document.getElementById('slovaVrati').addEventListener('click', () => postavi(1));
    prikazi();
  });
})();
