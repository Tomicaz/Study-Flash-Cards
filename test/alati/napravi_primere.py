# Pravi PDF-ove za testove (test/primeri/). Pokreće se ručno samo kad treba promeniti primere:
#   pip install reportlab && python3 test/alati/napravi_primere.py
# skripta.pdf: 7 strana sa zaglavljem, podnožjem i brojem strane, sadržajem sa tačkicama, naslovima, rečima rastavljenim
#              crticom i pasusom koji prelazi na sledeću stranu, i literaturom na kraju.
# sken.pdf:    3 strane koje su samo slika (kao sken bez OCR-a).
# pitanja.docx, pitanja.png: ispitna pitanja kao Word fajl i kao slika (pip install python-docx pillow).
from pathlib import Path
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

PRIMERI = Path(__file__).resolve().parent.parent / 'primeri'
PRIMERI.mkdir(exist_ok=True)
pdfmetrics.registerFont(TTFont('D', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'))
pdfmetrics.registerFont(TTFont('DB', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'))
S, V = A4

STRANE = [
    [('n', 'Sadržaj'), ('t', 'Ćelija i njeni delovi ........................ 2'), ('t', 'Fotosinteza ........................ 4')],
    [('n', 'Ćelija i njeni delovi'),
     ('t', 'Ćelija je osnovna jedinica građe i funkcije svih živih bića. Svaka ćelija je obavijena membranom koja kontro-'),
     ('t', 'liše prolazak materija.'),
     ('p', ''),
     ('t', 'Jedro sadrži naslednu materiju, DNK. Mitohondrije su mesto ćelijskog disanja i proizvode energiju u obliku ATP-a.')],
    [('t', 'Ribozomi sintetišu proteine. Endoplazmatični retikulum prenosi materije kroz ćeliju, a Goldžijev aparat'),
     ('t', 'pakuje i šalje proteine. Ćelijski zid postoji kod biljaka, gljiva i bakterija i daje čvrstinu ćeliji, dok')],
    [('t', 'životinjske ćelije nemaju ćelijski zid.'),
     ('n', 'Fotosinteza'),
     ('t', 'Fotosinteza je proces u kom biljke pomoću svetlosne energije od ugljen-dioksida i vode prave glukozu i kiseonik.')],
    [('t', 'Odvija se u hloroplastima, koji sadrže zeleni pigment hlorofil. Opšta jednačina je 6CO2 + 6H2O → C6H12O6 + 6O2.')],
    [('t', 'Svetla faza se odvija u tilakoidima, a tamna faza (Kalvinov ciklus) u stromi hloroplasta.')],
    [('n', 'Literatura'),
     ('t', 'Petrović, M. (2019). Biologija ćelije. Beograd: Zavod za udžbenike.'),
     ('t', 'Campbell, N. A. (2020). Biology. 12th ed. Pearson.')],
]

c = canvas.Canvas(str(PRIMERI / 'skripta.pdf'), pagesize=A4)
for i, strana in enumerate(STRANE, start=1):
    c.setFont('D', 9)
    c.drawString(60, V - 40, 'Biologija za prvi razred – skripta')
    c.drawString(60, 40, 'Priredio: Studentski centar')
    c.drawRightString(S - 60, 40, str(i))
    y = V - 100
    for vrsta, tekst in strana:
        if vrsta == 'n':
            y -= 10
            c.setFont('DB', 16)
            c.drawString(60, y, tekst)
            y -= 30
        elif vrsta == 'p':
            y -= 10
        else:
            c.setFont('D', 11)
            # dugačak red se prelama ručno, kao u knjizi
            reci, red = tekst.split(' '), ''
            for r in reci:
                if pdfmetrics.stringWidth(red + ' ' + r, 'D', 11) > S - 120:
                    c.drawString(60, y, red); y -= 15; red = r
                else:
                    red = (red + ' ' + r).strip()
            c.drawString(60, y, red); y -= 15
    c.showPage()
c.save()

c = canvas.Canvas(str(PRIMERI / 'sken.pdf'), pagesize=A4)
for i in range(3):
    c.setFillGray(0.85)
    c.rect(40, 40, S - 80, V - 80, fill=1, stroke=0)
    c.setFillGray(0.3)
    for j in range(30):
        c.rect(70, V - 100 - j * 22, S - 140 - (j % 4) * 40, 8, fill=1, stroke=0)
    c.showPage()
c.save()
import docx
from PIL import Image, ImageDraw, ImageFont
PITANJA = ['Šta je ćelija?', 'Koji su delovi ćelije i koja je uloga svakog?', 'Šta je fotosinteza?']
d = docx.Document()
d.add_heading('Ispitna pitanja iz biologije', 1)
for i, p in enumerate(PITANJA, 1):
    d.add_paragraph(f'{i}. {p}')
d.save(PRIMERI / 'pitanja.docx')

# gradivo.docx: gradivo u Word-u: naslov, podnaslovi, nabrajanje, tabela, ćirilica, i „Literatura“ koja se izbacuje.
d = docx.Document()
d.add_heading('Биологија ћелије', 0)
d.add_heading('Ћелија', 1)
d.add_paragraph('Ћелија је основна јединица грађе и функције живих бића.')
d.add_paragraph('Једро', style='List Bullet')
d.add_paragraph('Митохондрије', style='List Bullet')
d.add_heading('Органеле', 2)
t = d.add_table(rows=2, cols=2)
t.cell(0, 0).text, t.cell(0, 1).text = 'Органела', 'Улога'
t.cell(1, 0).text, t.cell(1, 1).text = 'Рибозом', 'синтеза протеина'
d.add_heading('Литература', 1)
d.add_paragraph('Петровић, П. (2020). Биологија. Београд.')
d.save(PRIMERI / 'gradivo.docx')
# gradivo.doc: isto, u starom Word formatu (Word 97–2003), preko LibreOffice-a.
import subprocess
subprocess.run(['soffice', '--headless', '--convert-to', 'doc', '--outdir', str(PRIMERI), str(PRIMERI / 'gradivo.docx')], check=True)
slika = Image.new('RGB', (900, 300), 'white')
crtez = ImageDraw.Draw(slika)
font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 28)
for i, p in enumerate(PITANJA, 1):
    crtez.text((40, 40 + (i - 1) * 70), f'{i}. {p}', fill='black', font=font)
slika.save(PRIMERI / 'pitanja.png')
print('napravljeno:', *sorted(p.name for p in PRIMERI.iterdir()))
