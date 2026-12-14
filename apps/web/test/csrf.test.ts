import { createHmac } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it } from 'vitest';
import { POST as webhook } from '@/app/api/v1/github/webhook/route';
import { POST as guardrailCheck } from '@/app/api/v1/guardrails/check/route';
import { POST as guardrailReport } from '@/app/api/v1/guardrails/report/route';
import { POST as importCsv } from '@/app/api/v1/imports/route';
import { POST as ingest } from '@/app/api/v1/ingest/events/route';
import { POST as createKey } from '@/app/api/v1/workspace/keys/route';
import { requireAdminSameOrigin } from '@/lib/admin-auth';
import { requireBrowserWriteRequest, sameOrigin } from '@/lib/csrf';
import { readJson, resetRateLimits } from '@/lib/http';
import { proxy } from '../proxy';

const U = 'http://localhost/api/v1';
const originalPassword = process.env.ADMIN_PASSWORD;

afterEach(() => {
  if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD;
  else process.env.ADMIN_PASSWORD = originalPassword;
  delete process.env.GITHUB_APP_ID;
  delete process.env.GITHUB_PRIVATE_KEY;
  delete process.env.GITHUB_WEBHOOK_SECRET;
  resetRateLimits();
});

const request = (path: string, init: RequestInit = {}) => new Request(`${U}${path}`, init);
const jsonRequest = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

describe('같은 출처 검사', () => {
  it('Origin을 우선하고, 없으면 Referer를 본다', () => {
    expect(sameOrigin(request('/workspace/keys', { headers: { origin: 'http://localhost' } }))).toBe(true);
    expect(sameOrigin(request('/workspace/keys', { headers: { origin: 'https://evil.example' } }))).toBe(
      false,
    );
    expect(
      sameOrigin(request('/workspace/keys', { headers: { referer: 'http://localhost/settings' } })),
    ).toBe(true);
    expect(
      sameOrigin(request('/workspace/keys', { headers: { referer: 'https://evil.example/form' } })),
    ).toBe(false);
    // Origin이 잘못됐으면 같은 출처 Referer를 붙여 우회할 수 없다.
    expect(
      sameOrigin(
        request('/workspace/keys', {
          headers: { origin: 'null', referer: 'http://localhost/settings' },
        }),
      ),
    ).toBe(false);
  });

  it('둘 다 없는 서버·CLI 요청은 받고, cross-site로 표시된 브라우저 요청은 막는다', () => {
    expect(sameOrigin(request('/workspace/keys', { method: 'POST' }))).toBe(true);
    expect(
      sameOrigin(request('/workspace/keys', { method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } })),
    ).toBe(false);
  });

  it('ADMIN_PASSWORD가 없어도 다른 출처의 관리자 API 요청은 403', () => {
    delete process.env.ADMIN_PASSWORD;
    const denied = requireAdminSameOrigin(
      request('/workspace/keys', { method: 'POST', headers: { origin: 'https://evil.example' } }),
    );
    expect(denied?.status).toBe(403);
    expect(
      requireAdminSameOrigin(
        request('/workspace/keys', { method: 'POST', headers: { origin: 'http://localhost' } }),
      ),
    ).toBeNull();
  });
});

