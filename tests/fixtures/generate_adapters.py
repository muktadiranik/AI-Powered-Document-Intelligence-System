"""Small, real synthetic adapter fixtures. Never overwrite an existing source fixture."""

import io
import zipfile
from datetime import datetime
from contextlib import closing
from pathlib import Path

import pypdfium2
import xlwt
from openpyxl import Workbook
from PIL import Image, ImageDraw, ImageFilter, ImageFont
from pypdf import PdfReader, PdfWriter
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

ROOT=Path(__file__).resolve().parent / "adapters"


def save(name:str, content:bytes) -> None:
    """Preserve existing fixtures while generating reproducible source bytes."""
    path=ROOT/name
    if not path.exists():path.write_bytes(content)


def digital() -> bytes:
    """A digital page with a real ruled table and known coordinates."""
    output=io.BytesIO();canvas=Canvas(output,pagesize=(600,400),invariant=1)
    canvas.setFont("Helvetica",20);canvas.drawString(40,350,"Invoice INV-DIG-1001")
    canvas.setFont("Helvetica",14)
    for index,text in enumerate(["Supplier Example Limited", "Customer Example Company", "Total USD 123.45"]):canvas.drawString(40,310-index*28,text)
    for x in [40,260,380,550]:canvas.line(x,80,x,210)
    for y in [80,120,165,210]:canvas.line(40,y,550,y)
    for y,text in [(180,"Description"),(140,"Office supplies"),(95,"Service fee")]:canvas.drawString(50,y,text)
    canvas.drawString(280,180,"Quantity");canvas.drawString(400,180,"Amount")
    canvas.drawString(280,140,"2");canvas.drawString(400,140,"100.00")
    canvas.drawString(280,95,"1");canvas.drawString(400,95,"23.45")
    canvas.showPage();canvas.save();return output.getvalue()


