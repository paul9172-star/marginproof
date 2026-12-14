import { NextResponse } from 'next/server';
import {
  ADMIN_COOKIE,
  adminAuthConfigured,
  adminCookieOptions,
  createAdminSessionToken,
  isAdminRequest,
  sameOrigin,
  verifyAdminPassword,
} from '@/lib/admin-auth';
import { clearLoginFailures, clientIp, loginDelayMs, noteLoginFailure, readJson } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const noStore = { 'cache-control': 'no-store' };

/** GET /v1/admin/session — 인증 사용 여부와 현재 세션 상태 */
export async function GET(req: Request) {
  return NextResponse.json(
    { configured: adminAuthConfigured(), authenticated: isAdminRequest(req) },
    { headers: noStore },
  );
}

/** POST /v1/admin/session {password} — 관리자 로그인, 서명 세션 쿠키 발급 */
export async function POST(req: Request) {
  if (!adminAuthConfigured()) {
    return NextResponse.json(
      { error: '관리자 인증이 설정되지 않았습니다(ADMIN_PASSWORD 없음)' },
      { status: 404, headers: noStore },
    );
  }
  if (!sameOrigin(req)) {
    return NextResponse.json({ error: '같은 출처의 요청만 받습니다' }, { status: 403, headers: noStore });
  }
  const read = await readJson(req, 4_096);
  if (!read.ok) return read.res;
  // 실패가 쌓인 클라이언트는 거절하지 않고 늦춘다 — clientIp가 모두 'local'로
  // 묶이는 배포에서 공격자가 관리자까지 잠그는 일을 막기 위해서다.
  const ip = clientIp(req);
  const delay = loginDelayMs(ip);
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  const password = (read.value as { password?: unknown } | null)?.password;
  if (!verifyAdminPassword(password)) {
    noteLoginFailure(ip);
    return NextResponse.json({ error: '비밀번호가 올바르지 않습니다' }, { status: 401, headers: noStore });
  }
  clearLoginFailures(ip);
  const token = createAdminSessionToken();
  if (!token) {
    return NextResponse.json({ error: '세션을 만들 수 없습니다' }, { status: 500, headers: noStore });
  }
  const res = NextResponse.json({ ok: true, authenticated: true }, { headers: noStore });
  res.cookies.set(ADMIN_COOKIE, token, adminCookieOptions(req));
  return res;
}

/** DELETE /v1/admin/session — 관리자 로그아웃 */
export async function DELETE(req: Request) {
  if (!sameOrigin(req)) {
    return NextResponse.json({ error: '같은 출처의 요청만 받습니다' }, { status: 403, headers: noStore });
  }
  const res = NextResponse.json({ ok: true, authenticated: !adminAuthConfigured() }, { headers: noStore });
  res.cookies.set(ADMIN_COOKIE, '', { ...adminCookieOptions(req), maxAge: 0 });
  return res;
}
