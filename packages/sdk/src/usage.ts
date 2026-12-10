/**
 * 제공자 응답의 usage를 Marginproof 표준 토큰으로 정규화한다.
 * 응답 객체에서 읽는 필드는 `model`과 `usage`뿐이다 — 메시지·본문은 건드리지 않는다(Zero-Payload).
 *
 * 표준: input_tokens = "비캐시 입력"(캐시 읽기·쓰기 토큰 제외). 이중 계산을 막는 핵심 규칙.
 *  - OpenAI Chat Completions: prompt_tokens(캐시 포함) − prompt_tokens_details.cached_tokens
 *  - OpenAI Responses API:    input_tokens(캐시 포함) − input_tokens_details.cached_tokens
 *  - Anthropic Messages:      input_tokens(이미 비캐시), cache_read_input_tokens, cache_creation_input_tokens
 */
export type Provider = 'openai' | 'anthropic' | 'google' | 'azure' | 'bedrock' | 'other';

export interface NormalizedUsage {
  provider: Provider;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
}

type Num = number | null | undefined;
interface AnyUsage {
  prompt_tokens?: Num;
  completion_tokens?: Num;
  prompt_tokens_details?: { cached_tokens?: Num } | null;
  completion_tokens_details?: { reasoning_tokens?: Num } | null;
  input_tokens?: Num;
  output_tokens?: Num;
  input_tokens_details?: { cached_tokens?: Num } | null;
  output_tokens_details?: { reasoning_tokens?: Num } | null;
  cache_read_input_tokens?: Num;
  cache_creation_input_tokens?: Num;
  // Google Gemini
  promptTokenCount?: Num;
  candidatesTokenCount?: Num;
  cachedContentTokenCount?: Num;
  thoughtsTokenCount?: Num;
}

const n = (v: Num): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

/** 응답(또는 usage 객체)에서 토큰을 뽑는다. 알 수 없는 형태면 null */
export function normalizeUsage(result: unknown, hint?: Provider): NormalizedUsage | null {
  if (!result || typeof result !== 'object') return null;
  const r = result as {
    model?: unknown;
    usage?: AnyUsage | null;
    usageMetadata?: AnyUsage | null;
    modelVersion?: unknown;
  };
  const u: AnyUsage | null | undefined =
    r.usage ?? r.usageMetadata ?? (looksLikeUsage(result) ? (result as AnyUsage) : null);
  if (!u) return null;
  const model =
    typeof r.model === 'string' ? r.model : typeof r.modelVersion === 'string' ? r.modelVersion : null;

  // Anthropic: cache_read/creation 필드가 있거나 힌트가 anthropic
  if (hint === 'anthropic' || 'cache_read_input_tokens' in u || 'cache_creation_input_tokens' in u) {
    return {
      provider: 'anthropic',
      model,
      inputTokens: n(u.input_tokens),
      outputTokens: n(u.output_tokens),
      cachedInputTokens: n(u.cache_read_input_tokens),
      cacheWriteTokens: n(u.cache_creation_input_tokens),
      reasoningTokens: 0,
    };
  }
  // OpenAI Chat Completions
  if ('prompt_tokens' in u || 'completion_tokens' in u) {
    const cached = n(u.prompt_tokens_details?.cached_tokens);
    return {
      provider: hint ?? 'openai',
      model,
      inputTokens: Math.max(0, n(u.prompt_tokens) - cached),
      outputTokens: n(u.completion_tokens),
      cachedInputTokens: cached,
      cacheWriteTokens: 0,
      reasoningTokens: n(u.completion_tokens_details?.reasoning_tokens),
    };
  }
  // OpenAI Responses API
  if ('input_tokens' in u || 'output_tokens' in u) {
    const cached = n(u.input_tokens_details?.cached_tokens);
    return {
      provider: hint ?? 'openai',
      model,
      inputTokens: Math.max(0, n(u.input_tokens) - cached),
      outputTokens: n(u.output_tokens),
      cachedInputTokens: cached,
      cacheWriteTokens: 0,
      reasoningTokens: n(u.output_tokens_details?.reasoning_tokens),
    };
  }
  // Google Gemini
  if ('promptTokenCount' in u || 'candidatesTokenCount' in u) {
    const cached = n(u.cachedContentTokenCount);
    return {
      provider: 'google',
      model,
      inputTokens: Math.max(0, n(u.promptTokenCount) - cached),
      outputTokens: n(u.candidatesTokenCount) + n(u.thoughtsTokenCount),
      cachedInputTokens: cached,
      cacheWriteTokens: 0,
      reasoningTokens: n(u.thoughtsTokenCount),
    };
  }
  return null;
}

function looksLikeUsage(x: object): boolean {
  return ['prompt_tokens', 'input_tokens', 'promptTokenCount'].some((k) => k in x);
}
