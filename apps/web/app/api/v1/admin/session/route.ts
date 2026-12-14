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
import { clientIp, rateLimit, readJson } from '@/lib/http';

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
  const limited = rateLimit('admin-login', clientIp(req), 10);
  if (limited) return limited.res;
  const read = await readJson(req, 4_096);
  if (!read.ok) return read.res;
  const password = (read.value as { password?: unknown } | null)?.password;
  if (!verifyAdminPassword(password)) {
    return NextResponse.json({ error: '비밀번호가 올바르지 않습니다' }, { status: 401, headers: noStore });
  }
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
