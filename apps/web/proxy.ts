import { type NextRequest, NextResponse } from 'next/server';
import { isProtectedAdminApi, isProtectedAdminPage } from './lib/admin-access';
import {
  ADMIN_COOKIE,
  adminAuthConfigured,
  adminUnauthorized,
  safeNextPath,
  verifyAdminSessionToken,
} from './lib/admin-auth';

const MODE_COOKIE = 'mp_ws';

export function proxy(req: NextRequest) {
  if (!adminAuthConfigured()) return NextResponse.next();

  const { pathname, search } = req.nextUrl;
  const authenticated = verifyAdminSessionToken(req.cookies.get(ADMIN_COOKIE)?.value);
  const mode = req.cookies.get(MODE_COOKIE)?.value;

  if (pathname === '/login') {
    if (!authenticated) return NextResponse.next();
    return NextResponse.redirect(new URL(safeNextPath(req.nextUrl.searchParams.get('next')), req.url));
  }

  if (authenticated) return NextResponse.next();

  if (isProtectedAdminApi(req.method, pathname, mode)) return adminUnauthorized();

  if (isProtectedAdminPage(pathname, mode)) {
    const login = new URL('/login', req.url);
    login.searchParams.set('next', `${pathname}${search}`);
    return NextResponse.redirect(login);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg).*)'],
};