def main() -> None:
    """Cover formats, mixtures, geometry, encodings, formula caches and explicit failures."""
    ROOT.mkdir(exist_ok=True)
    font=ImageFont.load_default(size=36)
    scan=Image.new("RGB",(1200,800),"white");draw=ImageDraw.Draw(scan)
    lines=["INVOICE INV-OCR-2047","Example Supplier Limited","Customer Example Company","Office supplies quantity 2","Subtotal USD 100.00","Tax USD 23.45","Total USD 123.45","Payment due 2026-12-31"]
    for index,line in enumerate(lines):draw.text((60,60+index*78),line,font=font,fill="black")
    for name,fmt in [("scan.png","PNG"),("scan.jpg","JPEG")]:
        buffer=io.BytesIO();scan.save(buffer,format=fmt);save(name,buffer.getvalue())
    for name,angle in [("rotated.png",90),("skewed.png",3)]:
        with scan.rotate(angle,expand=True,fillcolor="white") as transformed:
            buffer=io.BytesIO();transformed.save(buffer,format="PNG");save(name,buffer.getvalue())
    blank=Image.new("RGB",(1200,800),"white")
    buffer=io.BytesIO();scan.save(buffer,format="TIFF",save_all=True,append_images=[blank],compression="tiff_deflate");save("frames.tiff",buffer.getvalue())
    buffer=io.BytesIO();blank.save(buffer,format="PNG");save("blank.png",buffer.getvalue())
    poor=Image.new("L",(1200,800),202);ImageDraw.Draw(poor).text((30,50),"unreliable scan",font=font,fill=200)
    with poor.filter(ImageFilter.GaussianBlur(4)) as blurred:
        buffer=io.BytesIO();blurred.save(buffer,format="PNG");save("unreadable.png",buffer.getvalue())
    original=digital();save("digital.pdf",original)
    buffer=io.BytesIO();canvas=Canvas(buffer,pagesize=(600,400),invariant=1)
    canvas.drawImage(ImageReader(scan),0,0,width=600,height=400);canvas.showPage()
    canvas.setFont("Helvetica",18);canvas.drawString(40,370,"Digital header INV-MIX-3001")
    canvas.drawImage(ImageReader(scan),40,25,width=510,height=320);canvas.showPage()
    canvas.showPage();canvas.save();scanned=buffer.getvalue();save("scan-and-mixed.pdf",scanned)
    writer=PdfWriter();writer.add_page(PdfReader(io.BytesIO(original)).pages[0]);writer.append(PdfReader(io.BytesIO(scanned)))
    buffer=io.BytesIO();writer.write(buffer);save("mixed-document.pdf",buffer.getvalue())
    with pypdfium2.PdfDocument(original) as pdf:
        with closing(pdf[0]) as page:
            bitmap=page.render(scale=2)
            try:
                buffer=io.BytesIO();canvas=Canvas(buffer,pagesize=(600,400),invariant=1)
                canvas.drawImage(ImageReader(bitmap.to_pil()),0,0,width=600,height=400)
                canvas.showPage();canvas.save()
                overlay=PdfReader(io.BytesIO(buffer.getvalue())).pages[0]
            finally:bitmap.close()
    # Identical source positions create an existing OCR/digital text layer over a raster.
    writer=PdfWriter();writer.add_page(overlay);writer.pages[0].merge_page(PdfReader(io.BytesIO(original)).pages[0])
    buffer=io.BytesIO();writer.write(buffer);save("overlapping-layers.pdf",buffer.getvalue())
    writer=PdfWriter();writer.add_page(PdfReader(io.BytesIO(scanned)).pages[0].rotate(90))
    buffer=io.BytesIO();writer.write(buffer);save("rotated.pdf",buffer.getvalue())
    writer=PdfWriter();writer.add_page(PdfReader(io.BytesIO(original)).pages[0]);writer.encrypt("fixture-password")
    buffer=io.BytesIO();writer.write(buffer);save("password.pdf",buffer.getvalue())
    save("damaged.pdf",b"%PDF-1.7\ntruncated damaged xref")
    save("damaged.jpg",b"\xff\xd8\xff\xe0unreadable JPEG stream")
    save("damaged.tiff",b"II\x2a\x00\xff\xff\xff\xffbad IFD")
    save("damaged.xlsx",b"PK\x03\x04broken ZIP")
    save("damaged.xls",bytes.fromhex("d0cf11e0a1b11ae1")+b"broken OLE")
    save("damaged.csv",b'name,total\n"unclosed,123\n')
    save("utf16.csv","supplier;total;date\nMüller;1.234,56;31/12/2026\n\nsupplier;total;date\n".encode("utf-16"))
    save("cp1252.csv","supplier;total\nMüller;123,45\n".encode("cp1252"))
    workbook=Workbook();sheet=workbook.active;assert sheet is not None;sheet.title="Business raw"
    sheet.merge_cells("A1:E1");sheet["A1"]="Raw workbook observations"
    sheet.append(["supplier","quantity","subtotal","tax","total"])
    sheet.append(["Müller",2,"1.234,56","23,45","=C3+D3"])
    sheet.append([None]*5);sheet.append(["supplier","quantity","subtotal","tax","total"])
    dates=workbook.create_sheet("Dates");dates.append(["native_date","ambiguous_date","identifier"]);dates.append([datetime(2026,12,31),"01/02/2026","000123"]);dates["A2"].number_format="dd/mm/yyyy"
    buffer=io.BytesIO();workbook.save(buffer);base=buffer.getvalue();save("provenance.xlsx",base)
    for filename,contents in [("macro.xlsx",{"xl/vbaProject.bin":b"inert test bytes"}),("external.xlsx",{"xl/externalLinks/externalLink1.xml":b'<externalLink xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>'})]:
        output=io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(base)) as source,zipfile.ZipFile(output,"w",compression=zipfile.ZIP_DEFLATED) as target:
            for item in source.infolist():target.writestr(item,source.read(item.filename))
            for name,data in contents.items():target.writestr(name,data)
        save(filename,output.getvalue())
    output=io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(base)) as source,zipfile.ZipFile(output,"w",compression=zipfile.ZIP_DEFLATED) as target:
        for item in source.infolist():
            data=source.read(item.filename)
            if item.filename=="xl/worksheets/sheet1.xml":data=data.replace(b"<f>C3+D3</f><v />",b"<f>C3+D3</f><v>1258.01</v>")
            target.writestr(item,data)
    save("cached-formula.xlsx",output.getvalue())
    from openpyxl.worksheet.formula import ArrayFormula
    array_book=Workbook();array_sheet=array_book.active;array_sheet['A1']=1;array_sheet['A2']=2;array_sheet['B1']=ArrayFormula(ref='B1',text='=SUM(A1:A2)')
    buffer=io.BytesIO();array_book.save(buffer);save('array-formula.xlsx',buffer.getvalue());array_book.close()
    output=io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(base)) as source,zipfile.ZipFile(output,'w',compression=zipfile.ZIP_DEFLATED) as target:
        for item in source.infolist():
            content=source.read(item.filename)
            if item.filename=='xl/worksheets/sheet1.xml':content=content.replace(b'ref="A1:E5"',b'ref="A1:A1"')
            target.writestr(item,content)
    save('incorrect-dimensions.xlsx',output.getvalue())
    legacy=xlwt.Workbook();sheet_xls=legacy.add_sheet("Legacy raw");sheet_xls.write_merge(0,0,0,4,"Raw XLS observations")
    for col,value in enumerate(["supplier","quantity","subtotal","tax","total"]):sheet_xls.write(1,col,value)
    for col,value in enumerate(["Example",2,100.00,23.45,xlwt.Formula("SUM(C3:D3)")]):sheet_xls.write(2,col,value)
    sheet_xls.write(3,0,datetime(2026,12,31),xlwt.easyxf(num_format_str="DD/MM/YYYY"))
    for col,value in enumerate(["supplier","quantity","subtotal","tax","total"]):sheet_xls.write(5,col,value)
    buffer=io.BytesIO();legacy.save(buffer);save("provenance.xls",buffer.getvalue())
    scan.close();blank.close();poor.close();print(f"Adapter fixtures available in {ROOT}")


if __name__=="__main__":main()
