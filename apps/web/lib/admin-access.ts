/**
 * ADMIN_PASSWORD가 켜졌을 때의 접근 범위.
 *
 * 공개: 데모 화면·데모 읽기 API·저장 없는 계산·기계 연동(수집 키/웹훅 서명)
 * 보호: 설정 변경, 워크스페이스 API, 내 데이터 모드의 화면과 읽기 API
 */

const MACHINE_API_PREFIXES = [
  '/api/v1/admin/session',
  '/api/v1/ingest/',
  '/api/v1/acceptance',
  '/api/v1/github/webhook',
  '/api/v1/guardrails/check',
  '/api/v1/guardrails/report',
];

function isMachineApi(pathname: string): boolean {
  return MACHINE_API_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(prefix));
}

/**
 * 프록시에서 먼저 거르는 보호 API. 본문을 봐야 아는 경우(PR 저장)는 라우트에서도 다시 검사한다.
 * demoOverlay가 켜진 데모 모드의 저장(가드레일 규칙·서비스 가정값)은 방문자 본인의
 * 임시 복사본에만 쓰므로 보호하지 않는다.
 */
export function isProtectedAdminApi(
  method: string,
  pathname: string,
  mode: string | undefined,
  demoOverlay = false,
): boolean {
  if (!pathname.startsWith('/api/') || isMachineApi(pathname)) return false;

  // 내 데이터 모드에서는 읽기 API도 실제 워크스페이스 숫자를 돌려주므로 보호한다.
  if (mode === 'workspace') return true;

  // 워크스페이스 API는 데모 모드에서도 실제 설정·키·기록을 다루므로 보호한다.
  // 단, 데모로 돌아가는 모드 전환은 라우트에서 대상 값을 보고 판단한다.
  if (pathname.startsWith('/api/v1/workspace/') || pathname === '/api/v1/workspace') {
    return pathname !== '/api/v1/workspace/mode';
  }

  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  if (demoOverlay) return false;
  if (pathname === '/api/v1/guardrails' && method === 'POST') return true;
  if (/^\/api\/v1\/guardrails\/[^/]+$/.test(pathname) && method === 'PATCH') return true;
  if (/^\/api\/v1\/services\/[^/]+\/settings$/.test(pathname) && method === 'PATCH') return true;

  // 저장 없는 미리보기·시뮬레이션·CSV 즉시 분석·PR 분석은 공개 데모 기능이다.
  // PR 분석의 save 저장은 라우트 핸들러에서 관리자 인증을 요구한다.
  return false;
}

export function isProtectedAdminPage(pathname: string, mode: string | undefined): boolean {
  if (pathname === '/login' || pathname.startsWith('/api/')) return false;
  if (mode === 'workspace') return true;
  return pathname === '/settings' || pathname.startsWith('/settings/');
}
