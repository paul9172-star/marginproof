/**
 * 정적 토큰 추정. 외부 API 호출 없음.
 *  - OpenAI 계열(gpt-4o·4.1·o-series): o200k_base
 *  - Anthropic: 공개 토크나이저가 없어 cl100k_base × 1.10(보수 계수) — 코멘트에 이 사실을 적는다
 *  - 그 외: cl100k_base
 */
import { Tiktoken } from 'js-tiktoken/lite';
import cl100k from 'js-tiktoken/ranks/cl100k_base';
import o200k from 'js-tiktoken/ranks/o200k_base';

let enc200: Tiktoken | null = null;
let enc100: Tiktoken | null = null;

export type TokenizerKind = 'o200k' | 'cl100k' | 'cl100k+10%';

export function tokenizerFor(model: string): TokenizerKind {
  const m = model.toLowerCase();
  if (m.startsWith('claude')) return 'cl100k+10%';
  if (/^(gpt-4o|gpt-4\.1|gpt-5|o\d)/.test(m)) return 'o200k';
  return 'cl100k';
}

export function countTokens(text: string, model = 'gpt-4o'): number {
  if (!text) return 0;
  const kind = tokenizerFor(model);
  if (kind === 'o200k') {
    enc200 ??= new Tiktoken(o200k);
    return enc200.encode(text).length;
  }
  enc100 ??= new Tiktoken(cl100k);
  const n = enc100.encode(text).length;
  return kind === 'cl100k+10%' ? Math.ceil(n * 1.1) : n;
}
