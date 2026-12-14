/**
 * 데모 오버레이(읽기 전용 배포) — 관리자 비밀번호가 있어도 데모 저장은 방문자
 * 본인의 임시 복사본에만 반영되고, 다른 방문자·원본에는 보이지 않는다.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDemoSessions } from '@marginproof/db';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PATCH as patchRule } from '@/app/api/v1/guardrails/[id]/route';
import { POST as report } from '@/app/api/v1/guardrails/report/route';
import { GET as listRules } from '@/app/api/v1/guardrails/route';
import { isProtectedAdminApi } from '@/lib/admin-access';
import { resetRateLimits } from '@/lib/http';
import { proxy } from '../proxy';
import { setTestCookie } from './next-headers-stub';

const saved = {
  overlay: process.env.MARGINPROOF_DEMO_OVERLAY,
  tmpdir: process.env.MARGINPROOF_DEMO_TMPDIR,
  password: process.env.ADMIN_PASSWORD,
};
let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mp-web-overlay-'));
  process.env.MARGINPROOF_DEMO_OVERLAY = '1';
  process.env.MARGINPROOF_DEMO_TMPDIR = dir;
  process.env.ADMIN_PASSWORD = 'admin-secret';
  setTestCookie('mp_ws', null);
  resetRateLimits();
});

afterEach(async () => {
  await closeDemoSessions();
  setTestCookie('mp_demo', null);
  setTestCookie('mp_ws', null);
  for (const [key, value] of [
    ['MARGINPROOF_DEMO_OVERLAY', saved.overlay],
    ['MARGINPROOF_DEMO_TMPDIR', saved.tmpdir],
    ['ADMIN_PASSWORD', saved.password],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(dir, { recursive: true, force: true });
});

const patch = (id: number, body: unknown, origin = 'http://localhost') =>
  patchRule(
    new Request(`http://localhost/api/v1/guardrails/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: String(id) }) },
  );

describe('데모 오버레이 저장', () => {
  it('로그인 없이 저장해도 본인 세션에만 보이고 다른 방문자는 원본을 본다', async () => {
    setTestCookie('mp_demo', 'visitor-aaaa');
    const { rules } = await (await listRules()).json();
    const rule = rules.find((x: { scope_id: string }) => x.scope_id === 'svc_resume');
    const { id, scopeName: _a, updatedAt: _b, ...draft } = rule;

    const savedRes = await patch(id, { ...draft, name: `${draft.name} (방문자A)` });
    expect(savedRes.status).toBe(200);

    const mine = await (await listRules()).json();
    expect(mine.rules.find((x: { id: number }) => x.id === id).name).toContain('방문자A');

    setTestCookie('mp_demo', 'visitor-bbbb');
    const other = await (await listRules()).json();
    expect(other.rules.find((x: { id: number }) => x.id === id).name).toBe(draft.name);

    // 다른 출처의 요청은 복사본에도 쓰지 못한다(CSRF)
    const cross = await patch(id, { ...draft, name: '침입' }, 'https://evil.example');
    expect(cross.status).toBe(403);
  });

  it('post-call 보고가 세션 복사본에 저장된다(persisted)', async () => {
    const r = await report(
      new Request('http://localhost/api/v1/guardrails/report', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: 'mp_demo=visitor-aaaa' },
        body: JSON.stringify({
          user_ref: 'a'.repeat(64),
          service: 'resume',
          model: 'gpt-4o',
          input_tokens: 100,
          output_tokens: 50,
        }),
      }),
    );
    const j = await r.json();
    expect(j.persisted).toBe(true);
    expect(j.accepted).toBe(1);
  });

  it('프록시가 데모 세션 쿠키를 심고, 오버레이 데모 저장은 보호 대상이 아니다', () => {
    const res = proxy(new NextRequest('http://localhost/overview'));
    expect(res.headers.get('set-cookie')).toContain('mp_demo=');
    expect(isProtectedAdminApi('PATCH', '/api/v1/guardrails/1', undefined, true)).toBe(false);
    expect(isProtectedAdminApi('PATCH', '/api/v1/guardrails/1', undefined, false)).toBe(true);
    // 내 데이터 모드·워크스페이스 API는 오버레이와 무관하게 보호한다
    expect(isProtectedAdminApi('PATCH', '/api/v1/guardrails/1', 'workspace', true)).toBe(true);
    expect(isProtectedAdminApi('POST', '/api/v1/workspace/keys', undefined, true)).toBe(true);
  });
});
