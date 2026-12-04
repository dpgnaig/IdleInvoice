import { Router } from 'express';
import { z } from 'zod';
import { and, asc, count, desc, eq, like, or } from 'drizzle-orm';
import ExcelJS from 'exceljs';
import multer from 'multer';
import { getDb } from '../db/index.js';
import { auditLogs, customers, invoices, quoteFiles, refreshTokens, taxRegistry, users } from '../db/schema.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, notFound } from '../lib/errors.js';
import { getEnv } from '../env.js';
import { isRegistrationEnabled, setSetting } from '../lib/settings.js';
import { normalizeTaxCode } from '../lib/normalize.js';
import { asyncHandler } from '../middleware/error.js';
import { requireRole } from '../middleware/auth.js';
import { hashPassword } from '../lib/password.js';
import {
  lookupTaxExternal,
  fetchTaxInfo,
  TAX_CACHE,
  type TaxLookupInfo,
} from '../services/tax-lookup.js';
import { getTaxRegistry, getTaxSources } from '../services/tax-registry.js';
import { getSyncStatus, triggerTaxRegistrySync } from '../services/tax-registry-sync.js';
import { readWorkbook } from '../services/excel-import.js';

export type { TaxLookupInfo };

export const adminRouter: Router = Router();
adminRouter.use(requireRole('admin'));

const usersQuery = z.object({
  search: z.string().trim().optional().default(''),
  role: z.enum(['admin', 'accountant']).optional(),
  status: z.enum(['pending', 'active', 'locked']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(20),
});

adminRouter.get(
  '/users',
  asyncHandler(async (req, res) => {
    const q = usersQuery.parse(req.query);
    const db = getDb();
    const conds = [];
    if (q.search) {
      conds.push(or(like(users.email, `%${q.search}%`), like(users.fullName, `%${q.search}%`)));
    }
    if (q.role) conds.push(eq(users.role, q.role));
    if (q.status) conds.push(eq(users.status, q.status));
    const where = conds.length ? and(...conds) : undefined;
    const rows = db
      .select({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        role: users.role,
        status: users.status,
        createdAt: users.createdAt,
        lockedUntil: users.lockedUntil,
      })
      .from(users)
      .where(where)
      .orderBy(desc(users.createdAt))
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize)
      .all();
    const total = db.select({ n: count() }).from(users).where(where).get()?.n ?? 0;
    res.json({
      data: rows,
      pagination: {
        page: q.page,
        pageSize: q.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / q.pageSize)),
      },
    });
  }),
);

const patchUserSchema = z.object({
  fullName: z.string().trim().min(1, 'Họ tên không được để trống').max(255).optional(),
  status: z.enum(['pending', 'active', 'locked']).optional(),
  role: z.enum(['admin', 'accountant']).optional(),
});

adminRouter.patch(
  '/users/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const body = patchUserSchema.parse(req.body);
    if (id === req.user!.id && (body.status === 'locked' || body.role === 'accountant')) {
      throw badRequest('Không thể tự khóa hoặc tự hạ quyền tài khoản của mình');
    }
    const db = getDb();
    const user = db.select().from(users).where(eq(users.id, id)).get();
    if (!user) throw notFound('Không tìm thấy người dùng');
    db.update(users)
      .set({ ...body, failedLoginCount: 0, lockedUntil: null, updatedAt: new Date().toISOString() })
      .where(eq(users.id, id))
      .run();
    writeAudit(req.user!.id, 'update', 'user', id, body);
    res.json({ ok: true });
  }),
);

const resetSchema = z.object({ password: z.string().min(8, 'Mật khẩu mới phải có ít nhất 8 ký tự') });

adminRouter.post(
  '/users/:id/reset-password',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const body = resetSchema.parse(req.body);
    const db = getDb();
    const user = db.select().from(users).where(eq(users.id, id)).get();
    if (!user) throw notFound('Không tìm thấy người dùng');
    db.update(users)
      .set({
        passwordHash: await hashPassword(body.password),
        failedLoginCount: 0,
        lockedUntil: null,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(users.id, id))
      .run();
    // Đăng xuất mọi phiên cũ của user này
    db.delete(refreshTokens).where(eq(refreshTokens.userId, id)).run();
    writeAudit(req.user!.id, 'reset_password', 'user', id, {});
    res.json({ ok: true, message: 'Đã đặt lại mật khẩu' });
  }),
);

