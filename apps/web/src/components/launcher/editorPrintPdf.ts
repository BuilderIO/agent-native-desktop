import { PDFDocument, degrees } from "pdf-lib";
import type { PrintableSheet, PrintPaper } from "./editorPrint";

export interface PrintPages {
  readonly title: string;
  readonly paper: PrintPaper;
  readonly sheets: readonly PrintableSheet[];
}

// Only pass freshly encoded pages to the system viewer, never executable guest PDF content.
export async function encodePrintPdf({ title, paper, sheets }: PrintPages) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(title);
  for (const sheet of sheets) {
    const { widthPt, heightPt } = sheet.turned ? paper : sheet;
    const page = pdf.addPage([widthPt, heightPt]);
    const image = await pdf.embedPng(sheet.png);
    page.drawImage(
      image,
      sheet.turned
        ? {
            x: 0,
            y: heightPt,
            width: heightPt,
            height: widthPt,
            rotate: degrees(-90),
          }
        : { width: widthPt, height: heightPt },
    );
    await image.embed();
  }
  return pdf.save();
}
