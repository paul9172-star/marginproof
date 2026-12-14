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
import {
  acquireLoginSlot,
  clearLoginFailures,
  clientIp,
  loginDelayMs,
  noteLoginFailure,
  rateLimit,
  readJson,
} from '@/lib/http';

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
  const ip = clientIp(req);
  // IP를 알 수 있으면 IP당 분당 10회로 자른다(DB가 있으면 인스턴스 사이 공유) — 다른 IP의
  // 공격이 관리자를 잠그지 못한다. IP를 모르면('local') 모두 한 묶음이라 횟수로 자르면
  // 공격자가 관리자까지 잠그므로, 아래의 지연 + 동시 처리 제한만 쓴다.
  if (ip !== 'local') {
    const limited = await rateLimit('admin-login', ip, 10);
    if (limited) return limited.res;
  }
  const release = acquireLoginSlot(ip);
  if (!release) {
    return NextResponse.json(
      { error: '로그인 시도가 너무 많습니다. 잠시 후 다시 시도하세요' },
      { status: 429, headers: { ...noStore, 'retry-after': '5' } },
    );
  }
  try {
    // 실패가 쌓인 클라이언트는 거절하지 않고 늦춘다(동시 처리는 위 슬롯으로 묶인다)
    const delay = loginDelayMs(ip);
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    const password = (read.value as { password?: unknown } | null)?.password;
    if (!verifyAdminPassword(password)) {
      noteLoginFailure(ip);
      return NextResponse.json({ error: '비밀번호가 올바르지 않습니다' }, { status: 401, headers: noStore });
    }
    clearLoginFailures(ip);
  } finally {
    release();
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