adminRouter.delete(
  '/users/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw badRequest('ID người dùng không hợp lệ');
    if (id === req.user!.id) throw badRequest('Không thể tự xóa tài khoản của mình');
    const db = getDb();
    const user = db.select().from(users).where(eq(users.id, id)).get();
    if (!user) throw notFound('Không tìm thấy người dùng');
    // Giữ lại dữ liệu nghiệp vụ/nhật ký, chỉ bỏ liên kết tới user bị xóa (refresh_tokens tự cascade)
    db.transaction((tx) => {
      tx.update(quoteFiles).set({ uploadedBy: null }).where(eq(quoteFiles.uploadedBy, id)).run();
      tx.update(invoices).set({ createdBy: null }).where(eq(invoices.createdBy, id)).run();
      tx.update(auditLogs).set({ userId: null }).where(eq(auditLogs.userId, id)).run();
      tx.delete(users).where(eq(users.id, id)).run();
    });
    writeAudit(req.user!.id, 'delete', 'user', id, { email: user.email });
    res.json({ ok: true });
  }),
);

adminRouter.get(
  '/audit-logs',
  asyncHandler(async (req, res) => {
    const q = z
      .object({
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(200).default(50),
      })
      .parse(req.query);
    const db = getDb();
    const rows = db
      .select()
      .from(auditLogs)
      .orderBy(desc(auditLogs.createdAt))
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize)
      .all();
    const total = db.select({ n: count() }).from(auditLogs).get()?.n ?? 0;
    res.json({
      data: rows,
      pagination: {
        page: q.page,
        pageSize: q.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / q.pageSize)),
      },
    });
  }),
);

adminRouter.get(
  '/settings/registration',
  asyncHandler(async (_req, res) => {
    res.json({ enabled: isRegistrationEnabled() });
  }),
);

adminRouter.put(
  '/settings/registration',
  asyncHandler(async (req, res) => {
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    setSetting('registration_enabled', String(enabled));
    writeAudit(req.user!.id, 'update', 'app_settings', 'registration_enabled', { enabled });
    res.json({ enabled });
  }),
);

/** Trạng thái đồng bộ MST + số liệu: bao nhiêu khách hàng, bao nhiêu MST đã lưu thông tin. */
adminRouter.get(
  '/tax-registry/sync',
  asyncHandler(async (_req, res) => {
    const db = getDb();
    const customerCount = db.select({ n: count() }).from(customers).get()?.n ?? 0;
    const storedCount = db.select({ n: count() }).from(taxRegistry).get()?.n ?? 0;
    res.json({
      ...getSyncStatus(),
      customers: customerCount,
      stored: storedCount,
      delayMs: Number(process.env.TAX_SYNC_DELAY_MS) || 3000,
    });
  }),
);

/** Chạy đồng bộ ngay (không chờ 20:00). Chạy nền, trả về ngay. */
adminRouter.post(
  '/tax-registry/sync',
  asyncHandler(async (req, res) => {
    if (getEnv().TAX_LOOKUP_ENABLED === 'false') throw badRequest('Chức năng tra cứu MST đang tắt');
    const started = triggerTaxRegistrySync();
    if (started) writeAudit(req.user!.id, 'sync', 'tax_registry', 'all', {});
    res.status(started ? 202 : 200).json({ started, ...getSyncStatus() });
  }),
);

const taxImportUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!/\.xlsx$/i.test(file.originalname)) return cb(new Error('Chỉ chấp nhận file .xlsx'));
    cb(null, true);
  },
});

/** Thứ tự cột của file export; import đọc theo đúng thứ tự này. */
const TAX_EXPORT_HEADERS = [
  'Mã số thuế',
  'Tên',
  'Địa chỉ',
  'Tình trạng',
  'Tên viết tắt',
  'Tên quốc tế',
  'Nguồn',
  'Thời điểm tra cứu',
];

/** Xuất toàn bộ bảng tax_registry ra .xlsx để mang sang môi trường khác (prod). */
adminRouter.get(
  '/tax-registry/export',
  asyncHandler(async (req, res) => {
    const rows = getDb().select().from(taxRegistry).orderBy(asc(taxRegistry.taxCode)).all();
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('TaxRegistry');
    ws.addRow(TAX_EXPORT_HEADERS);
    for (const r of rows) {
      const row = ws.addRow([r.taxCode, r.name, r.address, r.status, r.shortName, r.internationalName, r.source, r.fetchedAt]);
      row.getCell(1).numFmt = '@'; // giữ TEXT cho MST
    }
    ws.columns.forEach((c) => {
      c.width = 30;
    });
    writeAudit(req.user!.id, 'export', 'tax_registry', 'all', { count: rows.length });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="TaxRegistry.xlsx"');
    await wb.xlsx.write(res as unknown as Parameters<typeof wb.xlsx.write>[0]);
    res.end();
  }),
);

/**
 * Nhập lại file đã xuất từ /tax-registry/export. Thêm MST mới, cập nhật MST đã có nếu bản trong file
 * mới hơn (theo thời điểm tra cứu); bản trong DB mới hơn hoặc bằng thì giữ nguyên.
 */
