/**
 * 데모 세션 쿠키 — 읽기 전용 배포에서 방문자별 임시 복사본을 구분한다.
 * 프록시(fs·DB를 못 여는 곳)에서도 쓸 수 있게 환경 변수 판정과 서명만 둔다.
 * 판정 규칙은 packages/db의 demoOverlayEnabled와 같아야 한다.
 *
 * 쿠키 값은 `<id>.<HMAC 서명>`이다. 서버가 발급하지 않은 id(서명이 없거나
 * 틀린 쿠키)는 받지 않고 새로 발급한다 — 클라이언트가 임의의 id를 만들어
 * 쿠키를 바꿔 가며 복사본을 양산하는 것을 막기 위해서다. 서명 키는
 * MARGINPROOF_DEMO_SESSION_SECRET, 없으면 프로세스마다 새로 만드는 임의 값이다.
 * ADMIN_PASSWORD로 서명하면 안 된다: 이 쿠키는 방문자 누구에게나 발급되므로
 * (id, 서명) 한 쌍으로 관리자 비밀번호를 오프라인에서 무제한 추측할 수 있다. 서버리스 인스턴스가 여러 개면
 * 인스턴스마다 키가 달라 쿠키가 재발급될 수 있는데, 복사본 자체가 인스턴스
 * 안에만 있어 어차피 초기화되므로 허용한다. 인스턴스 사이에서도 쿠키를
 * 유지하려면 MARGINPROOF_DEMO_SESSION_SECRET을 설정한다.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const DEMO_COOKIE = 'mp_demo';
/** 복사본 TTL(packages/db의 DEMO_SESSION_TTL_MS)과 맞춘다 */
export const DEMO_COOKIE_MAX_AGE = 2 * 60 * 60;

const SESSION_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

const g = globalThis as unknown as { __mpDemoSessionSecret?: string };
function signingSecret(): string {
  const env = process.env.MARGINPROOF_DEMO_SESSION_SECRET?.trim();
  if (env) return env;
  g.__mpDemoSessionSecret ??= randomBytes(32).toString('base64url');
  return g.__mpDemoSessionSecret;
}

function signature(id: string): string {
  return createHmac('sha256', signingSecret())
    .update(`marginproof-demo-session:v1:${id}`)
    .digest('base64url');
}

/** 새 세션 쿠키 값을 발급한다(내부 id + HMAC 서명) */
export function issueDemoSessionId(): string {
  const id = randomBytes(16).toString('base64url');
  return `${id}.${signature(id)}`;
}

/**
 * 쿠키 값이 서버가 발급한 것인지 확인하고 내부 id를 돌려준다.
 * 서명이 없거나 틀리면 null — 호출 쪽이 새로 발급한다.
 */
export function verifiedDemoSessionId(token: string | null | undefined): string | null {
  if (!token) return null;
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const id = token.slice(0, dot);
  const given = token.slice(dot + 1);
  if (!SESSION_ID_RE.test(id) || !given) return null;
  const expected = Buffer.from(signature(id));
  const givenBuf = Buffer.from(given);
  if (givenBuf.length !== expected.length) {
    timingSafeEqual(expected, expected);
    return null;
  }
  return timingSafeEqual(givenBuf, expected) ? id : null;
}

export function demoOverlayEnabled(): boolean {
  const env = process.env.MARGINPROOF_DEMO_OVERLAY;
  if (env === '0') return false;
  if (process.env.DATABASE_URL?.trim()) return false;
  if (env === '1') return true;
  return process.env.MARGINPROOF_DB_READONLY === '1' || Boolean(process.env.VERCEL);
}
