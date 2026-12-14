import 'server-only';
import {
  type DB,
  DemoSessionLimitError,
  getCtx,
  getDb,
  getDemoDb,
  getDemoDbForWrite,
  getServiceSummaries,
  getWorkspace,
  getWorkspaceDb,
  WORKSPACE_TENANT,
  type WorkspaceInfo,
  withTenant,
} from '@marginproof/db';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { requireAdminSameOrigin, sameOrigin } from './admin-auth';
import {
  DEMO_COOKIE,
  DEMO_COOKIE_MAX_AGE,
  demoOverlayEnabled,
  issueDemoSessionId,
  verifiedDemoSessionId,
} from './demo-session';
import { clientIp } from './http';

export { DEMO_COOKIE, demoOverlayEnabled };

/** 어느 데이터를 보는지: 데모(가상 회사 하루마켓) 또는 내 워크스페이스. 브라우저 쿠키로 기억한다 */
export const MODE_COOKIE = 'mp_ws';
export type Mode = 'demo' | 'workspace';

export async function currentMode(): Promise<Mode> {
  const c = (await cookies()).get(MODE_COOKIE)?.value;
  return c === 'workspace' ? 'workspace' : 'demo';
}

/** 내 워크스페이스 연결(테넌트가 붙은 핸들) — 화면 모드와 상관없이(수집 API·설정 화면) */
export async function workspaceDb(): Promise<DB> {
  return withTenant(await getWorkspaceDb(), WORKSPACE_TENANT);
}

/**
 * 쿠키 없는 기계 연동(GitHub 웹훅 등)용 워크스페이스 연결.
 * db()는 쿠키가 없으면 데모로 떨어지므로 웹훅이 데모 DB를 오염시킨다 —
 * 여기서는 워크스페이스로 고정하고, 아직 만들지 않았거나 쓸 수 없는 환경이면
 * null을 돌려줘 호출 쪽이 데모 폴백 없이 실패하게 한다.
 */
export async function machineWorkspaceDb(): Promise<DB | null> {
  try {
    const d = await workspaceDb();
    return (await getWorkspace(d, WORKSPACE_TENANT)) ? d : null;
  } catch {
    return null;
  }
}

/**
 * 서버 컴포넌트·라우트 핸들러가 쓰는 DB — 지금 모드에 맞는 데이터(SQLite 또는 DATABASE_URL의 PostgreSQL).
 * 「내 데이터」인데 워크스페이스를 아직 안 만들었거나 쓸 수 없는 환경이면 데모를 돌려준다 —
 * 그때 레이아웃은 시작 화면만 보여 주지만, Next.js는 페이지 본문도 함께 렌더링하므로 본문이 오류를 던지면 안 된다.
 */
export async function db(): Promise<DB> {
  if ((await currentMode()) !== 'workspace') return getDemoDb(await demoSessionId());
  try {
    const ws = await workspaceDb();
    if (await ws.get('SELECT 1 AS ok FROM tenants WHERE id = ?', [WORKSPACE_TENANT])) return ws;
  } catch {
    // 아래로
  }
  return getDemoDb(await demoSessionId());
}

/**
 * 데모 세션 내부 id(읽기 전용 배포의 방문자별 임시 복사본 구분).
 * 서버가 HMAC 서명해 발급한 쿠키만 유효하다 — 서명이 틀리면 null이라
 * 읽기에서는 공유 원본을 보고, 쓰기에서는 새로 발급받는다.
 */
export async function demoSessionId(): Promise<string | null> {
  return verifiedDemoSessionId((await cookies()).get(DEMO_COOKIE)?.value);
}

/**
 * 저장하는 라우트가 쓰는 연결. 데모 모드 + 오버레이면 이 방문자의 임시 복사본
 * (없으면 지금 만든다)에 쓰고, 그 외에는 db()와 같다. 쿠키가 없거나 서명이
 * 틀리면 새로 발급한다(보통은 프록시가 먼저 심는다).
 * 새 복사본 생성이 IP별 제한을 넘으면 DemoSessionLimitError를 던진다 —
 * 라우트는 demoCopyLimitResponse로 429 + 안내를 응답하고, 그 방문자는
 * 복사본이 생길 때까지 공유 읽기 전용 데모를 본다.
 */
export async function writableDb(req?: Request): Promise<DB> {
  if ((await currentMode()) === 'workspace' || !demoOverlayEnabled()) return db();
  let id = await demoSessionId();
  if (!id) {
    const token = issueDemoSessionId();
    id = verifiedDemoSessionId(token)!;
    try {
      (await cookies()).set(DEMO_COOKIE, token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: Boolean(process.env.VERCEL),
        path: '/',
        maxAge: DEMO_COOKIE_MAX_AGE,
      });
    } catch {
      // 라우트 핸들러 밖이면 쿠키를 못 심는다 — 이번 요청만 복사본을 쓴다
    }
  }
  return getDemoDbForWrite(id, { ip: req ? clientIp(req) : undefined });
}

/** DemoSessionLimitError면 429 + 안내 응답, 아니면 null(라우트가 다시 던진다) */
export function demoCopyLimitResponse(e: unknown): Response | null {
  if (!(e instanceof DemoSessionLimitError)) return null;
  return NextResponse.json(
    { error: e.message, code: 'demo_copy_limit' },
    { status: 429, headers: { 'retry-after': String(e.retryAfterSec) } },
  );
}

