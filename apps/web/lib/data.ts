import 'server-only';
import {
  type DB,
  getCtx,
  getDb,
  getServiceSummaries,
  getWorkspace,
  getWorkspaceDb,
  WORKSPACE_TENANT,
  type WorkspaceInfo,
  withTenant,
} from '@marginproof/db';
import { cookies } from 'next/headers';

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
 * 서버 컴포넌트·라우트 핸들러가 쓰는 DB — 지금 모드에 맞는 데이터(SQLite 또는 DATABASE_URL의 PostgreSQL).
 * 「내 데이터」인데 워크스페이스를 아직 안 만들었거나 쓸 수 없는 환경이면 데모를 돌려준다 —
 * 그때 레이아웃은 시작 화면만 보여 주지만, Next.js는 페이지 본문도 함께 렌더링하므로 본문이 오류를 던지면 안 된다.
 */
export async function db(): Promise<DB> {
  if ((await currentMode()) !== 'workspace') return getDb();
  try {
    const ws = await workspaceDb();
    if (await ws.get('SELECT 1 AS ok FROM tenants WHERE id = ?', [WORKSPACE_TENANT])) return ws;
  } catch {
    // 아래로
  }
  return getDb();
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
    const ctx = await getCtx(await getDb());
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
