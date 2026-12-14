/**
 * 브라우저 쓰기 API의 CSRF 방어.
 *
 * 1) Origin이 있으면 요청 URL과 같은 출처여야 한다. Origin이 없을 때만
 *    Referer를 같은 방식으로 검사한다. 둘 다 없는 요청은 브라우저의 단순
 *    교차 출처 요청으로 만들 수 없는 서버·CLI 호출로 보고 통과시킨다.
 *    단, Sec-Fetch-Site가 cross-site라고 명시하면 헤더가 없어도 막는다.
 * 2) JSON 본문은 application/json(+json 포함)만 받는다. text/plain 등으로
 *    JSON 문자열을 보내는 단순 요청(simple request)은 사전 확인(preflight)
 *    없이 도착하므로, 본문을 파싱하기 전에 형식부터 거부해야 한다.
 * 3) CSV 업로드처럼 multipart인 브라우저 API는 multipart/form-data만 받는다.
 *
 * 수집 API 키·GitHub 웹훅 서명 같은 기계 연동은 쿠키 인증이 아니므로
 * 출처 검사는 적용하지 않는다. 다만 JSON을 받는 기계 API도 readJson을 통해
 * Content-Type 검사는 받는다(웹훅은 서명이 본문을 보장하므로 예외).
 */
import { NextResponse } from 'next/server';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** 쿠키가 아닌 자체 인증(수집 키·웹훅 서명·프록시 호출)을 쓰는 기계 연동 */
const MACHINE_API_PREFIXES = [
  '/api/v1/ingest/',
  '/api/v1/acceptance',
  '/api/v1/github/webhook',
  '/api/v1/guardrails/check',
  '/api/v1/guardrails/report',
];

const MULTIPART_API_PATHS = new Set(['/api/v1/imports', '/api/v1/workspace/usage']);

export function isMachineApi(pathname: string): boolean {
  return MACHINE_API_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(prefix));
}

function headerOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * Origin → Referer 순으로 같은 출처인지 본다.
 * Origin이 있는데 잘못됐거나 "null"이면 Referer로 우회하지 않고 거부한다.
 */
export function sameOrigin(req: Request): boolean {
  if (req.headers.get('sec-fetch-site')?.trim().toLowerCase() === 'cross-site') return false;

  const expected = headerOrigin(req.url);
  if (!expected) return false;

  const origin = req.headers.get('origin');
  if (origin !== null) return headerOrigin(origin) === expected;

  const referer = req.headers.get('referer');
  if (referer !== null) return headerOrigin(referer) === expected;

  return true;
}

export function sameOriginForbidden(): Response {
  return NextResponse.json(
    { error: '같은 출처의 요청만 받습니다', code: 'cross_origin_forbidden' },
    { status: 403, headers: { 'cache-control': 'no-store' } },
  );
}

/** 통과면 null, 다른 출처면 403 응답 */
export function requireSameOrigin(req: Request): Response | null {
  return sameOrigin(req) ? null : sameOriginForbidden();
}

function mediaType(req: Request): string {
  return (req.headers.get('content-type') ?? '').split(';', 1)[0]!.trim().toLowerCase();
}

export function hasJsonContentType(req: Request): boolean {
  const type = mediaType(req);
  return type === 'application/json' || /^application\/[^/]+\+json$/.test(type);
}

export function hasMultipartContentType(req: Request): boolean {
  return mediaType(req) === 'multipart/form-data';
}

function unsupportedMediaType(expected: string): Response {
  return NextResponse.json(
    { error: `Content-Type: ${expected} 요청만 받습니다`, code: 'unsupported_media_type' },
    { status: 415, headers: { 'cache-control': 'no-store' } },
  );
}

/** 통과면 null, JSON 형식이 아니면 415 응답 */
export function requireJsonContentType(req: Request): Response | null {
  return hasJsonContentType(req) ? null : unsupportedMediaType('application/json');
}

/** 통과면 null, multipart 형식이 아니면 415 응답 */
export function requireMultipartContentType(req: Request): Response | null {
  return hasMultipartContentType(req) ? null : unsupportedMediaType('multipart/form-data');
}

function hasDeclaredBody(req: Request): boolean {
  const length = Number(req.headers.get('content-length') ?? Number.NaN);
  return (
    (Number.isFinite(length) && length > 0) ||
    req.headers.has('transfer-encoding') ||
    req.headers.has('content-type')
  );
}

/**
 * 프록시에서 거는 1차 방어. 라우트 핸들러도 같은 검사를 하므로, 프록시를
 * 거치지 않는 직접 호출이나 새 라우트 추가에도 방어가 남는다.
 * 본문이 없는 DELETE·재계산 POST는 Content-Type을 요구하지 않는다.
 */
export function requireBrowserWriteRequest(req: Request): Response | null {
  if (SAFE_METHODS.has(req.method.toUpperCase())) return null;

  const { pathname } = new URL(req.url);
  if (!pathname.startsWith('/api/') || isMachineApi(pathname)) return null;

  const denied = requireSameOrigin(req);
  if (denied) return denied;
  if (!hasDeclaredBody(req)) return null;
  return MULTIPART_API_PATHS.has(pathname) ? requireMultipartContentType(req) : requireJsonContentType(req);
}
