/**
 * README용 스크린샷 → docs/images/*.png
 *
 *   pnpm db:reset          # 데모 숫자를 seed=42 기준으로
 *   pnpm dev               # (다른 터미널) http://localhost:3000
 *   pnpm screenshots       # 1440×900, 레티나(2배) PNG 8장
 *
 * 처음 한 번: pnpm --filter @marginproof/web exec playwright install chromium
 * 다른 주소: SCREENSHOT_BASE_URL=http://localhost:3100 pnpm screenshots
 */
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const BASE = process.env.SCREENSHOT_BASE_URL ?? 'http://localhost:3000';
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'docs', 'images');

/** 파일 이름은 README가 참조하므로 바꾸면 README도 같이 고친다 */
const SHOTS = [
  { file: '01-overview.png', path: '/overview', title: '전사 종합' },
  { file: '02-services.png', path: '/services', title: '서비스별 원가' },
  { file: '03-service-detail.png', path: '/services/resume', title: '서비스 상세(자소서 첨삭 AI)' },
  { file: '04-users.png', path: '/users', title: '적자 유저 관리' },
  {
    file: '05-simulator.png',
    path: '/simulator?service=resume',
    title: '절감 시뮬레이터(70% 전환 + 캐싱)',
    async prepare(page) {
      await page.getByLabel('경량 모델 전환 비율').fill('70');
      await page.getByRole('switch', { name: '시맨틱 캐싱' }).click();
      await page.getByText('(-58.4%)').waitFor();
    },
  },
  { file: '06-pr.png', path: '/pr', title: 'PR 원가 감시' },
  {
    file: '07-budget.png',
    path: '/budget',
    title: '예산·가드레일',
    async prepare(page) {
      await page.getByText('발동 1건').waitFor({ timeout: 10_000 });
    },
  },
  {
    file: '08-import.png',
    path: '/import',
    title: 'CSV 업로드(샘플 분석 결과)',
    async prepare(page) {
      await page.getByRole('button', { name: '샘플 CSV로 해보기' }).click();
      await page.getByText('인사이트 3').waitFor({ timeout: 20_000 });
    },
  },
];

const ok = await fetch(`${BASE}/overview`).then(
  (r) => r.ok,
  () => false,
);
if (!ok) {
  console.error(`✖ ${BASE} 에 연결할 수 없습니다. 다른 터미널에서 \`pnpm dev\`를 먼저 실행하세요.`);
  process.exit(1);
}

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch(
  process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {},
);
const ctx = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
  locale: 'ko-KR',
  colorScheme: 'light',
});
const page = await ctx.newPage();
for (const s of SHOTS) {
  await page.goto(BASE + s.path, { waitUntil: 'networkidle' });
  // 개발 서버의 Next.js 표시(왼쪽 아래 "N")는 찍지 않는다
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
  await s.prepare?.(page);
  // 차트 애니메이션·글꼴이 자리 잡을 시간
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(800);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: join(OUT, s.file) });
  console.log(`✔ docs/images/${s.file} — ${s.title}`);
}
await browser.close();
