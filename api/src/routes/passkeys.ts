import crypto from 'node:crypto';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { getDb } from '../db/index.js';
import { passkeys, users } from '../db/schema.js';
import { getEnv } from '../env.js';
import { writeAudit } from '../lib/audit.js';
import { AppError, badRequest, forbidden, notFound, unauthorized } from '../lib/errors.js';
import { asyncHandler } from '../middleware/error.js';
import { requireAuth } from '../middleware/auth.js';
import { issueTokens } from '../services/tokens.js';
import { setRefreshCookie } from './auth.js';

const RP_NAME = 'QuoteFlow';
const CHALLENGE_TTL_MS = 5 * 60_000;

/** Origin hợp lệ của trang web; mặc định lấy từ CORS_ORIGIN, đổi bằng WEBAUTHN_ORIGIN (phân tách bằng dấu phẩy). */
function relyingParty() {
  const origins = (process.env.WEBAUTHN_ORIGIN || getEnv().CORS_ORIGIN)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const rpID = process.env.WEBAUTHN_RP_ID || new URL(origins[0] ?? 'http://localhost').hostname;
  return { origins, rpID };
}

const challenges = new Map<string, { challenge: string; userId?: number; exp: number }>();

function putChallenge(challenge: string, userId?: number): string {
  const now = Date.now();
  for (const [k, v] of challenges) if (v.exp < now) challenges.delete(k);
  const id = crypto.randomUUID();
  challenges.set(id, { challenge, userId, exp: now + CHALLENGE_TTL_MS });
  return id;
}

/** Mỗi challenge chỉ dùng được một lần. */
function takeChallenge(id: string, userId?: number): string {
  const c = challenges.get(id);
  challenges.delete(id);
  if (!c || c.exp < Date.now() || c.userId !== userId) {
    throw badRequest('Phiên xác thực passkey đã hết hạn, vui lòng thử lại');
  }
  return c.challenge;
}

const parseTransports = (raw: string): never[] => {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? (v as never[]) : [];
  } catch {
    return [];
  }
};

const limiter = rateLimit({
  skip: () => getEnv().NODE_ENV === 'test',
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Quá nhiều yêu cầu, vui lòng thử lại sau 15 phút' },
});

const responseSchema = z.record(z.unknown());
const verifySchema = z.object({
  challengeId: z.string().min(1),
  response: responseSchema,
  name: z.string().trim().max(100).optional(),
});

export const passkeyRouter: Router = Router();
passkeyRouter.use(limiter);

/** Passkey của chính người dùng đang đăng nhập. */
passkeyRouter.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const rows = getDb()
      .select({
        id: passkeys.id,
        name: passkeys.name,
        createdAt: passkeys.createdAt,
        lastUsedAt: passkeys.lastUsedAt,
      })
      .from(passkeys)
      .where(eq(passkeys.userId, req.user!.id))
      .orderBy(desc(passkeys.createdAt))
      .all();
    res.json({ data: rows });
  }),
);

passkeyRouter.delete(
  '/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw badRequest('ID passkey không hợp lệ');
    const db = getDb();
    const row = db
      .select()
      .from(passkeys)
      .where(and(eq(passkeys.id, id), eq(passkeys.userId, req.user!.id)))
      .get();
    if (!row) throw notFound('Không tìm thấy passkey');
    db.delete(passkeys).where(eq(passkeys.id, id)).run();
    writeAudit(req.user!.id, 'delete', 'passkey', id, {});
    res.json({ ok: true });
  }),
);

passkeyRouter.post(
  '/register/options',
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = getDb();
    const user = db.select().from(users).where(eq(users.id, req.user!.id)).get();
    if (!user) throw notFound('Không tìm thấy tài khoản');
    const existing = db.select().from(passkeys).where(eq(passkeys.userId, user.id)).all();
    const { rpID } = relyingParty();
    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID,
      userName: user.email,
      userDisplayName: user.fullName,
      userID: new TextEncoder().encode(String(user.id)),
      attestationType: 'none',
      excludeCredentials: existing.map((c) => ({
        id: c.credentialId,
        transports: parseTransports(c.transports),
      })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
    });
    res.json({ challengeId: putChallenge(options.challenge, user.id), options });
  }),
);