describe('Content-Type 강제', () => {
  it('readJson은 text/plain JSON을 읽지 않고 415, application/json과 +json은 받는다', async () => {
    const plain = await readJson(
      request('/workspace/keys', {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: '{"name":"x"}',
      }),
      1024,
    );
    expect(plain.ok).toBe(false);
    if (!plain.ok) expect(plain.res.status).toBe(415);

    const missing = await readJson(request('/workspace/keys', { method: 'POST', body: '{}' }), 1024);
    expect(missing.ok).toBe(false);

    for (const contentType of ['application/json; charset=utf-8', 'application/vnd.marginproof+json']) {
      const read = await readJson(
        request('/workspace/keys', {
          method: 'POST',
          headers: { 'content-type': contentType },
          body: '{"ok":true}',
        }),
        1024,
      );
      expect(read).toEqual({ ok: true, value: { ok: true } });
    }
  });

  it('브라우저 쓰기 API: 다른 출처 403, 같은 출처라도 text/plain이면 415', async () => {
    delete process.env.ADMIN_PASSWORD;
    expect(
      (await createKey(jsonRequest('/workspace/keys', { name: 'x' }, { origin: 'https://evil.example' })))
        .status,
    ).toBe(403);
    expect(
      (
        await createKey(
          request('/workspace/keys', {
            method: 'POST',
            headers: { 'content-type': 'text/plain', origin: 'http://localhost' },
            body: '{"name":"x"}',
          }),
        )
      ).status,
    ).toBe(415);
  });

  it('multipart 업로드: 다른 출처 403, 같은 출처 multipart는 기존 검증으로 진행', async () => {
    const form = (headers: Record<string, string> = {}) => {
      const body = new FormData();
      body.append('note', 'x');
      return request('/imports', { method: 'POST', headers, body });
    };
    expect((await importCsv(form({ origin: 'https://evil.example' }))).status).toBe(403);
    expect((await importCsv(form({ origin: 'http://localhost' }))).status).toBe(400);
    expect(
      (
        await importCsv(
          request('/imports', {
            method: 'POST',
            headers: { 'content-type': 'text/plain', origin: 'http://localhost' },
            body: 'x',
          }),
        )
      ).status,
    ).toBe(415);
  });
});

describe('프록시 1차 방어', () => {
  it('관리자 인증이 꺼져 있어도 브라우저 쓰기 요청을 검사한다', () => {
    delete process.env.ADMIN_PASSWORD;
    const evil = proxy(
      new NextRequest(`${U}/workspace/keys`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
        body: '{}',
      }),
    );
    expect(evil.status).toBe(403);

    const plain = proxy(
      new NextRequest(`${U}/workspace/keys`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain', origin: 'http://localhost' },
        body: '{}',
      }),
    );
    expect(plain.status).toBe(415);

    const noBodyDelete = proxy(
      new NextRequest(`${U}/workspace/keys/1`, {
        method: 'DELETE',
        headers: { origin: 'http://localhost' },
      }),
    );
    expect(noBodyDelete.status).toBe(200);
  });

  it('기계 연동은 프록시 출처·형식 검사에서 제외한다', () => {
    const req = new NextRequest(`${U}/ingest/events`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', origin: 'https://evil.example' },
      body: '{}',
    });
    expect(requireBrowserWriteRequest(req)).toBeNull();
    expect(proxy(req).status).toBe(200);
  });
});

describe('기계 연동 유지', () => {
  it('수집 API: Origin 없는 JSON + API 키는 통과, text/plain은 415', async () => {
    expect(
      (await ingest(jsonRequest('/ingest/events', { events: [] }, { 'x-api-key': 'mp_local_dev' }))).status,
    ).toBe(200);
    expect(
      (
        await ingest(
          request('/ingest/events', {
            method: 'POST',
            headers: { 'content-type': 'text/plain', 'x-api-key': 'mp_local_dev' },
            body: '{"events":[]}',
          }),
        )
      ).status,
    ).toBe(415);
  });

  it('가드레일 프록시 API: Origin 없는 JSON은 통과, text/plain은 415', async () => {
    expect((await guardrailCheck(jsonRequest('/guardrails/check', { user_ref: 'unknown' }))).status).toBe(
      200,
    );
    expect(
      (
        await guardrailCheck(
          request('/guardrails/check', {
            method: 'POST',
            headers: { 'content-type': 'text/plain' },
            body: '{"user_ref":"unknown"}',
          }),
        )
      ).status,
    ).toBe(415);
    expect(
      (
        await guardrailReport(
          request('/guardrails/report', {
            method: 'POST',
            headers: { 'content-type': 'text/plain', 'x-api-key': 'mp_local_dev' },
            body: '{}',
          }),
        )
      ).status,
    ).toBe(415);
  });

  it('GitHub 웹훅은 출처·Content-Type이 아니라 서명으로 검증한다', async () => {
    const secret = 'whsec_csrf_test';
    process.env.GITHUB_APP_ID = '1';
    process.env.GITHUB_PRIVATE_KEY = 'x';
    process.env.GITHUB_WEBHOOK_SECRET = secret;
    const body = '{}';
    const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
    const r = await webhook(
      request('/github/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'text/plain',
          origin: 'https://evil.example',
          'x-github-event': 'ping',
          'x-hub-signature-256': signature,
        },
        body,
      }),
    );
    expect(r.status).toBe(200);
  });
});
