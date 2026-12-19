"""Regenerate the offline QA corpus. Requires Python, PyMuPDF, python-pptx and LibreOffice."""
from pathlib import Path
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
import textwrap

import fitz
from pptx import Presentation

studies = json.loads(Path(__file__).with_name("studies.json").read_text(encoding="utf-8"))
out = Path(sys.argv[1]).resolve()
out.mkdir(parents=True, exist_ok=False)
records = {}

def save_pdf(name, info):
    doc = fitz.open()
    blocks = []
    title = info["title"]
    count = max(b[1] for b in info["blocks"])
    for number in range(1, count + 1):
        p = doc.new_page(width=600, height=800)
        p.insert_text((48, 55), "PIANPIAN    /    FICTIONAL RESEARCH     " + str(info["year"]), fontsize=10, color=(0.05, .43, .42))
        p.insert_text((48, 112), title, fontsize=22, fontname="hebo")
        p.draw_line((48, 142), (552,142),color=(.78,.84,.84))
        y=190
        for bid, page, kind, text in info["blocks"]:
            if page != number:
                continue
            p.insert_text((48,y), bid.upper(), fontsize=10, color=(.35,.43,.42))
            top=y+13
            lines = textwrap.wrap(text, width=66, break_on_hyphens=False)
            bottom=top+len(lines)*22+12
            if kind == "table":
                p.draw_rect((46,top-3,554,bottom+4),width=1,color=(.2,.57,.55),fill=(.95,.98,.97))
            p.insert_text((55,top+17), "\n".join(lines), fontsize=13, lineheight=1.55)
            bbox = [46/600,(top-3)/800,554/600,(bottom+4)/800]
            blocks.append(dict(id=bid, pageNumber=number, order=len(blocks), kind=kind, text=text,
                               bbox=bbox, pageBounds=[dict(pageNumber=number,bbox=bbox)]))
            y=bottom+54
        p.insert_text((48,756), f"Synthetic teaching material     /     {number} of {count}", fontsize=10)
    f=out/name
    doc.set_metadata({"title":title, "author":"Example " + name[0]})
    doc.save(f,no_new_id=True)
    doc.close()
    with fitz.open(f) as check:
        for block in blocks:
            text=check[block['pageNumber']-1].get_text()
            assert " ".join(block['text'].split()) in " ".join(text.split()), (block['text'],text)
    records[name]=dict(title=title,pageCount=count,blocks=blocks)

for label, info in studies.items():
    if info['blocks']:
        save_pdf(label+" "+info["title"]+".pdf",info)
for n in range(1,9):
    save_pdf(f'Practice-{n}.pdf',{"title":f"Research design {n}", "year":2020+n,"blocks":[["intro",1,"paragraph",f"Exercise {n}. Review how the outcome and predictor are measured in different studies."]]})
save_pdf("Appendix.pdf",{"title":"Methods and appendix","year":2024,
    "blocks":[[f"p{n}",n,"paragraph","The background describes the context of this assignment. "*5] for n in range(1,661)] +
             [["test",661,"paragraph","Only in this appendix do we disclose the test sample: 2018 to 2019."]]})
shutil.copyfile(out/"A Daily Signals.pdf",out/"Repeat.pdf")
(out/"Broken.pdf").write_bytes(b"%PDF-1.7\n")
with tempfile.TemporaryDirectory() as tmp:
    for i in (1,2,3):
        pres=Presentation()
        slide=pres.slides.add_slide(pres.slide_layouts[1])
        title=f"Measurement {i}"
        body="Estimate the time horizon of a news sentiment signal."
        slide.shapes.title.text=title
        slide.placeholders[1].text=body
        name=f"Seminar-{i}.pptx"
        pres.save((Path(tmp) if i==3 else out)/name)
        if i==3:
            soffice=shutil.which("soffice") or r"C:\Program Files\LibreOffice\program\soffice.exe"
            subprocess.run([soffice,"-env:UserInstallation="+(Path(tmp)/"profile").as_uri(),"--headless","--convert-to","ppt:MS PowerPoint 97","--outdir",str(out),str(Path(tmp)/name)],check=True,timeout=90)
            name="Seminar-3.ppt"
            assert (out/name).read_bytes().startswith(bytes.fromhex("D0CF11E0"))
        blocks=[dict(id="heading",kind="heading",order=0,pageNumber=1,text=title,bbox=[.05,.06,.9,.19]),
                dict(id="method",kind="paragraph",order=1,pageNumber=1,text=body)]
        if i!=2:
            blocks[-1]['bbox']=[.06,.23,.9,.42]
        records[name]=dict(title=title,pageCount=1,blocks=blocks)
fixtures={hashlib.sha256((out/k).read_bytes()).hexdigest():dict(name=k,**value) for k,value in records.items()}
assert len(fixtures)==len(records)
(out/'expected.json').write_text(json.dumps(fixtures,ensure_ascii=False),encoding='utf8')
(out/'references.json').write_text(json.dumps([studies["C"],studies["F"]],indent=2,ensure_ascii=False),encoding="utf8")
print(out,len(fixtures),'documents, plus duplicate, malformed PDF and two metadata records')
