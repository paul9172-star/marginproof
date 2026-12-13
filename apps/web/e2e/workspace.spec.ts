/**
 * 내 워크스페이스 — 처음 받은 사람이 자기 데이터로 쓰는 흐름 전체.
 * 같은 서버로 여러 번 돌려도 되게(서비스 slug·CSV 내용을 실행마다 다르게) 짰다.
 */
import { createHmac } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';

const RUN = Date.now().toString(36);
const SLUG = `e2e-${RUN}`;
const NAME = `E2E 봇 ${RUN}`;
const SALT = `salt-${RUN}`;
const ref = (uid: string) => createHmac('sha256', SALT).update(uid).digest('hex');

test.describe.configure({ mode: 'serial' });
let page: Page;
let key = '';

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
});
test.afterAll(async () => {
  await page.close();
});

test('1. 「내 데이터」로 전환 → 처음이면 워크스페이스 만들기', async () => {
  await page.goto('/overview', { waitUntil: 'networkidle' });
  const mine = page.getByRole('button', { name: '내 데이터', exact: true });
  await mine.click();
  await expect(mine).toHaveAttribute('aria-pressed', 'true');
  await page.waitForLoadState('networkidle');
  const start = page.getByRole('button', { name: '내 데이터로 시작' });
  if ((await start.count()) > 0) {
    await start.click();
    await page.waitForURL('**/settings');
  } else {
    await page.goto('/settings', { waitUntil: 'networkidle' });
  }
  await expect(page.getByRole('heading', { name: '서비스(AI 기능)' })).toBeVisible();
});

test('2. 서비스 등록 · API 키 발급(원문은 한 번만)', async () => {
  const add = page.getByRole('button', { name: '+ 서비스 추가' });
  if (await add.isVisible()) await add.click();
  await page.getByPlaceholder('예: 고객상담 챗봇').fill(NAME);
  await page.getByPlaceholder('support-bot').fill(SLUG);
  await page.getByPlaceholder('gpt-4o', { exact: true }).fill('gpt-4o-mini');
  await page.locator('#services').getByRole('button', { name: '저장', exact: true }).click();
  await expect(page.getByText(`저장했습니다: ${NAME}`)).toBeVisible();
  await page.getByPlaceholder('예: production').fill(`e2e ${RUN}`);
  await page.getByRole('button', { name: '새 키 발급' }).click();
  key = ((await page.locator('code', { hasText: 'mp_live_' }).first().textContent()) ?? '').trim();
  expect(key).toMatch(/^mp_live_/);
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.locator('code', { hasText: key })).toHaveCount(0); // 새로고침하면 다시 볼 수 없다
});

test('3. SDK 형식으로 수집 → 전사 종합·서비스 화면에 바로 반영', async () => {
  const now = Date.now();
  const events = Array.from({ length: 30 }, (_, i) => ({
    trace_id: `${RUN}-${i}`,
    service: SLUG,
    provider: 'openai',
    model: 'gpt-4o-mini',
    input_tokens: 10_000,
    output_tokens: 2_000,
    started_at: new Date(now - (i % 3) * 3_600_000).toISOString(),
    status: 'ok',
    user_ref: ref(`user-${i % 3}`),
    prompt: '원문은 저장되면 안 됩니다',
  }));
  const r = await page.request.post('/api/v1/ingest/events', {
    headers: { 'x-api-key': key },
    data: { events },
  });
  expect(r.status()).toBe(200);
  expect(await r.json()).toMatchObject({ accepted: 30, dropped: ['prompt'] });
  expect(
    (
      await page.request.post('/api/v1/ingest/events', {
        headers: { 'x-api-key': 'mp_local_dev' },
        data: { events: [] },
      })
    ).status(),
  ).toBe(401);
  await page.goto('/overview', { waitUntil: 'networkidle' });
  await expect(page.getByRole('cell', { name: NAME })).toBeVisible();
  // gpt-4o-mini: 10,000×0.15 + 2,000×0.6 = 2,700 micros/건 × 1,380 ≈ ₩3.73 → 건당 ₩4
  const row = page.getByRole('row', { name: new RegExp(NAME) });
  await expect(row.getByText('₩4', { exact: true })).toBeVisible();
});

