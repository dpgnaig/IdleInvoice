import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ExcelJS from 'exceljs';
import type { Response } from 'express';

export interface ExportInvoiceLine {
  productCode: string;
  productName: string;
  unit: string;
  qty: number;
  unitPrice: number;
  taxRate: number | string;
}

export interface ExportInvoice {
  customer: {
    taxCode: string;
    buyerName: string;
    name: string;
    address: string;
    email: string;
    bankAccount: string;
    budgetUnitCode: string;
  };
  bankName?: string;
  paymentMethod: string;
  lines: ExportInvoiceLine[];
}

/** Số cột dữ liệu của template (Masothue ... MaQHNS = A..R); cột S:T là bảng chú giải, không đụng tới. */
const DATA_COLS = 18;
/** Hàng mẫu dùng làm chuẩn định dạng cho mọi hàng dữ liệu (hàng trống, định dạng sạch). */
const STYLE_ROW = 4;
const TEMPLATE_NAME = 'TempLaploHD_CA2.xlsx';

/** Đường dẫn template: INVOICE_TEMPLATE_PATH, hoặc file cạnh thư mục chạy API (Docker), hoặc ở gốc repo (dev). */
function templatePath(): string {
  const candidates = [
    process.env.INVOICE_TEMPLATE_PATH,
    resolve(process.cwd(), TEMPLATE_NAME),
    resolve(process.cwd(), '..', TEMPLATE_NAME),
  ].filter((p): p is string => Boolean(p));
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error(`Không tìm thấy file mẫu xuất Excel ${TEMPLATE_NAME} (đã thử: ${candidates.join(', ')})`);
  return found;
}

/** ThueGTGT xuất dạng chữ ("8%", "KCT", "KKKNT"), không phải số. */
function taxText(v: number | string): string {
  if (v === 'KCT' || v === 'KKKNT') return v;
  const n = Number(v);
  const pct = n >= 1 ? n : n * 100; // phòng khi lưu 8 thay vì 0.08
  return `${Math.round(pct * 100) / 100}%`;
}

/**
 * Điền dữ liệu vào file mẫu TempLaploHD_CA2.xlsx (nạp từ đĩa mỗi lần xuất, không sửa file gốc, không dựng
 * workbook mới): xóa dữ liệu mẫu ở A:R, giữ nguyên header, định dạng, cột S:T (chú giải) và ô gộp.
 * Mỗi dòng hàng lặp đầy đủ thông tin khách; giữa các hóa đơn chèn 1 dòng trống.
 */
export async function exportInvoicesXlsx(invs: ExportInvoice[], res: Response): Promise<void> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync(templatePath()) as unknown as ArrayBuffer);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error('File mẫu xuất Excel không có sheet nào');

  // Chụp định dạng chuẩn từng cột trước khi xóa dữ liệu mẫu
  const styles = Array.from({ length: DATA_COLS }, (_, i) => structuredClone(ws.getRow(STYLE_ROW).getCell(i + 1).style));

  // Xóa dữ liệu mẫu (chỉ giá trị, giữ định dạng) ở A:R từ hàng 2
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    for (let c = 1; c <= DATA_COLS; c++) row.getCell(c).value = null;
  }

  let rowNo = 2;
  const put = (values: Array<string | number | null>) => {
    const row = ws.getRow(rowNo++);
    for (let c = 0; c < DATA_COLS; c++) {
      const cell = row.getCell(c + 1);
      cell.value = values[c] ?? null;
      cell.style = structuredClone(styles[c]!);
    }
  };

  invs.forEach((inv, invIdx) => {
    inv.lines.forEach((l) => {
      put([
        inv.customer.taxCode,
        inv.customer.buyerName,
        inv.customer.name,
        inv.customer.address,
        inv.customer.email,
        inv.customer.bankAccount,
        '',
        inv.bankName ?? '',
        inv.paymentMethod,
        l.productCode,
        l.productName,
        '1',
        l.unit,
        l.qty,
        l.unitPrice,
        taxText(l.taxRate),
        '',
        inv.customer.budgetUnitCode,
      ]);
    });
    if (invIdx < invs.length - 1) put([]); // 1 dòng trống
  });

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="mau_hd_export.xlsx"');
  await wb.xlsx.write(res as unknown as Parameters<typeof wb.xlsx.write>[0]);
  res.end();
}