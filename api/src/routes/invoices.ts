import { Router } from 'express';
import { z } from 'zod';
import { and, count, desc, eq, inArray, like, or, sql } from 'drizzle-orm';
import { getDb } from '../db/index.js';
import {
  customers,
  invoiceLines,
  invoices,
  products,
  quotes,
  users,
} from '../db/schema.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { asyncHandler } from '../middleware/error.js';
import { requireRole } from '../middleware/auth.js';
import {
  duplicateCheck,
  lastPrice,
  taxToDb,
} from '../services/quotes.js';
import { exportInvoicesXlsx, type ExportInvoice } from '../services/invoice-export.js';
import { normalizeCode } from '../lib/normalize.js';

export const invoicesRouter: Router = Router();

const lineSchema = z.object({
  productId: z.number().int().positive('Vui lòng chọn hàng hóa'),
  qty: z.number().positive('Số lượng phải > 0'),
  unitPrice: z.number().int().min(0, 'Đơn giá phải >= 0'),
  taxRate: z.union([z.number().min(0).max(1), z.literal('KCT'), z.literal('KKKNT')]),
});

const invoiceBody = z.object({
  customerId: z.number().int().positive(),
  paymentMethod: z.string().trim().default('Chuyển khoản'),
  lines: z.array(lineSchema).min(1, 'Hóa đơn phải có ít nhất một dòng hàng'),
});

const listQuery = z.object({
  status: z.enum(['draft', 'exported']).optional(),
  customerId: z.coerce.number().int().optional(),
  search: z.string().trim().optional().default(''),
  from: z.string().optional(),
  to: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(20),
});

/** Điều kiện lọc dùng chung cho danh sách và tra toàn bộ ID khớp bộ lọc (để xuất Excel không bị giới hạn theo trang). */
function invoiceFilterConds(req: { user?: { id: number; role: string } }, q: z.infer<typeof listQuery>) {
  const conds = [];
  if (req.user!.role !== 'admin') conds.push(eq(invoices.createdBy, req.user!.id));
  if (q.status) conds.push(eq(invoices.status, q.status));
  if (q.customerId) conds.push(eq(invoices.customerId, q.customerId));
  if (q.from) conds.push(sql`${invoices.createdAt} >= ${q.from}`);
  if (q.to) conds.push(sql`${invoices.createdAt} <= ${q.to}`);
  if (q.search) {
    const db = getDb();
    const term = `%${q.search}%`;
    const matchingCustomerIds = db
      .select({ id: customers.id })
      .from(customers)
      .where(or(like(customers.name, term), like(customers.taxCode, term)))
      .all()
      .map((r) => r.id);
    conds.push(matchingCustomerIds.length ? inArray(invoices.customerId, matchingCustomerIds) : sql`0`);
  }
  return conds.length ? and(...conds) : undefined;
}

function invoiceDetail(db: ReturnType<typeof getDb>, id: number) {
  const inv = db.select().from(invoices).where(eq(invoices.id, id)).get();
  if (!inv) return null;
  const customer = db.select().from(customers).where(eq(customers.id, inv.customerId)).get();
  const lines = db
    .select({
      id: invoiceLines.id,
      productId: invoiceLines.productId,
      qty: invoiceLines.qty,
      unitPrice: invoiceLines.unitPrice,
      taxRate: invoiceLines.taxRate,
      taxRateCode: invoiceLines.taxRateCode,
      sortOrder: invoiceLines.sortOrder,
      code: products.code,
      name: products.name,
      unit: products.unit,
    })
    .from(invoiceLines)
    .innerJoin(products, eq(invoiceLines.productId, products.id))
    .where(eq(invoiceLines.invoiceId, id))
    .orderBy(invoiceLines.sortOrder)
    .all();
  const subtotal = lines.reduce((s, l) => s + l.qty * l.unitPrice, 0);
  const vat = lines.reduce((s, l) => s + l.qty * l.unitPrice * (l.taxRate || 0), 0);
  return { ...inv, customer, lines, subtotal, vat, total: subtotal + vat };
}

invoicesRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const q = listQuery.parse(req.query);
    const db = getDb();
    const where = invoiceFilterConds(req, q);
    const rows = db
      .select()
      .from(invoices)
      .where(where)
      .orderBy(desc(invoices.createdAt))
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize)
      .all();
    const total = db.select({ n: count() }).from(invoices).where(where).get()?.n ?? 0;
    const data = rows.map((inv) => {
      const cust = db.select().from(customers).where(eq(customers.id, inv.customerId)).get();
      const lineCount =
        db.select({ n: count() }).from(invoiceLines).where(eq(invoiceLines.invoiceId, inv.id)).get()?.n ?? 0;
      const sums = db
        .select({
          subtotal: sql<number>`COALESCE(SUM(${invoiceLines.qty} * ${invoiceLines.unitPrice}), 0)`,
        })
        .from(invoiceLines)
        .where(eq(invoiceLines.invoiceId, inv.id))
        .get();
      return {
        ...inv,
        customerName: cust?.name ?? '',
        customerTaxCode: cust?.taxCode ?? '',
        lineCount,
        subtotal: sums?.subtotal ?? 0,
      };
    });
    res.json({
      data,
      pagination: {
        page: q.page,
        pageSize: q.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / q.pageSize)),
      },
    });
  }),
);

