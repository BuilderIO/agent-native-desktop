import { encodePrintPdf, type PrintPages } from "./editorPrintPdf";

self.onmessage = async (event: MessageEvent<PrintPages>) => {
  try {
    const pdf = await encodePrintPdf(event.data);
    self.postMessage(pdf, { transfer: [pdf.buffer] });
  } catch {
    self.postMessage(null, { transfer: [] });
  }
};
