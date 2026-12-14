import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST as login, DELETE as logout, GET as sessionStatus } from '@/app/api/v1/admin/session/route';
import { POST as createRule } from '@/app/api/v1/guardrails/route';
import { POST as setMode } from '@/app/api/v1/workspace/mode/route';
import { GET as workspace } from '@/app/api/v1/workspace/route';
import { isProtectedAdminApi, isProtectedAdminPage } from '@/lib/admin-access';
import {
  ADMIN_COOKIE,
  createAdminSessionToken,
  requireAdminSameOrigin,
  safeNextPath,
  verifyAdminSessionToken,
} from '@/lib/admin-auth';
import { LOGIN_MAX_IN_FLIGHT, loginDelayMs, loginFailureDelayMs, resetRateLimits } from '@/lib/http';
import { proxy } from '../proxy';

const originalPassword = process.env.ADMIN_PASSWORD;
const json = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

afterEach(() => {
  if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD;
  else process.env.ADMIN_PASSWORD = originalPassword;
  resetRateLimits();
});

describe('관리자 인증 설정', () => {
  it('ADMIN_PASSWORD가 없으면 기존 로컬 동작을 유지한다', async () => {
    delete process.env.ADMIN_PASSWORD;
    expect(await (await sessionStatus(new Request('http://localhost/api/v1/admin/session'))).json()).toEqual({
      configured: false,
      authenticated: true,
    });
    expect((await login(json('/api/v1/admin/session', { password: 'x' }))).status).toBe(404);
    expect(requireAdminSameOrigin(new Request('http://localhost/x', { method: 'POST' }))).toBeNull();
    expect(proxy(new NextRequest('http://localhost/settings')).headers.get('location')).toBeNull();
  });

  it('비밀번호가 맞으면 서명 세션 쿠키를 발급하고, 틀리면 401', async () => {
    process.env.ADMIN_PASSWORD = 'correct horse';
    resetRateLimits();
    expect((await login(json('/api/v1/admin/session', { password: 'wrong' }))).status).toBe(401);

    const r = await login(
      new Request('https://example.com/api/v1/admin/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://example.com' },
        body: JSON.stringify({ password: 'correct horse' }),
      }),
    );
    expect(r.status).toBe(200);
    const cookie = r.headers.get('set-cookie') ?? '';
    expect(cookie).toContain(`${ADMIN_COOKIE}=v1.`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=lax');
    expect(cookie).toContain('Secure');
    expect(cookie).not.toContain('correct horse');

    const token = cookie.split(';')[0]!.split('=')[1]!;
    expect(verifyAdminSessionToken(token)).toBe(true);
    expect(verifyAdminSessionToken(`${token}x`)).toBe(false);
    expect(
      await (
        await sessionStatus(
          new Request('http://localhost/api/v1/admin/session', {
            headers: { cookie: `${ADMIN_COOKIE}=${token}` },
          }),
        )
      ).json(),
    ).toEqual({ configured: true, authenticated: true });

    const out = await logout(new Request('http://localhost/api/v1/admin/session', { method: 'DELETE' }));
    expect(out.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  it('세션은 만료·비밀번호 변경 시 무효가 된다', () => {
    process.env.ADMIN_PASSWORD = 'first';
    const token = createAdminSessionToken(1_000_000)!;
    expect(verifyAdminSessionToken(token, 1_000_000)).toBe(true);
    expect(verifyAdminSessionToken(token, 1_000_000 + 13 * 60 * 60 * 1000)).toBe(false);
    process.env.ADMIN_PASSWORD = 'second';
    expect(verifyAdminSessionToken(token, 1_000_000)).toBe(false);
  });

  it('로그인 후 이동 경로는 내부 경로만 허용한다', () => {
    expect(safeNextPath('/settings?tab=keys')).toBe('/settings?tab=keys');
    expect(safeNextPath('https://evil.example')).toBe('/overview');
    expect(safeNextPath('//evil.example')).toBe('/overview');
    expect(safeNextPath('/login?next=/settings')).toBe('/overview');
  });
});

describe('보호 범위', () => {
  it('설정 변경·워크스페이스 API는 세션 없으면 401, 세션이 있으면 통과한다', async () => {
    process.env.ADMIN_PASSWORD = 'secret';
    expect((await createRule(json('/api/v1/guardrails', null))).status).toBe(401);
    expect((await workspace(new Request('http://localhost/api/v1/workspace'))).status).toBe(401);

    const token = createAdminSessionToken()!;
    const headers = { cookie: `${ADMIN_COOKIE}=${token}` };
    // 본문이 잘못돼 400이지만 인증은 통과했다는 뜻이다.
    expect((await createRule(json('/api/v1/guardrails', null, headers))).status).toBe(400);
    expect((await workspace(new Request('http://localhost/api/v1/workspace', { headers }))).status).toBe(200);
  });

  it('다른 출처에서 온 쿠키 요청은 403', async () => {
    process.env.ADMIN_PASSWORD = 'secret';
    const token = createAdminSessionToken()!;
    const r = await createRule(
      json('/api/v1/guardrails', null, {
        cookie: `${ADMIN_COOKIE}=${token}`,
        origin: 'https://evil.example',
      }),
    );
    expect(r.status).toBe(403);
  });

  it('데모 전환은 공개, 내 데이터 전환은 관리자만', async () => {
    process.env.ADMIN_PASSWORD = 'secret';
    expect((await setMode(json('/api/v1/workspace/mode', { mode: 'demo' }))).status).toBe(200);
    expect((await setMode(json('/api/v1/workspace/mode', { mode: 'workspace' }))).status).toBe(401);
    const token = createAdminSessionToken()!;
    expect(
      (
        await setMode(
          json('/api/v1/workspace/mode', { mode: 'workspace' }, { cookie: `${ADMIN_COOKIE}=${token}` }),
        )
      ).status,
    ).toBe(200);
  });

  it('프록시: 공개 데모는 열고 설정·내 데이터 화면은 로그인으로 보낸다', () => {
    process.env.ADMIN_PASSWORD = 'secret';
    expect(proxy(new NextRequest('http://localhost/overview')).headers.get('location')).toBeNull();
    expect(proxy(new NextRequest('http://localhost/api/v1/overview')).status).toBe(200);

    const settings = proxy(new NextRequest('http://localhost/settings'));
    expect(settings.status).toBe(307);
    expect(settings.headers.get('location')).toContain('/login?next=%2Fsettings');

    const workspacePage = proxy(
      new NextRequest('http://localhost/overview', { headers: { cookie: 'mp_ws=workspace' } }),
    );
    expect(workspacePage.headers.get('location')).toContain('/login?next=%2Foverview');

    const workspaceApi = proxy(
      new NextRequest('http://localhost/api/v1/overview', {
        headers: { cookie: 'mp_ws=workspace' },
      }),
    );
    expect(workspaceApi.status).toBe(401);

    // 기계 연동은 자체 키·서명을 쓰므로 관리자 쿠키와 별개다.
    expect(
      proxy(
        new NextRequest('http://localhost/api/v1/ingest/events', {
          method: 'POST',
          headers: { cookie: 'mp_ws=workspace' },
        }),
      ).status,
    ).toBe(200);
  });

  it('접근 범위 분류: 계산 API는 공개, 저장 API는 보호', () => {
    expect(isProtectedAdminApi('POST', '/api/v1/simulations', 'demo')).toBe(false);
    expect(isProtectedAdminApi('POST', '/api/v1/guardrails/preview', 'demo')).toBe(false);
    expect(isProtectedAdminApi('POST', '/api/v1/guardrails', 'demo')).toBe(true);
    expect(isProtectedAdminApi('GET', '/api/v1/workspace/keys', 'demo')).toBe(true);
    expect(isProtectedAdminApi('GET', '/api/v1/overview', 'workspace')).toBe(true);
    expect(isProtectedAdminPage('/overview', 'demo')).toBe(false);
    expect(isProtectedAdminPage('/overview', 'workspace')).toBe(true);
    expect(isProtectedAdminPage('/settings', 'demo')).toBe(true);
  });
});

describe('로그인 실패 지연(M3)', () => {
  it('지연은 실패 횟수에 비례해 늘고 최대 5초다', () => {
    expect(loginFailureDelayMs(10)).toBe(0);
    expect(loginFailureDelayMs(11)).toBe(500);
    expect(loginFailureDelayMs(15)).toBe(2_500);
    expect(loginFailureDelayMs(100)).toBe(5_000);
  });

  it('공격자가 20번 틀린 뒤에도 올바른 비밀번호는 성공하고 카운터가 리셋된다', async () => {
    process.env.ADMIN_PASSWORD = 'correct horse battery';
    process.env.MARGINPROOF_ADMIN_LOGIN_DELAY_UNIT_MS = '1';
    resetRateLimits();
    try {
      for (let i = 0; i < 20; i++) {
        expect((await login(json('/api/v1/admin/session', { password: 'wrong' }))).status).toBe(401);
      }
      expect(loginDelayMs('local')).toBeGreaterThan(0);
      const ok = await login(json('/api/v1/admin/session', { password: 'correct horse battery' }));
      expect(ok.status).toBe(200);
      expect(loginDelayMs('local')).toBe(0);
    } finally {
      delete process.env.MARGINPROOF_ADMIN_LOGIN_DELAY_UNIT_MS;
    }
  });

  it('동시에 보낸 시도는 처리 중 슬롯 수만큼만 비밀번호를 확인한다(지연 우회 차단)', async () => {
    process.env.ADMIN_PASSWORD = 'correct horse battery';
    process.env.MARGINPROOF_ADMIN_LOGIN_DELAY_UNIT_MS = '20';
    resetRateLimits();
    try {
      for (let i = 0; i < 11; i++) await login(json('/api/v1/admin/session', { password: 'wrong' }));
      const burst = await Promise.all(
        Array.from({ length: 10 }, () => login(json('/api/v1/admin/session', { password: 'wrong' }))),
      );
      const statuses = burst.map((r) => r.status);
      expect(statuses.filter((s) => s === 401)).toHaveLength(LOGIN_MAX_IN_FLIGHT);
      expect(statuses.filter((s) => s === 429)).toHaveLength(10 - LOGIN_MAX_IN_FLIGHT);
      // 슬롯이 비면 올바른 비밀번호는 통과한다(잠기지 않음)
      expect((await login(json('/api/v1/admin/session', { password: 'correct horse battery' }))).status).toBe(
        200,
      );
    } finally {
      delete process.env.MARGINPROOF_ADMIN_LOGIN_DELAY_UNIT_MS;
    }
  });

  it('IP를 알 수 있으면 IP당 분당 10회로 자르고, 다른 IP는 영향받지 않는다', async () => {
    process.env.ADMIN_PASSWORD = 'correct horse battery';
    process.env.MARGINPROOF_TRUST_PROXY = '1';
    resetRateLimits();
    try {
      const from = (ip: string, password: string) =>
        login(json('/api/v1/admin/session', { password }, { 'x-forwarded-for': ip }));
      for (let i = 0; i < 10; i++) expect((await from('203.0.113.9', 'wrong')).status).toBe(401);
      expect((await from('203.0.113.9', 'wrong')).status).toBe(429);
      expect((await from('198.51.100.7', 'correct horse battery')).status).toBe(200);
    } finally {
      delete process.env.MARGINPROOF_TRUST_PROXY;
    }
  });

  it('12자보다 짧은 비밀번호는 경고를 남긴다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    process.env.ADMIN_PASSWORD = 'short';
    vi.resetModules();
    try {
      const fresh = await import('@/lib/admin-auth');
      expect(fresh.adminAuthConfigured()).toBe(true);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('12자보다 짧습니다'));
    } finally {
      warn.mockRestore();
      vi.resetModules();
    }
  });
});
