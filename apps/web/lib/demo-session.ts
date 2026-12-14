/**
 * 데모 세션 쿠키 — 읽기 전용 배포에서 방문자별 임시 복사본을 구분한다.
 * 프록시(fs·DB를 못 여는 곳)에서도 쓸 수 있게 환경 변수 판정만 둔다.
 * 판정 규칙은 packages/db의 demoOverlayEnabled와 같아야 한다.
 */
export const DEMO_COOKIE = 'mp_demo';
/** 복사본 TTL(packages/db의 DEMO_SESSION_TTL_MS)과 맞춘다 */
export const DEMO_COOKIE_MAX_AGE = 2 * 60 * 60;

const SESSION_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
export function validDemoSessionId(id: string | null | undefined): id is string {
  return typeof id === 'string' && SESSION_ID_RE.test(id);
}

export function demoOverlayEnabled(): boolean {
  const env = process.env.MARGINPROOF_DEMO_OVERLAY;
  if (env === '0') return false;
  if (process.env.DATABASE_URL?.trim()) return false;
  if (env === '1') return true;
  return process.env.MARGINPROOF_DB_READONLY === '1' || Boolean(process.env.VERCEL);
}