/** Toàn bộ ID hóa đơn khớp bộ lọc hiện tại — dùng cho "Chọn tất cả" khi xuất Excel
 * (phải đứng trước /:id). Bảng chỉ hiện một trang nhưng xuất không được giới hạn theo trang. */
invoicesRouter.get(
  '/ids',
  asyncHandler(async (req, res) => {
    const q = listQuery.parse(req.query);
    const where = invoiceFilterConds(req, q);
    const rows = getDb().select({ id: invoices.id }).from(invoices).where(where).all();
    res.json({ ids: rows.map((r) => r.id) });
  }),
);

const statsQuery = z.object({ unit: z.enum(['day', 'month']).default('day') });
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

/** Số hóa đơn đã xuất theo ngày (30 ngày gần nhất) hoặc theo tháng (12 tháng gần nhất), tính theo giờ GMT+7
 * (phải đứng trước /:id). Người dùng thường chỉ thấy hóa đơn do mình tạo. */
invoicesRouter.get(
  '/stats',
  asyncHandler(async (req, res) => {
    const { unit } = statsQuery.parse(req.query);
    const span = unit === 'day' ? 30 : 12;
    const keyLen = unit === 'day' ? 10 : 7;
    const vnNow = new Date(Date.now() + VN_OFFSET_MS);
    const labels: string[] = [];
    for (let i = span - 1; i >= 0; i--) {
      const d =
        unit === 'day'
          ? new Date(Date.UTC(vnNow.getUTCFullYear(), vnNow.getUTCMonth(), vnNow.getUTCDate() - i))
          : new Date(Date.UTC(vnNow.getUTCFullYear(), vnNow.getUTCMonth() - i, 1));
      labels.push(d.toISOString().slice(0, keyLen));
    }
    const first = labels[0]!;
    const sinceIso = new Date(Date.parse(unit === 'day' ? first : `${first}-01`) - VN_OFFSET_MS).toISOString();

    const conds = [eq(invoices.status, 'exported'), sql`${invoices.exportedAt} >= ${sinceIso}`];
    if (req.user!.role !== 'admin') conds.push(eq(invoices.createdBy, req.user!.id));
    const rows = getDb()
      .select({ at: invoices.exportedAt })
      .from(invoices)
      .where(and(...conds))
      .all();

    const counts = new Map<string, number>();
    for (const r of rows) {
      if (!r.at) continue;
      const key = new Date(Date.parse(r.at) + VN_OFFSET_MS).toISOString().slice(0, keyLen);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const data = labels.map((date) => ({ date, count: counts.get(date) ?? 0 }));
    res.json({ unit, total: data.reduce((s, d) => s + d.count, 0), data });
  }),
);

invoicesRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const db = getDb();
    const detail = invoiceDetail(db, id);
    if (!detail) throw notFound('Không tìm thấy hóa đơn');
    if (req.user!.role !== 'admin' && detail.createdBy !== req.user!.id) {
      throw notFound('Không tìm thấy hóa đơn');
    }
    res.json(detail);
  }),
);

invoicesRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const body = invoiceBody.parse(req.body);
    const db = getDb();
    const customer = db.select().from(customers).where(eq(customers.id, body.customerId)).get();
    if (!customer) throw badRequest('Không tìm thấy khách hàng');
    for (const l of body.lines) {
      const p = db.select().from(products).where(eq(products.id, l.productId)).get();
      if (!p) throw badRequest(`Không tìm thấy hàng hóa id=${l.productId}`);
    }
    const now = new Date().toISOString();
    const created = db
      .insert(invoices)
      .values({
        customerId: body.customerId,
        paymentMethod: body.paymentMethod,
        status: 'draft',
        createdBy: req.user!.id,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    body.lines.forEach((l, i) => {
      db.insert(invoiceLines)
        .values({
          invoiceId: created.id,
          productId: l.productId,
          qty: l.qty,
          unitPrice: l.unitPrice,
          taxRate: typeof l.taxRate === 'number' ? l.taxRate : 0,
          taxRateCode: typeof l.taxRate === 'number' ? null : l.taxRate,
          sortOrder: i,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    });
    writeAudit(req.user!.id, 'create', 'invoice', created.id, { lines: body.lines.length });
    res.status(201).json(invoiceDetail(db, created.id));
  }),
);

invoicesRouter.put(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const body = invoiceBody.parse(req.body);
    const db = getDb();
    const inv = db.select().from(invoices).where(eq(invoices.id, id)).get();
    if (!inv) throw notFound('Không tìm thấy hóa đơn');
    if (req.user!.role !== 'admin' && inv.createdBy !== req.user!.id) {
      throw notFound('Không tìm thấy hóa đơn');
    }
    if (inv.status === 'exported' && req.user!.role !== 'admin') {
      throw conflict('Hóa đơn đã xuất, không thể sửa. Vui lòng liên hệ quản trị viên.');
    }
    const now = new Date().toISOString();
    db.update(invoices)
      .set({ customerId: body.customerId, paymentMethod: body.paymentMethod, updatedAt: now })
      .where(eq(invoices.id, id))
      .run();
    db.delete(invoiceLines).where(eq(invoiceLines.invoiceId, id)).run();
    body.lines.forEach((l, i) => {
      db.insert(invoiceLines)
        .values({
          invoiceId: id,
          productId: l.productId,
          qty: l.qty,
          unitPrice: l.unitPrice,
          taxRate: typeof l.taxRate === 'number' ? l.taxRate : 0,
          taxRateCode: typeof l.taxRate === 'number' ? null : l.taxRate,
          sortOrder: i,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    });
    writeAudit(req.user!.id, 'update', 'invoice', id, {});
    res.json(invoiceDetail(db, id));
  }),
);

invoicesRouter.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const db = getDb();
    const inv = db.select().from(invoices).where(eq(invoices.id, id)).get();
    if (!inv) throw notFound('Không tìm thấy hóa đơn');
    if (req.user!.role !== 'admin' && inv.createdBy !== req.user!.id) {
      throw notFound('Không tìm thấy hóa đơn');
    }
    db.delete(invoiceLines).where(eq(invoiceLines.invoiceId, id)).run();
    db.delete(invoices).where(eq(invoices.id, id)).run();
    writeAudit(req.user!.id, 'delete', 'invoice', id, {});
    res.json({ ok: true });
  }),
);

invoicesRouter.get(
  '/:id/duplicate-check',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    res.json({ warnings: duplicateCheck(id) });
  }),
);

const exportSchema = z.object({ ids: z.array(z.number().int().positive()).min(1).max(5000) });

invoicesRouter.post(
  '/export',
  asyncHandler(async (req, res) => {
    const { ids } = exportSchema.parse(req.body);
    const db = getDb();
    const items: ExportInvoice[] = [];
    for (const id of ids) {
      const inv = db.select().from(invoices).where(eq(invoices.id, id)).get();
      if (!inv) throw notFound(`Không tìm thấy hóa đơn id=${id}`);
      if (req.user!.role !== 'admin' && inv.createdBy !== req.user!.id) {
        throw notFound(`Không tìm thấy hóa đơn id=${id}`);
      }
      const cust = db.select().from(customers).where(eq(customers.id, inv.customerId)).get();
      if (!cust) throw badRequest(`Hóa đơn id=${id} thiếu khách hàng`);
      const lines = db
        .select({
          code: products.code,
          name: products.name,
          unit: products.unit,
          qty: invoiceLines.qty,
          unitPrice: invoiceLines.unitPrice,
          taxRate: invoiceLines.taxRate,
          taxRateCode: invoiceLines.taxRateCode,
        })
        .from(invoiceLines)
        .innerJoin(products, eq(invoiceLines.productId, products.id))
        .where(eq(invoiceLines.invoiceId, id))
        .orderBy(invoiceLines.sortOrder)
        .all();
      if (!lines.length) throw badRequest(`Hóa đơn id=${id} chưa có dòng hàng`);
      items.push({
        customer: {
          taxCode: cust.taxCode,
          buyerName: cust.buyerName,
          name: cust.name,
          address: cust.address,
          email: cust.email,
          bankAccount: cust.bankAccount,
          budgetUnitCode: cust.budgetUnitCode,
        },
        paymentMethod: inv.paymentMethod,
        lines: lines.map((l) => ({
          productCode: l.code,
          productName: l.name,
          unit: l.unit,
          qty: l.qty,
          unitPrice: l.unitPrice,
          taxRate: l.taxRateCode ?? l.taxRate,
        })),
      });
    }
    const now = new Date().toISOString();
    for (const id of ids) {
      db.update(invoices).set({ status: 'exported', exportedAt: now, updatedAt: now }).where(eq(invoices.id, id)).run();
    }
    writeAudit(req.user!.id, 'export', 'invoice', ids.join(','), { count: ids.length });
    await exportInvoicesXlsx(items, res);
  }),
);


export const __invoicesInternals = { and, count, desc, inArray, like, or, sql, taxToDb, users, quotes };