passkeyRouter.post(
  '/register/verify',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = verifySchema.parse(req.body);
    const expectedChallenge = takeChallenge(body.challengeId, req.user!.id);
    const { origins, rpID } = relyingParty();
    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response: body.response as never,
        expectedChallenge,
        expectedOrigin: origins,
        expectedRPID: rpID,
      });
    } catch {
      throw badRequest('Không xác minh được passkey');
    }
    if (!verification.verified) throw badRequest('Không xác minh được passkey');
    const { credential } = verification.registrationInfo;
    const now = new Date().toISOString();
    const created = getDb()
      .insert(passkeys)
      .values({
        userId: req.user!.id,
        credentialId: credential.id,
        publicKey: Buffer.from(credential.publicKey).toString('base64url'),
        counter: credential.counter,
        transports: JSON.stringify(credential.transports ?? []),
        name: body.name || 'Passkey',
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: passkeys.id })
      .get();
    writeAudit(req.user!.id, 'create', 'passkey', created.id, {});
    res.status(201).json({ ok: true, id: created.id });
  }),
);

/** Đăng nhập bằng passkey không cần nhập email (credential có thể tìm lại, trình duyệt tự gợi ý tài khoản). */
passkeyRouter.post(
  '/login/options',
  asyncHandler(async (_req, res) => {
    const { rpID } = relyingParty();
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'preferred' });
    res.json({ challengeId: putChallenge(options.challenge), options });
  }),
);

passkeyRouter.post(
  '/login/verify',
  asyncHandler(async (req, res) => {
    const body = verifySchema.parse(req.body);
    const expectedChallenge = takeChallenge(body.challengeId);
    const generic = () => unauthorized('Passkey không hợp lệ');
    const credentialId = body.response.id;
    if (typeof credentialId !== 'string') throw generic();

    const db = getDb();
    const pk = db.select().from(passkeys).where(eq(passkeys.credentialId, credentialId)).get();
    if (!pk) throw generic();

    const { origins, rpID } = relyingParty();
    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response: body.response as never,
        expectedChallenge,
        expectedOrigin: origins,
        expectedRPID: rpID,
        credential: {
          id: pk.credentialId,
          publicKey: new Uint8Array(Buffer.from(pk.publicKey, 'base64url')),
          counter: pk.counter,
          transports: parseTransports(pk.transports),
        },
      });
    } catch {
      throw generic();
    }
    if (!verification.verified) throw generic();

    const user = db.select().from(users).where(eq(users.id, pk.userId)).get();
    if (!user) throw generic();
    if (user.lockedUntil && new Date(user.lockedUntil).getTime() > Date.now()) {
      throw new AppError(423, 'Tài khoản tạm khóa do đăng nhập sai nhiều lần, vui lòng thử lại sau');
    }
    if (user.status === 'pending') throw forbidden('Tài khoản đang chờ quản trị viên duyệt');
    if (user.status === 'locked') throw forbidden('Tài khoản đã bị khóa');

    const now = new Date().toISOString();
    db.update(passkeys)
      .set({ counter: verification.authenticationInfo.newCounter, lastUsedAt: now, updatedAt: now })
      .where(eq(passkeys.id, pk.id))
      .run();
    db.update(users)
      .set({ failedLoginCount: 0, lockedUntil: null, updatedAt: now })
      .where(eq(users.id, user.id))
      .run();

    const authUser = { id: user.id, email: user.email, role: user.role, fullName: user.fullName };
    const issued = issueTokens(authUser, { userAgent: req.headers['user-agent'], ip: req.ip });
    setRefreshCookie(res, issued.refreshToken);
    writeAudit(user.id, 'login_passkey', 'user', user.id, {});
    res.json({ accessToken: issued.accessToken, user: authUser });
  }),
);
