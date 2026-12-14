import 'server-only';
import { getWorkspace, WORKSPACE_TENANT } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { workspaceDb } from '@/lib/data';
import { clientIp, LIMITS, rateLimit, readJson } from '@/lib/http';

export const T = WORKSPACE_TENANT;

/** 워크스페이스 연결 + 존재 확인. 없거나 쓸 수 없는 환경이면 응답을 돌려준다 */
export async function wsOrError() {
  try {
    const d = await workspaceDb();
    const info = await getWorkspace(d, T);
    if (!info)
      return {
        ok: false,
        error: NextResponse.json(
          { error: '워크스페이스가 없습니다. 먼저 「내 데이터로 시작」을 누르세요.' },
          { status: 404 },
        ),
      } as const;
    return { ok: true, d, info } as const;
  } catch (e) {
    return { ok: false, error: NextResponse.json({ error: (e as Error).message }, { status: 503 }) } as const;
  }
}

/** 쓰기 요청 공통: 호출 횟수 제한 + JSON 본문(크기 제한) */
export async function writeBody(req: Request, maxBytes: number = LIMITS.write.maxBytes) {
  const limited = await rateLimit('workspace', clientIp(req), LIMITS.write.perMinute * 2);
  if (limited) return { ok: false, error: limited.res } as const;
  const read = await readJson(req, maxBytes);
  if (!read.ok) return { ok: false, error: read.res } as const;
  return { ok: true, body: read.value } as const;
}