test('4. 구독 매출 CSV — 유저 ID는 브라우저에서 해시 → 적자 유저 화면에 매출 반영', async () => {
  await page.goto('/settings#subscriptions', { waitUntil: 'networkidle' });
  await page.locator('#subscriptions input[type=password]').fill(SALT);
  const csv = [
    'user_id,service,plan,monthly_fee',
    `user-0,${SLUG},Pro,19000`,
    `user-1,${SLUG},Pro,19000`,
    `user-2,${SLUG},Basic,100`,
  ].join('\n');
  await page
    .locator('#subscriptions input[type=file]')
    .setInputFiles({ name: 'subs.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.getByRole('radio', { name: '추가하기' }).check();
  const [req] = await Promise.all([
    page.waitForRequest((r) => r.url().endsWith('/api/v1/workspace/subscriptions')),
    page.getByRole('button', { name: '구독 저장' }).click(),
  ]);
  expect(req.postData()).not.toContain('user-0'); // 원문 ID는 서버에 가지 않는다
  expect(req.postData()).toContain(ref('user-0'));
  await expect(page.getByText(/저장 3건/)).toBeVisible();
  await page.goto(`/users?service=${SLUG}`, { waitUntil: 'networkidle' });
  await expect(page.getByRole('cell', { name: '₩19,000' }).first()).toBeVisible();
});

test('5. 단가 고치기 → 비용 다시 계산 → 기본값으로', async () => {
  await page.goto('/settings#prices', { waitUntil: 'networkidle' });
  await page
    .getByRole('row', { name: /gpt-4o-mini/ })
    .getByRole('button', { name: '고치기' })
    .click();
  const prices = page.locator('#prices');
  await prices.getByLabel('입력 $/1M').fill('0.3');
  await prices.getByRole('button', { name: '저장', exact: true }).click();
  await expect(page.getByText('저장했습니다: gpt-4o-mini')).toBeVisible();
  await expect(page.getByRole('row', { name: /gpt-4o-mini/ }).getByText('내 단가')).toBeVisible();
  await page.getByRole('button', { name: '비용 다시 계산' }).click();
  await expect(page.getByText(/건의 금액을 다시 계산했습니다/)).toBeVisible();
  await page
    .getByRole('row', { name: /gpt-4o-mini/ })
    .getByRole('button', { name: '기본값으로' })
    .click();
  await expect(page.getByRole('row', { name: /gpt-4o-mini/ }).getByText('내 단가')).toHaveCount(0);
  await page.getByRole('button', { name: '비용 다시 계산' }).click();
  await expect(page.getByText(/건의 금액을 다시 계산했습니다/)).toBeVisible();
});

test('6. 사용량 CSV 저장 → 같은 파일은 거부 → 되돌리기', async () => {
  const day = new Date().toISOString().slice(0, 10);
  const csv = [
    'timestamp,model,input_tokens,output_tokens,service',
    `${day}T01:00:00Z,gpt-4o-mini,5000,1000,csv-${RUN}`,
    `${day}T02:00:00Z,gpt-4o-mini,6000,1200,csv-${RUN}`,
  ].join('\n');
  const file = { name: `usage-${RUN}.csv`, mimeType: 'text/csv', buffer: Buffer.from(csv) };
  await page.goto('/import', { waitUntil: 'networkidle' });
  await page.locator('input[type=file]').setInputFiles(file);
  await expect(page.getByText('인사이트 1')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: '내 워크스페이스에 저장' }).click();
  // trace_id가 없는 파일 → '호출 1건 = 업무 1건' 안내와 「호출 기준」 표시
  await expect(page.getByRole('note').filter({ hasText: "'호출 1건 = 업무 1건'으로 셉니다" })).toBeVisible();
  await expect(page.getByText(/호출 기준 · 업무 2건 저장/)).toBeVisible();
  await page.getByRole('button', { name: '내 워크스페이스에 저장' }).click();
  await expect(page.getByText(/이미 저장한 파일/)).toBeVisible();
  await page.goto('/settings#imports', { waitUntil: 'networkidle' });
  const row = page.getByRole('row', { name: new RegExp(`usage-${RUN}`) });
  await expect(row).toBeVisible();
  await expect(row.getByText('호출 기준')).toBeVisible();
  // 연동 확인: CSV 서비스에 경고, 최근 호출에 CSV 줄
  const check = page.locator('#check');
  await expect(check.getByText(new RegExp(`csv-${RUN}.*'호출 1건 = 업무 1건'으로 잡혔습니다`))).toBeVisible();
  await expect(check.getByRole('row', { name: new RegExp(`csv-${RUN}.*CSV`) }).first()).toBeVisible();
  await check.getByRole('button', { name: '다시 확인' }).click();
  await expect(check.getByText(/\d{2}:\d{2}:\d{2} 확인/)).toBeVisible();
  page.once('dialog', (d) => d.accept());
  await row.getByRole('button', { name: '되돌리기' }).click();
  await expect(page.getByRole('row', { name: new RegExp(`usage-${RUN}`) })).toHaveCount(0);
});

test('7. 데모로 돌아가면 데모 숫자는 그대로', async () => {
  await page.getByRole('button', { name: '데모', exact: true }).click();
  await page.goto('/overview', { waitUntil: 'networkidle' });
  await expect(page.getByText('₩4,837,508')).toBeVisible();
});