adminRouter.post(
  '/tax-registry/import',
  taxImportUpload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw badRequest('Vui lòng chọn file Excel');
    const sheet = (await readWorkbook(req.file.buffer))[0];
    if (!sheet || sheet.rows.length === 0) throw badRequest('File không có dữ liệu');

    const db = getDb();
    const existing = new Map(
      db
        .select({ taxCode: taxRegistry.taxCode, fetchedAt: taxRegistry.fetchedAt })
        .from(taxRegistry)
        .all()
        .map((r) => [r.taxCode, r.fetchedAt] as const),
    );
    const now = new Date().toISOString();
    const seen = new Set<string>();
    const issues: { rowNumber: number; reason: string }[] = [];
    let added = 0;
    let updated = 0;
    let skipped = 0;
    let invalid = 0;

    db.transaction((tx) => {
      sheet.rows.forEach((r, idx) => {
        const cell = (i: number) => (r.cells[i] ?? '').trim();
        if (idx === 0 && /m[ãa]\s*s[ốo]\s*thu[ếe]|^mst$/i.test(cell(0))) return; // dòng tiêu đề

        const taxCode = normalizeTaxCode(cell(0));
        const name = cell(1);
        if (!/^\d{10}(-?\d{3})?$/.test(taxCode) || !name) {
          invalid++;
          if (issues.length < 20) issues.push({ rowNumber: r.rowNumber, reason: 'Thiếu hoặc sai MST/tên' });
          return;
        }
        if (seen.has(taxCode)) {
          skipped++;
          if (issues.length < 20) issues.push({ rowNumber: r.rowNumber, reason: `MST ${taxCode} bị trùng trong file` });
          return;
        }
        seen.add(taxCode);

        const t = Date.parse(cell(7));
        const fetchedAt = Number.isNaN(t) ? now : new Date(t).toISOString();
        const prev = existing.get(taxCode);
        if (prev && prev >= fetchedAt) {
          skipped++;
          return;
        }
        const values = {
          name,
          address: cell(2),
          status: cell(3),
          shortName: cell(4),
          internationalName: cell(5),
          source: cell(6) || 'import',
          fetchedAt,
          updatedAt: now,
        };
        tx.insert(taxRegistry)
          .values({ taxCode, ...values })
          .onConflictDoUpdate({ target: taxRegistry.taxCode, set: values })
          .run();
        if (prev) updated++;
        else added++;
      });
    });

    writeAudit(req.user!.id, 'import', 'tax_registry', 'all', { added, updated, skipped, invalid });
    res.json({ total: added + updated + skipped + invalid, added, updated, skipped, invalid, issues });
  }),
);

export const customersAdminExtras = Router();

/** Tra cứu MST: kiểm tra trong DB trước; nếu chưa có và cho phép thì tra cứu ngoài. */
customersAdminExtras.post(
  '/customers/lookup-tax',
  asyncHandler(async (req, res) => {
    // forceExternal: bỏ qua bản ghi trong DB để luôn lấy thông tin đăng ký từ VietQR (dùng để đối chiếu)
    const { taxCode, forceExternal } = z
      .object({ taxCode: z.string().min(1), forceExternal: z.boolean().optional() })
      .parse(req.body);
    const norm = normalizeTaxCode(taxCode);
    const db = getDb();
    const existing = forceExternal ? undefined : db.select().from(customers).where(eq(customers.taxCode, norm)).get();
    if (existing) {
      res.json({ found: true, inDb: true, customer: existing });
      return;
    }
    if (getEnv().TAX_LOOKUP_ENABLED === 'false') {
      res.json({ found: false, inDb: false, message: 'Chức năng tra cứu MST đang tắt' });
      return;
    }
    const result = await lookupTaxExternal(norm);
    if (result.error) {
      res.json({ found: false, inDb: false, message: result.error });
      return;
    }
    if (!result.info) {
      res.json({ found: false, inDb: false, message: 'Không tìm thấy thông tin mã số thuế này' });
      return;
    }
    res.json({ found: true, inDb: false, info: result.info });
  }),
);

/** Thông tin đăng ký đã lưu trong bảng tax_registry (không gọi dịch vụ ngoài). */
customersAdminExtras.get(
  '/customers/tax-registry/:taxCode',
  asyncHandler(async (req, res) => {
    const row = getTaxRegistry(normalizeTaxCode(String(req.params.taxCode)));
    if (!row) {
      res.json({ found: false });
      return;
    }
    res.json({
      found: true,
      info: {
        taxCode: row.taxCode,
        name: row.name,
        address: row.address,
        status: row.status,
        source: row.source,
        fetchedAt: row.fetchedAt,
      },
      sources: getTaxSources(row.taxCode).map((s) => ({
        source: s.source,
        taxCode: s.taxCode,
        name: s.name,
        address: s.address,
        status: s.status,
        fetchedAt: s.fetchedAt,
      })),
    });
  }),
);

export const __adminInternals = { like, lookupTaxExternal, fetchTaxInfo, TAX_CACHE };