/**
 * 기계 연동(post-call 보고·sandbox 수집) 쓰기 연결. 서명된 쿠키를 들고 온
 * 브라우저면 그 세션 복사본에, 쿠키가 없거나 서명이 틀린 기계 호출이면 공유
 * sandbox 복사본 하나에 쓴다 — 호출마다 복사본을 만들면 임시 폴더가 금방 찬다.
 * 방문자 복사본 생성이 IP별 제한을 넘으면 공유 sandbox 복사본으로 응답한다.
 */
export async function machineWritableDb(req: Request): Promise<DB> {
  if (!demoOverlayEnabled()) return getDb();
  const header = req.headers.get('cookie') ?? '';
  const raw = header
    .split(';')
    .map((p) => p.trim())
    .find((p) => p.startsWith(`${DEMO_COOKIE}=`))
    ?.slice(DEMO_COOKIE.length + 1);
  let token = raw;
  try {
    token = raw ? decodeURIComponent(raw) : raw;
  } catch {
    // 인코딩이 깨진 쿠키는 서명 검증에서 떨어진다
  }
  const id = verifiedDemoSessionId(token);
  if (!id) return getDemoDbForWrite('machine-sandbox');
  try {
    return await getDemoDbForWrite(id, { ip: clientIp(req) });
  } catch (e) {
    if (e instanceof DemoSessionLimitError) return getDemoDbForWrite('machine-sandbox');
    throw e;
  }
}

/**
 * 데모 저장 라우트의 접근 검사. 오버레이가 켜진 데모 모드에서는 방문자 본인의
 * 임시 복사본에만 쓰므로 관리자 로그인 없이 허용한다(CSRF 방어로 같은 출처만).
 * 내 데이터 모드거나 오버레이가 꺼져 있으면 기존 관리자 검사를 그대로 쓴다.
 */
export async function requireDemoWriteAccess(req: Request): Promise<Response | null> {
  if (demoOverlayEnabled() && (await currentMode()) !== 'workspace') {
    return sameOrigin(req)
      ? null
      : NextResponse.json({ error: '같은 출처의 요청만 받습니다' }, { status: 403 });
  }
  return requireAdminSameOrigin(req);
}

export interface Shell {
  mode: Mode;
  /** 워크스페이스 모드인데 아직 「내 데이터로 시작」을 안 했으면 null */
  workspace: WorkspaceInfo | null;
  company: string;
  month: string;
  from: string | null;
  to: string | null;
  today: string | null;
  isCurrentMonth: boolean;
  /** 워크스페이스를 만들 수 없는 환경(배포의 읽기 전용 SQLite)이면 이유 */
  unavailable: string | null;
}

/** 사이드바·안내 배너에 필요한 것 */
export async function shell(): Promise<Shell> {
  const mode = await currentMode();
  if (mode === 'demo') {
    const ctx = await getCtx(await getDemoDb(await demoSessionId()));
    return {
      mode,
      workspace: null,
      company: ctx.company,
      month: ctx.month,
      from: ctx.from,
      to: ctx.to,
      today: ctx.today,
      isCurrentMonth: true,
      unavailable: null,
    };
  }
  let raw: DB;
  try {
    raw = await getWorkspaceDb();
  } catch (e) {
    return {
      mode,
      workspace: null,
      company: '내 워크스페이스',
      month: '',
      from: null,
      to: null,
      today: null,
      isCurrentMonth: true,
      unavailable: (e as Error).message,
    };
  }
  const ws = await getWorkspace(raw, WORKSPACE_TENANT);
  if (!ws)
    return {
      mode,
      workspace: null,
      company: '내 워크스페이스',
      month: '',
      from: null,
      to: null,
      today: null,
      isCurrentMonth: true,
      unavailable: null,
    };
  const ctx = await getCtx(withTenant(raw, WORKSPACE_TENANT));
  return {
    mode,
    workspace: ws,
    company: ws.name,
    month: ctx.month,
    from: ctx.from,
    to: ctx.to,
    today: ctx.today,
    isCurrentMonth: ctx.isCurrentMonth,
    unavailable: null,
  };
}

export interface ServiceOption {
  slug: string;
  name: string;
  kind: 'customer' | 'internal';
  traces: number;
}

/** 서비스 선택 상자 — 지금 모드의 서비스 목록 */
export async function serviceOptions(d?: DB): Promise<ServiceOption[]> {
  const list = await getServiceSummaries(d ?? (await db()));
  return list.map((s) => ({ slug: s.slug, name: s.name, kind: s.kind, traces: s.traces }));
}

/** 기본으로 고를 서비스: 원하는 slug가 있으면 그것, 없으면 데이터가 가장 많은 서비스 */
export function pickService(
  options: ServiceOption[],
  wanted?: string,
  filter?: (o: ServiceOption) => boolean,
): string | null {
  const pool = filter ? options.filter(filter) : options;
  if (wanted && pool.some((o) => o.slug === wanted)) return wanted;
  return [...pool].sort((a, b) => b.traces - a.traces)[0]?.slug ?? null;
}
