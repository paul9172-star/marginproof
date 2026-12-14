/**
 * 데모 오버레이(읽기 전용 배포) — 관리자 비밀번호가 있어도 데모 저장은 방문자
 * 본인의 임시 복사본에만 반영되고, 다른 방문자·원본에는 보이지 않는다.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { closeDemoSessions } from '@marginproof/db';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PATCH as patchRule } from '@/app/api/v1/guardrails/[id]/route';
import { POST as report } from '@/app/api/v1/guardrails/report/route';
import { GET as listRules } from '@/app/api/v1/guardrails/route';
import { isProtectedAdminApi } from '@/lib/admin-access';
import { issueDemoSessionId, verifiedDemoSessionId } from '@/lib/demo-session';
import { resetRateLimits } from '@/lib/http';
import { proxy } from '../proxy';
import { getTestCookie, setTestCookie } from './next-headers-stub';

const saved = {
  overlay: process.env.MARGINPROOF_DEMO_OVERLAY,
  tmpdir: process.env.MARGINPROOF_DEMO_TMPDIR,
  password: process.env.ADMIN_PASSWORD,
  trustProxy: process.env.MARGINPROOF_TRUST_PROXY,
};
let dir = '';

beforeEach(() => {
  // 복사본 1개가 데모 DB 크기(약 92MB)라, 작은 tmpfs인 /tmp에는 상한 4개를
  // 다 둘 수 없다 — gitignore된 .data 아래에 둔다(afterEach에서 지운다)
  mkdirSync(join(process.cwd(), '.data'), { recursive: true });
  dir = mkdtempSync(join(process.cwd(), '.data', 'mp-web-overlay-'));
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
    ['MARGINPROOF_TRUST_PROXY', saved.trustProxy],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(dir, { recursive: true, force: true });
});

const patch = (id: number, body: unknown, origin = 'http://localhost', ip?: string) =>
  patchRule(
    new Request(`http://localhost/api/v1/guardrails/${id}`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        origin,
        ...(ip ? { 'x-forwarded-for': ip } : {}),
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: String(id) }) },
  );

const ruleDraft = async () => {
  const { rules } = await (await listRules()).json();
  const rule = rules.find((x: { scope_id: string }) => x.scope_id === 'svc_resume');
  const { id, scopeName: _a, updatedAt: _b, ...draft } = rule;
  return { id, draft };
};

describe('데모 오버레이 저장', () => {
  it('로그인 없이 저장해도 본인 세션에만 보이고 다른 방문자는 원본을 본다', async () => {
    setTestCookie('mp_demo', issueDemoSessionId());
    const { id, draft } = await ruleDraft();

    const savedRes = await patch(id, { ...draft, name: `${draft.name} (방문자A)` });
    expect(savedRes.status).toBe(200);

    const mine = await (await listRules()).json();
    expect(mine.rules.find((x: { id: number }) => x.id === id).name).toContain('방문자A');

    setTestCookie('mp_demo', issueDemoSessionId());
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
        headers: { 'content-type': 'application/json', cookie: `mp_demo=${issueDemoSessionId()}` },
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

  it('프록시가 서명된 데모 세션 쿠키를 심고, 오버레이 데모 저장은 보호 대상이 아니다', () => {
    const res = proxy(new NextRequest('http://localhost/overview'));
    const issued = res.headers.get('set-cookie')?.match(/mp_demo=([^;]+)/)?.[1];
    expect(issued).toBeTruthy();
    expect(verifiedDemoSessionId(issued)).not.toBeNull();
    expect(isProtectedAdminApi('PATCH', '/api/v1/guardrails/1', undefined, true)).toBe(false);
    expect(isProtectedAdminApi('PATCH', '/api/v1/guardrails/1', undefined, false)).toBe(true);
    // 내 데이터 모드·워크스페이스 API는 오버레이와 무관하게 보호한다
    expect(isProtectedAdminApi('PATCH', '/api/v1/guardrails/1', 'workspace', true)).toBe(true);
    expect(isProtectedAdminApi('POST', '/api/v1/workspace/keys', undefined, true)).toBe(true);
  });

  it('데모 쿠키 서명 키는 ADMIN_PASSWORD가 아니다(쿠키로 비밀번호를 추측할 수 없게)', async () => {
    const { createHmac } = await import('node:crypto');
    const token = issueDemoSessionId();
    const dot = token.lastIndexOf('.');
    const id = token.slice(0, dot);
    const byPassword = createHmac('sha256', String(process.env.ADMIN_PASSWORD))
      .update(`marginproof-demo-session:v1:${id}`)
      .digest('base64url');
    expect(process.env.ADMIN_PASSWORD).toBeTruthy();
    expect(token.slice(dot + 1)).not.toBe(byPassword);
  });

  it('서명이 틀린 쿠키는 새로 발급한다(프록시·저장 모두)', async () => {
    // 서명 없는 임의 id와, 발급받은 id의 서명을 바꾼 쿠키는 모두 무효다
    const valid = issueDemoSessionId();
    const tampered = `${valid.slice(0, valid.lastIndexOf('.'))}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`;
    expect(verifiedDemoSessionId('visitor-aaaa')).toBeNull();
    expect(verifiedDemoSessionId(tampered)).toBeNull();
    expect(verifiedDemoSessionId(valid)).not.toBeNull();

    for (const forged of ['visitor-aaaa', tampered]) {
      const res = proxy(
        new NextRequest('http://localhost/overview', { headers: { cookie: `mp_demo=${forged}` } }),
      );
      const reissued = res.headers.get('set-cookie')?.match(/mp_demo=([^;]+)/)?.[1];
      expect(reissued).toBeTruthy();
      expect(reissued).not.toBe(forged);
      expect(verifiedDemoSessionId(reissued)).not.toBeNull();
    }
    // 유효한 쿠키는 다시 심지 않는다
    const ok = proxy(
      new NextRequest('http://localhost/overview', { headers: { cookie: `mp_demo=${valid}` } }),
    );
    expect(ok.headers.get('set-cookie') ?? '').not.toContain('mp_demo=');

    // 프록시를 거치지 않고 저장해도 위조 쿠키는 재발급되고, 변경은 새 복사본에 남는다
    setTestCookie('mp_demo', tampered);
    const { id, draft } = await ruleDraft();
    const savedRes = await patch(id, { ...draft, name: `${draft.name} (재발급)` });
    expect(savedRes.status).toBe(200);
    const reissued = getTestCookie('mp_demo');
    expect(reissued).not.toBe(tampered);
    expect(verifiedDemoSessionId(reissued)).not.toBeNull();
    const mine = await (await listRules()).json();
    expect(mine.rules.find((x: { id: number }) => x.id === id).name).toContain('재발급');
  });

  it('한 IP가 쿠키를 바꿔 가며 10번 저장해도 다른 방문자의 복사본은 남는다', async () => {
    process.env.MARGINPROOF_TRUST_PROXY = '1';
    const victim = issueDemoSessionId();
    setTestCookie('mp_demo', victim);
    const { id, draft } = await ruleDraft();
    const victimRes = await patch(
      id,
      { ...draft, name: `${draft.name} (피해자)` },
      'http://localhost',
      '203.0.113.1',
    );
    expect(victimRes.status).toBe(200);

    const statuses: number[] = [];
    let limitBody: { error?: string; code?: string } = {};
    for (let i = 0; i < 10; i++) {
      setTestCookie('mp_demo', issueDemoSessionId());
      const res = await patch(
        id,
        { ...draft, name: `${draft.name} (공격자${i})` },
        'http://localhost',
        '198.51.100.9',
      );
      statuses.push(res.status);
      if (res.status === 429 && !limitBody.error) limitBody = await res.json();
    }
    // 새 복사본은 10분에 3개까지, 나머지는 공유 읽기 전용 데모 + 안내(429)
    expect(statuses).toEqual([200, 200, 200, 429, 429, 429, 429, 429, 429, 429]);
    expect(limitBody.code).toBe('demo_copy_limit');
    expect(limitBody.error).toContain('공유 읽기 전용 데모');
    expect(limitBody.error).toContain('다시 시도');

    setTestCookie('mp_demo', victim);
    const mine = await (await listRules()).json();
    expect(mine.rules.find((x: { id: number }) => x.id === id).name).toContain('피해자');
  });
});
