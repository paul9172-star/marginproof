import { expect, test } from '@playwright/test';
import { GOLDEN } from '../../../packages/db/test/golden';

const won = (n: number) => `₩${n.toLocaleString('ko-KR')}`;

test('1. 데모 진입: / → 전사 종합', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/overview$/);
  await expect(page.getByText('서비스별 원가 및 마진 현황')).toBeVisible();
});

test('2. KPI가 §7 골든 숫자와 같다', async ({ page }) => {
  await page.goto('/overview');
  await expect(page.getByText(won(GOLDEN.costKrw)).first()).toBeVisible();
  await expect(page.getByText(won(GOLDEN.forecastKrw)).first()).toBeVisible();
  await expect(page.getByText(`${GOLDEN.aiMarginPct}%`).first()).toBeVisible();
  await expect(page.getByText('18명').first()).toBeVisible();
});

test('3. 드릴다운: 서비스 행 클릭 → 서비스 상세', async ({ page }) => {
  await page.goto('/overview');
  await page.getByRole('row', { name: '자소서 첨삭 AI 상세 보기' }).click();
  await expect(page).toHaveURL(/\/services\/resume$/);
  await expect(page.getByText('업무 1건 원가').first()).toBeVisible();
  await expect(page.getByText('여기부터 줄이세요')).toBeVisible();
});

test('4. 시뮬레이터: 70% 전환 + 캐싱 → After 갱신, 규칙 적용 드로어', async ({ page }) => {
  await page.goto('/simulator?service=resume', { waitUntil: 'networkidle' });
  await page.getByLabel('경량 모델 전환 비율').fill('70');
  await page.getByRole('switch', { name: '시맨틱 캐싱' }).click();
  await expect(page.getByText('(-58.4%)')).toBeVisible();
  await page.getByRole('button', { name: '규칙 적용' }).click();
  await expect(page.getByText('litellm-config.yaml')).toBeVisible();
});

test('5. CSV: 샘플 업로드 → 인사이트 3개', async ({ page }) => {
  await page.goto('/import', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '샘플 CSV로 해보기' }).click();
  await expect(page.getByText('인사이트 3')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('단가 미등록')).toHaveCount(0);
});

test('6. PR 원가 감시: 이력 표 + diff 분석 플레이그라운드', async ({ page }) => {
  await page.goto('/pr', { waitUntil: 'networkidle' });
  await expect(page.getByText('#141')).toBeVisible();
  await page.getByRole('button', { name: 'RAG top_k 3→10' }).click();
  await page.getByRole('button', { name: '원가 영향 분석' }).click();
  await expect(page.getByText('rag_top_k')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/건당 \+26\.\d%/)).toBeVisible();
});

test('7. 가드레일 편집기: 임계치를 바꾸면 미리보기가 다시 계산된다', async ({ page }) => {
  await page.goto('/budget', { waitUntil: 'networkidle' });
  await expect(page.getByText('미리보기 — 이 규칙이면')).toBeVisible();
  await expect(page.getByText('발동 1건')).toBeVisible({ timeout: 10_000 });
  const downgrade = page.locator('label', { hasText: '자동 강등' }).first().locator('input');
  await downgrade.fill('110');
  await expect(
    page.getByText('이번 달에는 발동하지 않았을 것입니다.').or(page.getByText(/발동 \d건/)),
  ).toBeVisible();
  await expect(page.locator('li', { hasText: '경보' }).first()).toBeVisible({ timeout: 10_000 });
});

test('8. 시뮬레이터에 비용-품질 프론티어', async ({ page }) => {
  await page.goto('/simulator?service=resume');
  await expect(page.getByText('비용-품질 프론티어')).toBeVisible();
  await expect(page.getByText('교체 후보').first()).toBeVisible();
});

test('9. 사내 번역기: 행동 기반 ROI', async ({ page }) => {
  await page.goto('/services/translate');
  await expect(page.getByText('행동 기반 ROI')).toBeVisible();
  await expect(page.getByText('89.0%').first()).toBeVisible();
});

test('10. 연동 가이드: 문서가 화면에 보이고 문서 사이를 오간다', async ({ page }) => {
  await page.goto('/guide');
  await expect(page.getByRole('heading', { level: 1, name: '연동·사용 가이드' })).toBeVisible();
  await expect(page.locator('.mp-doc h2')).toHaveCount(10);
  await page
    .getByRole('navigation', { name: '문서 목차' })
    .getByRole('link', { name: '내 데이터로 쓰기' })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: '내 데이터로 쓰기' })).toBeVisible();
});
