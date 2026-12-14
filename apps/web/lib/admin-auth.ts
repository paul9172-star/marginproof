/**
 * 관리자 비밀번호 인증 — ADMIN_PASSWORD가 있을 때만 켜진다.
 *
 * - 미설정: 로컬 개발처럼 기존 동작(인증 없음)
 * - 설정: 설정 변경 API·워크스페이스 API·관리 화면은 서명된 세션 쿠키가 필요
 * - 공개 데모 열람과 기계 연동 API(수집 키·웹훅 서명)는 이 인증과 별개
 *
 * 세션 쿠키는 비밀번호를 담지 않는다. 만료 시각을 ADMIN_PASSWORD로 HMAC 서명한
 * 토큰만 담으므로, 비밀번호를 바꾸면 기존 세션은 모두 무효가 된다.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { safeEqual } from './http';

export const ADMIN_COOKIE = 'mp_admin';
export const ADMIN_SESSION_SECONDS = 60 * 60 * 12;

function adminPassword(): string | null {
  const password = process.env.ADMIN_PASSWORD;
  return password ? password : null;
}

export function adminAuthConfigured(): boolean {
  return adminPassword() !== null;
}

function signature(password: string, expiresAt: number): string {
  return createHmac('sha256', password)
    .update(`marginproof-admin-session:v1:${expiresAt}`)
    .digest('base64url');
}

export function createAdminSessionToken(now = Date.now()): string | null {
  const password = adminPassword();
  if (!password) return null;
  const expiresAt = Math.floor(now / 1000) + ADMIN_SESSION_SECONDS;
  return `v1.${expiresAt}.${signature(password, expiresAt)}`;
}

export function verifyAdminSessionToken(token: string | null | undefined, now = Date.now()): boolean {
  const password = adminPassword();
  if (!password || !token) return false;
  const [version, rawExpiresAt, givenSignature, extra] = token.split('.');
  if (version !== 'v1' || !rawExpiresAt || !givenSignature || extra !== undefined) return false;
  const expiresAt = Number(rawExpiresAt);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Math.floor(now / 1000)) return false;

  const expected = Buffer.from(signature(password, expiresAt));
  const given = Buffer.from(givenSignature);
  if (given.length !== expected.length) {
    timingSafeEqual(expected, expected);
    return false;
  }
  return timingSafeEqual(given, expected);
}

export function verifyAdminPassword(candidate: unknown): boolean {
  const password = adminPassword();
  return password !== null && typeof candidate === 'string' && safeEqual(candidate, password);
}

function cookieValue(req: Request, name: string): string | null {
  const header = req.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0 || part.slice(0, eq).trim() !== name) continue;
    const value = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return null;
}

/** 인증이 꺼져 있으면 true(기존 로컬 동작), 켜져 있으면 유효한 세션 쿠키가 있어야 true */
export function isAdminRequest(req: Request): boolean {
  if (!adminAuthConfigured()) return true;
  return verifyAdminSessionToken(cookieValue(req, ADMIN_COOKIE));
}

/** 서버 컴포넌트처럼 쿠키 값만 아는 곳에서 쓰는 판정 */
export function isAdminCookie(value: string | null | undefined): boolean {
  if (!adminAuthConfigured()) return true;
  return verifyAdminSessionToken(value);
}

export function adminUnauthorized(): Response {
  return NextResponse.json(
    { error: '관리자 로그인이 필요합니다', code: 'admin_login_required' },
    { status: 401, headers: { 'cache-control': 'no-store' } },
  );
}

/** 보호 대상 라우트 첫머리에서 호출한다. 통과면 null, 아니면 401 응답 */
export function requireAdmin(req?: Request): Response | null {
  if (!adminAuthConfigured()) return null;
  return req && isAdminRequest(req) ? null : adminUnauthorized();
}

/**
 * 쿠키 인증의 CSRF 방어. SameSite=Lax에 더해, Origin이 있는 브라우저 요청은
 * 같은 출처일 때만 받는다. Origin이 없는 서버·CLI 요청은 쿠키를 들고 오지 않으므로
 * 이 검사만으로는 막지 않는다(세션 검사는 별도로 한다).
 */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).origin === new URL(req.url).origin;
  } catch {
    return false;
  }
}

export function requireAdminSameOrigin(req?: Request): Response | null {
  if (!adminAuthConfigured()) return null;
  if (req && !sameOrigin(req)) {
    return NextResponse.json({ error: '같은 출처의 요청만 받습니다' }, { status: 403 });
  }
  return requireAdmin(req);
}

export function adminCookieOptions(req: Request) {
  const url = new URL(req.url);
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: url.protocol === 'https:' || Boolean(process.env.VERCEL),
    path: '/',
    maxAge: ADMIN_SESSION_SECONDS,
  };
}

/** 로그인 후 돌아갈 내부 경로만 허용한다(외부 URL·프로토콜 상대 URL 차단) */
export function safeNextPath(value: string | null | undefined): string {
  if (!value?.startsWith('/') || value.startsWith('//') || value.includes('\\')) {
    return '/overview';
  }
  try {
    const url = new URL(value, 'http://marginproof.local');
    if (url.origin !== 'http://marginproof.local' || url.pathname === '/login') return '/overview';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '/overview';
  }
}
