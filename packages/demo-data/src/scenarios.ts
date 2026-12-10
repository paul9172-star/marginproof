/**
 * 예측 백테스트용 가상 월(정답을 아는 31일 일별 원가). seed 고정 → 같은 결과.
 * 기준 일비용은 데모 전사 평균(약 ₩48만)에 맞췄다. 노이즈는 일별 독립 정규(변동계수 cv).
 */
import { mulberry32, type Rng } from './prng';

export interface MonthScenario {
  id: string;
  name: string;
  /** 사람이 읽는 설명 */
  description: string;
  /** seed별 31일 일별 원가(원) */
  generate(seed: number): number[];
}

const BASE = 480_000;
const DAYS = 31;
/** 2026-12-01 = 화요일. 요일 계수(일~토): 주말이 낮다 — 데모 생성기와 같은 성격 */
const FIRST_DOW = 2;
const DOW_W = [0.83, 1.03, 1.02, 1.04, 1.05, 1.06, 0.92];

function normal(rng: Rng): number {
  // Box–Muller
  const u = 1 - rng();
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function series(seed: number, cv: number, level: (day: number, rng: Rng) => number): number[] {
  const rng = mulberry32(seed);
  return Array.from({ length: DAYS }, (_, d) => {
    const mu = level(d, rng);
    return Math.max(0, Math.round(mu * (1 + cv * normal(rng))));
  });
}

const dow = (d: number) => DOW_W[(FIRST_DOW + d) % 7]!;

export const MONTH_SCENARIOS: MonthScenario[] = [
  {
    id: 'flat',
    name: '평탄',
    description: '사용량 일정, 일별 변동 ±8%',
    generate: (s) => series(s, 0.08, () => BASE),
  },
  {
    id: 'weekly',
    name: '요일 패턴',
    description: '주말 −8%·일요일 −17%, 변동 ±6% (데모와 같은 성격)',
    generate: (s) => series(s, 0.06, (d) => BASE * dow(d)),
  },
  {
    id: 'growth',
    name: '성장 주 +5%',
    description: '사용자가 늘어 주마다 5%씩 증가 + 요일 패턴',
    generate: (s) => series(s, 0.06, (d) => BASE * dow(d) * 1.05 ** (d / 7)),
  },
  {
    id: 'decline',
    name: '감소 주 −5%',
    description: '최적화 배포 후 주마다 5%씩 감소 + 요일 패턴',
    generate: (s) => series(s, 0.06, (d) => BASE * dow(d) * 0.95 ** (d / 7)),
  },
  {
    id: 'spike',
    name: '하루 급증',
    description: '임의의 하루에 배치 작업으로 4배(월중 1회)',
    generate: (s) => {
      const spikeDay = Math.floor(mulberry32(s ^ 0x5eed)() * DAYS);
      return series(s, 0.06, (d) => BASE * dow(d) * (d === spikeDay ? 4 : 1));
    },
  },
  {
    id: 'launch',
    name: '월중 출시',
    description: '15일에 새 AI 기능 출시 → 이후 1.6배',
    generate: (s) => series(s, 0.06, (d) => BASE * dow(d) * (d >= 14 ? 1.6 : 1)),
  },
];

export const BACKTEST_FIRST_DOW = FIRST_DOW;
