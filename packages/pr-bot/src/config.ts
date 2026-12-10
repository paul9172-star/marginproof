/**
 * `.marginproof.yml` — 저장소별 봇 설정(기획서의 .aifinops.yml을 제품명에 맞춰 개명).
 */
import { parse } from 'yaml';

export interface Profile {
  service: string;
  model: string;
  avgInputTokens: number;
  avgOutputTokens: number;
  callsPerTrace: number;
  retryRate: number;
  /** 입력 중 캐시 읽기 비율(0~1) */
  cachedShare: number;
  monthlyTraces: number;
  /** 실측(Marginproof 운영 trace) 또는 수동 설정 */
  source: 'measured' | 'config';
  sampleTraces?: number;
}

export interface BotConfig {
  service: string;
  /** 분석 대상 경로(비면 전체) */
  paths: string[];
  exclude: string[];
  /** 프롬프트 파일로 취급할 경로 */
  promptPaths: string[];
  gate: 'warn' | 'block';
  thresholds: { pct: number; blockPct: number; absKrw: number; monthlyKrw: number; calls: number };
  /** Marginproof 주소(실측 프로파일 조회). 없으면 profile 수동값 */
  api?: string;
  profile?: Partial<Profile>;
  imageTokens: number;
  ragChunkTokens: number;
  loopIterations: number;
  cacheableShare: number;
  usdKrw: number;
  overrideLabel: string;
}

export const DEFAULT_CONFIG: BotConfig = {
  service: 'default',
  paths: [],
  exclude: [
    '**/*.test.*',
    '**/*.spec.*',
    '**/__tests__/**',
    'docs/**',
    '**/*.md',
    '**/node_modules/**',
    '**/*.lock',
    'pnpm-lock.yaml',
    'package-lock.json',
  ],
  promptPaths: ['**/*.prompt', '**/*.prompt.*', '**/prompts/**', '**/prompt/**'],
  gate: 'warn',
  thresholds: { pct: 20, blockPct: 50, absKrw: 100, monthlyKrw: 100_000, calls: 3 },
  imageTokens: 1_000,
  ragChunkTokens: 400,
  loopIterations: 3,
  cacheableShare: 0.5,
  usdKrw: 1380,
  overrideLabel: 'cost-override',
};

interface RawConfig {
  service?: string;
  paths?: string[];
  exclude?: string[];
  prompt_paths?: string[];
  gate?: 'warn' | 'block';
  thresholds?: { pct?: number; block_pct?: number; abs_krw?: number; monthly_krw?: number; calls?: number };
  api?: string;
  profile?: {
    model?: string;
    avg_input_tokens?: number;
    avg_output_tokens?: number;
    calls_per_trace?: number;
    retry_rate?: number;
    cached_share?: number;
    monthly_traces?: number;
  };
  image_tokens?: number;
  rag_chunk_tokens?: number;
  loop_iterations?: number;
  cacheable_share?: number;
  usd_krw?: number;
  override_label?: string;
}

export function parseConfig(yamlText: string | null | undefined): BotConfig {
  const raw = (yamlText ? (parse(yamlText) as RawConfig | null) : null) ?? {};
  const d = DEFAULT_CONFIG;
  const t = raw.thresholds ?? {};
  const p = raw.profile;
  return {
    service: raw.service ?? d.service,
    paths: raw.paths ?? d.paths,
    // 기본 제외 목록은 항상 유지하고 사용자 것을 더한다
    exclude: [...d.exclude, ...(raw.exclude ?? [])],
    promptPaths: [...d.promptPaths, ...(raw.prompt_paths ?? [])],
    gate: raw.gate === 'block' ? 'block' : 'warn',
    thresholds: {
      pct: t.pct ?? d.thresholds.pct,
      blockPct: t.block_pct ?? d.thresholds.blockPct,
      absKrw: t.abs_krw ?? d.thresholds.absKrw,
      monthlyKrw: t.monthly_krw ?? d.thresholds.monthlyKrw,
      calls: t.calls ?? d.thresholds.calls,
    },
    api: raw.api,
    profile: p
      ? {
          model: p.model,
          avgInputTokens: p.avg_input_tokens,
          avgOutputTokens: p.avg_output_tokens,
          callsPerTrace: p.calls_per_trace,
          retryRate: p.retry_rate,
          cachedShare: p.cached_share,
          monthlyTraces: p.monthly_traces,
        }
      : undefined,
    imageTokens: raw.image_tokens ?? d.imageTokens,
    ragChunkTokens: raw.rag_chunk_tokens ?? d.ragChunkTokens,
    loopIterations: raw.loop_iterations ?? d.loopIterations,
    cacheableShare: raw.cacheable_share ?? d.cacheableShare,
    usdKrw: raw.usd_krw ?? d.usdKrw,
    overrideLabel: raw.override_label ?? d.overrideLabel,
  };
}

/** 설정의 수동 프로파일을 완성(없는 값은 보수적 기본값) */
export function profileFromConfig(cfg: BotConfig): Profile | null {
  const p = cfg.profile;
  if (!p?.model) return null;
  return {
    service: cfg.service,
    model: p.model,
    avgInputTokens: p.avgInputTokens ?? 2_000,
    avgOutputTokens: p.avgOutputTokens ?? 500,
    callsPerTrace: p.callsPerTrace ?? 1,
    retryRate: p.retryRate ?? 0,
    cachedShare: p.cachedShare ?? 0,
    monthlyTraces: p.monthlyTraces ?? 0,
    source: 'config',
  };
}

export const CONFIG_TEMPLATE = `# Marginproof PR 원가 감시 설정
service: chatbot                 # Marginproof 서비스 슬러그(실측 프로파일 조회 키)
api: http://localhost:3000       # 실측 프로파일을 가져올 Marginproof 주소(없으면 아래 profile 사용)
paths: []                        # 비우면 전체. 예: ["src/ai/**", "prompts/**"]
exclude: []                      # 기본 제외(테스트·문서·lock)에 더할 경로
prompt_paths: []                 # 기본(**/prompts/**, *.prompt)에 더할 프롬프트 경로
gate: warn                       # warn | block — 첫 4주는 warn 권장
thresholds: { pct: 20, block_pct: 50, abs_krw: 100, monthly_krw: 100000, calls: 3 }
override_label: cost-override    # 이 라벨이나 커밋 메시지 [cost-ok]로 통과
profile:                         # 실측 프로파일이 없을 때만 쓰는 수동 값
  model: gpt-4o
  avg_input_tokens: 5000
  avg_output_tokens: 1500
  calls_per_trace: 1
  retry_rate: 0.04
  monthly_traces: 196000
`;
