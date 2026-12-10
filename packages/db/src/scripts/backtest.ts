/**
 * 월말 예측 백테스트 → docs/spec/08-forecast-backtest.md
 *   pnpm forecast:backtest
 * 정답을 아는 가상 월 6종 × seed 200개 × 경과 3~30일 = 33,600번 예측을 채점한다.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type BacktestRow,
  backtestMonth,
  backtestPhase,
  divRoundHalfUp,
  stddev,
  summarizeBacktest,
} from '@marginproof/core';
import { BACKTEST_FIRST_DOW, MONTH_SCENARIOS } from '@marginproof/demo-data';
import { findRepoRoot } from '../client';

export const SEEDS = 200;

export function runBacktest(seeds = SEEDS) {
  return MONTH_SCENARIOS.map((sc) => {
    const rows: BacktestRow[] = [];
    const legacy: { covered: boolean; phase: string }[] = [];
    for (let s = 1; s <= seeds; s++) {
      const y = sc.generate(s);
      rows.push(...backtestMonth(y, { firstDow: BACKTEST_FIRST_DOW }));
      // 비교용: 예전 구간 공식(σ·√R)의 적중률
      const actual = y.reduce((a, b) => a + b, 0);
      for (let E = 3; E < y.length; E++) {
        const obs = y.slice(0, E);
        const cum = obs.reduce((a, b) => a + b, 0);
        const f = divRoundHalfUp(cum * y.length, E);
        const band = Math.round(stddev(obs) * Math.sqrt(y.length - E) * 1.2816);
        legacy.push({ covered: actual >= f - band && actual <= f + band, phase: backtestPhase(E) });
      }
    }
    const legacyCov = (legacy.filter((r) => r.covered).length / legacy.length) * 100;
    return {
      scenario: sc,
      all: summarizeBacktest(rows),
      early: summarizeBacktest(rows.filter((r) => backtestPhase(r.elapsedDays) === 'early')),
      mid: summarizeBacktest(rows.filter((r) => backtestPhase(r.elapsedDays) === 'mid')),
      late: summarizeBacktest(rows.filter((r) => backtestPhase(r.elapsedDays) === 'late')),
      day10: summarizeBacktest(rows.filter((r) => r.elapsedDays === 10)),
      legacyCoveragePct: legacyCov,
    };
  });
}

const isMain = process.argv[1]?.endsWith('backtest.ts');
if (isMain) {
  const t0 = Date.now();
  const res = runBacktest();
  const f = (n: number) => n.toFixed(1);
  const lines = [
    '# 08. 월말 예측 백테스트',
    '',
    '> `pnpm forecast:backtest`가 생성하는 문서입니다. 손으로 고치지 마세요.',
    '',
    '데모 데이터는 10일치뿐이라 월말 예측을 채점할 수 없습니다. 그래서 **정답(31일 전체)을 아는 가상 월 6종**을 seed 고정으로 만들고,',
    `시나리오마다 seed ${SEEDS}개 × 경과 3~30일째에 예측을 돌려 실제 월말과 비교했습니다(총 ${(res.reduce((a, r) => a + r.all.n, 0)).toLocaleString('ko-KR')}번).`,
    '',
    '- **평균 오차**: |예측 − 실제| ÷ 실제의 평균. **치우침**: 부호 있는 오차의 평균(+면 과대 예측).',
    '- **구간 적중률**: 실제 월말이 p10~p90 안에 든 비율. 목표 **80%**. 너무 낮으면 구간이 거짓으로 좁고, 100%에 가까우면 쓸모없이 넓습니다.',
    '- 초반 = 경과 3~7일, 중반 = 8~20일, 후반 = 21~30일.',
    '',
    '## 결과',
    '',
    '| 시나리오 | 설명 | 평균 오차 초반 / 중반 / 후반 | 10일째 평균 오차 | 치우침(전체) | 구간 적중률 (이전 공식 → 지금) |',
    '| --- | --- | --- | --- | --- | --- |',
    ...res.map(
      (r) =>
        `| ${r.scenario.name} | ${r.scenario.description} | ${f(r.early.mapePct)}% / ${f(r.mid.mapePct)}% / ${f(r.late.mapePct)}% | ${f(r.day10.mapePct)}% | ${r.all.biasPct >= 0 ? '+' : ''}${f(r.all.biasPct)}% | ${r.legacyCoveragePct.toFixed(0)}% → **${r.all.coveragePct.toFixed(0)}%** |`,
    ),
    '',
    '## 이번에 바꾼 것',
    '',
    '1. **구간 공식 수정** — 예전: 일비용 표준편차 σ × √남은일수 × 1.2816. 남은 날의 흔들림만 보고 "며칠만 보고 잡은 평균 자체가 틀릴 수 있다"는 부분을 빠뜨려,',
    '   평탄한 달에서도 초반 적중률이 30%대였습니다. 지금: σ × √(남은일수 × 월일수 ÷ 경과일) × 1.2816.',
    '2. **추세 감지** — 경과 7일 이상에서 일비용에 직선을 맞춰 기울기 t값 ≥ 2이면 "증가/감소 추세"로 표시하고, 구간을 추세 연장 예측 쪽으로 넓힙니다.',
    '   예측값(가운데 숫자)은 선형 그대로 둡니다. 예측값까지 추세로 바꾸는 안도 시험했지만 평탄한 달의 오차가 1.3% → 2.0%로 나빠져 버렸습니다.',
    '3. **하한 = 이미 쓴 돈** — p10이 누적 비용보다 작게 나오지 않게 했습니다.',
    '',
    '## 한계 (정직하게)',
    '',
    '- **추세가 있으면 예측값이 치우칩니다.** 선형 예측은 "남은 날도 지금까지 평균만큼 쓴다"는 가정이라, 성장 중이면 적게, 감소 중이면 많게 봅니다. 구간을 넓혀 경고하지만 가운데 숫자는 그대로입니다. 화면에 「추세 감지」 배지가 뜨면 구간 끝 쪽도 보세요.',
    '- **월중 출시 같은 계단형 변화**는 7일 이상 지나야 잡힙니다. 출시 직후 며칠은 예측이 크게 낮습니다.',
    '- **아직 오지 않은 급증**(월말 배치 등)은 예측할 수 없습니다. 이미 지나간 급증은 표준편차를 키워 구간이 저절로 넓어집니다. 급증일이 정해져 있다면 예산에 따로 잡으세요.',
    '- 요일 계수(관측 28일 이상)는 매월 마지막 2~3일에만 쓰여 효과가 거의 없습니다. 지난달 데이터를 쓰는 요일 계수는 실데이터가 2개월 이상 쌓이면 다시 평가합니다.',
    '- 가상 시나리오의 노이즈는 일별 독립 정규분포입니다. 실데이터는 자기상관이 있어 구간이 더 자주 빗나갈 수 있습니다 → 실고객 2~3개월 데이터로 재측정이 필요합니다.',
    '',
    `생성: ${Date.now() - t0}ms`,
    '',
  ];
  const out = join(findRepoRoot(), 'docs/spec/08-forecast-backtest.md');
  writeFileSync(out, lines.join('\n'));
  for (const r of res)
    console.log(
      `${r.scenario.id.padEnd(8)} 오차 ${f(r.early.mapePct)}/${f(r.mid.mapePct)}/${f(r.late.mapePct)}% · 적중 ${r.legacyCoveragePct.toFixed(0)}→${r.all.coveragePct.toFixed(0)}%`,
    );
  console.log(`✔ ${out}`);
}
