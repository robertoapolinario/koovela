import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import QRCode from 'qrcode';

/**
 * QR por negócio e por filial (spec 005, T040; research R10; REQ-NEG-044): SVG para tela e PDF A6 para
 * impressão, com a marca Koovela e o nome do negócio, apontando para o slug (`?src=qr`). Como aponta
 * para o slug e não para o endereço, continua válido depois de mudança de endereço (edge case).
 */
const INK = '#22201B';
const A6: [number, number] = [297.64, 419.53];

export async function qrSvg(url: string): Promise<string> {
  return QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 2, color: { dark: INK, light: '#FFFFFF' } });
}

export async function qrPdf(url: string, businessName: string, branchName?: string | null): Promise<Uint8Array> {
  const png = await QRCode.toBuffer(url, { type: 'png', errorCorrectionLevel: 'M', margin: 1, width: 600, color: { dark: INK, light: '#FFFFFF' } });
  const doc = await PDFDocument.create();
  doc.setTitle(`QR · ${businessName}`);
  doc.setProducer('Koovela');
  const page = doc.addPage(A6);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const img = await doc.embedPng(png);
  const ink = rgb(0x22 / 255, 0x20 / 255, 0x1b / 255);
  const [w, h] = A6;
  const size = 200;
  page.drawText('koovela', { x: 24, y: h - 44, size: 22, font: bold, color: ink });
  const title = businessName.length > 34 ? `${businessName.slice(0, 33)}…` : businessName;
  page.drawText(title, { x: 24, y: h - 76, size: 15, font: bold, color: ink });
  if (branchName) page.drawText(branchName.slice(0, 40), { x: 24, y: h - 94, size: 11, font: regular, color: ink });
  page.drawImage(img, { x: (w - size) / 2, y: 92, width: size, height: size });
  page.drawText('Aponte a câmera e agende', { x: 24, y: 60, size: 12, font: regular, color: ink });
  page.drawText(url.replace(/^https?:\/\//, '').replace(/\?src=qr$/, ''), { x: 24, y: 40, size: 9, font: regular, color: ink });
  return doc.save();
}
