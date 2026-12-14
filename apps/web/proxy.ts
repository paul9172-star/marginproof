import { type NextRequest, NextResponse } from 'next/server';
import { isProtectedAdminApi, isProtectedAdminPage } from './lib/admin-access';
import {
  ADMIN_COOKIE,
  adminAuthConfigured,
  adminUnauthorized,
  safeNextPath,
  verifyAdminSessionToken,
} from './lib/admin-auth';
import { requireBrowserWriteRequest } from './lib/csrf';
import {
  DEMO_COOKIE,
  DEMO_COOKIE_MAX_AGE,
  demoOverlayEnabled,
  issueDemoSessionId,
  verifiedDemoSessionId,
} from './lib/demo-session';

const MODE_COOKIE = 'mp_ws';

export function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const mode = req.cookies.get(MODE_COOKIE)?.value;
  const overlay = demoOverlayEnabled();

  // 읽기 전용 배포의 데모 방문자에게 서명된 세션 쿠키를 심는다 — 저장하면 이
  // 쿠키의 임시 복사본에만 쓰이고, 다른 방문자에게는 보이지 않는다. 서버가
  // 발급하지 않은 쿠키(서명 없음·틀림)는 새로 발급한다.
  const withDemoCookie = (res: NextResponse): NextResponse => {
    if (overlay && mode !== 'workspace' && !verifiedDemoSessionId(req.cookies.get(DEMO_COOKIE)?.value)) {
      res.cookies.set(DEMO_COOKIE, issueDemoSessionId(), {
        httpOnly: true,
        sameSite: 'lax',
        secure: req.nextUrl.protocol === 'https:' || Boolean(process.env.VERCEL),
        path: '/',
        maxAge: DEMO_COOKIE_MAX_AGE,
      });
    }
    return res;
  };

  // CSRF 방어는 관리자 인증 설정과 무관하다. 기계 연동은 csrf.ts에서 제외한다.
  const csrfDenied = requireBrowserWriteRequest(req);
  if (csrfDenied) return csrfDenied;

  if (!adminAuthConfigured()) return withDemoCookie(NextResponse.next());

  const authenticated = verifyAdminSessionToken(req.cookies.get(ADMIN_COOKIE)?.value);

  if (pathname === '/login') {
    if (!authenticated) return withDemoCookie(NextResponse.next());
    return NextResponse.redirect(new URL(safeNextPath(req.nextUrl.searchParams.get('next')), req.url));
  }

  if (authenticated) return withDemoCookie(NextResponse.next());

  if (isProtectedAdminApi(req.method, pathname, mode, overlay)) return adminUnauthorized();

  if (isProtectedAdminPage(pathname, mode)) {
    const login = new URL('/login', req.url);
    login.searchParams.set('next', `${pathname}${search}`);
    return NextResponse.redirect(login);
  }

  return withDemoCookie(NextResponse.next());
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg).*)'],
};
