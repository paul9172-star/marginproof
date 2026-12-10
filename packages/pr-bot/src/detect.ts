/**
 * diff → 원가 영향 감지 규칙(§5.2). 프롬프트를 실행하지 않는 정적 추정이다.
 *
 * | 규칙 | 감지 | 원가 영향 |
 * |---|---|---|
 * | model_change   | 모델명 문자열 리터럴 교체 | 단가 비율 |
 * | prompt_size    | 프롬프트 파일·프롬프트성 문자열 diff 토큰화 | 입력 토큰 |
 * | max_tokens     | max_tokens / max_output_tokens 숫자 변경 | 출력 상한 |
 * | loop_call      | 반복문 안에 LLM 호출 추가 | trace당 호출 수 |
 * | call_site      | LLM 호출 지점 증감 | trace당 호출 수 |
 * | retry_config   | maxRetries/retries 변경 | 재시도 기대 호출 수 |
 * | n_choices      | n: N 파라미터 | 출력 토큰 배수 |
 * | image_input    | image_url/input_image/input_file/attachments 추가 | 입력 토큰 급증 |
 * | cache_flag     | cache_control / prompt_cache_key 추가·제거 | 입력 단가 |
 * | rag_top_k      | top_k / similarity_top_k 변경 | 입력 토큰 |
 * | resend_history | 대화 배열 전체 재전송 패턴(휴리스틱) | 정보 표시만 |
 */
import { PRICE_SEED } from '@marginproof/core';
import type { BotConfig } from './config';
import { changedText, type DiffFile, matchAny } from './diff';
import { countTokens } from './tokenize';

export type DetectionKind =
  | 'model_change'
  | 'prompt_size'
  | 'max_tokens'
  | 'loop_call'
  | 'call_site'
  | 'retry_config'
  | 'n_choices'
  | 'image_input'
  | 'cache_flag'
  | 'rag_top_k'
  | 'resend_history';

export interface Effect {
  inputTokensDelta?: number;
  callsDelta?: number;
  modelFrom?: string;
  modelTo?: string;
  /** 모델 교체가 일어난 호출 지점 수 */
  sites?: number;
  outputCap?: number;
  outputMultiplier?: number;
  maxRetriesFrom?: number;
  maxRetriesTo?: number;
  cache?: 'on' | 'off';
}

export interface Detection {
  kind: DetectionKind;
  file: string;
  line: number | null;
  detail: string;
  effect: Effect;
  /** 0~1 */
  confidence: number;
}

const MODEL_RE = /['"`]((?:gpt-[\w.-]+)|(?:o\d(?:-[\w.-]+)?)|(?:claude-[\w.-]+)|(?:gemini-[\w.-]+))['"`]/g;
const CALL_RE =
  /(chat\.completions\.create|responses\.create|messages\.create|\.generateContent\(|generateText\(|streamText\(|generateObject\(|\.invoke\(|completion\(|client\.chat\()/;
const LOOP_RE = /\b(for\s*\(|for\s+\w+\s+(of|in)\b|while\s*\(|\.map\(|\.forEach\(|Promise\.all\()/;
const KNOWN = new Set(PRICE_SEED.map((p) => p.model));

function isKnownModel(m: string): boolean {
  if (KNOWN.has(m)) return true;
  // 날짜 스냅샷 접미사 허용: gpt-4o-2024-08-06, claude-sonnet-4-5-20250929
  return [...KNOWN].some((k) => m.startsWith(`${k}-`));
}

function baseModel(m: string): string {
  const k = [...KNOWN].sort((a, b) => b.length - a.length).find((x) => m === x || m.startsWith(`${x}-`));
  return k ?? m;
}

function relevant(f: DiffFile, cfg: BotConfig): boolean {
  if (f.binary) return false;
  const p = f.status === 'deleted' ? (f.oldPath ?? f.path) : f.path;
  // 프롬프트 경로는 기본 제외(*.md 등)보다 우선한다
  if (matchAny(p, cfg.promptPaths)) return true;
  if (matchAny(p, cfg.exclude)) return false;
  if (cfg.paths.length > 0 && !matchAny(p, cfg.paths)) return false;
  return true;
}

/** 줄이 "산문(프롬프트 텍스트)"처럼 보이는가 — 코드 줄 오탐을 줄이기 위해 보수적으로 */
function isProse(line: string): boolean {
  const t = line.trim();
  if (t.length < 20) return false;
  const lit = /(['"`])([^'"`]{30,})\1?/.exec(t);
  const body = lit ? lit[2]! : t;
  if (!lit && /[(){};=]|=>/.test(t)) return false;
  const hasHangul = /[\uAC00-\uD7A3]{2,}/.test(body);
  const words = body.split(/\s+/).filter((w) => /[A-Za-z\uAC00-\uD7A3]{2,}/.test(w)).length;
  const letters = (body.match(/[A-Za-z\uAC00-\uD7A3\s.,:;!?'"|·-]/g) ?? []).length;
  return letters / body.length >= 0.8 && (hasHangul ? words >= 3 : words >= 6);
}

export function detect(files: readonly DiffFile[], cfg: BotConfig, model = 'gpt-4o'): Detection[] {
  const out: Detection[] = [];
  let callsAdded = 0;
  let callsRemoved = 0;
  let firstCallFile = '';
  let firstCallLine: number | null = null;

  for (const f of files) {
    if (!relevant(f, cfg)) continue;
    const isPromptFile = matchAny(f.status === 'deleted' ? (f.oldPath ?? f.path) : f.path, cfg.promptPaths);
    const { added, removed } = changedText(f);

    // ── 프롬프트 크기 ───────────────────────────────────────────
    if (isPromptFile) {
      const delta = countTokens(added, model) - countTokens(removed, model);
      if (Math.abs(delta) >= 10) {
        out.push({
          kind: 'prompt_size',
          file: f.path,
          line: firstAddedLine(f),
          detail: `프롬프트 파일 ${delta > 0 ? '+' : ''}${delta.toLocaleString('ko-KR')} 토큰`,
          effect: { inputTokensDelta: delta },
          confidence: 0.9,
        });
      }
    } else {
      const addProse = proseOf(f, '+');
      const remProse = proseOf(f, '-');
      const delta = countTokens(addProse.text, model) - countTokens(remProse.text, model);
      if (Math.abs(delta) >= 30) {
        out.push({
          kind: 'prompt_size',
          file: f.path,
          line: addProse.firstLine ?? remProse.firstLine,
          detail: `코드 안 프롬프트성 문자열 ${delta > 0 ? '+' : ''}${delta.toLocaleString('ko-KR')} 토큰(휴리스틱)`,
          effect: { inputTokensDelta: delta },
          confidence: 0.65,
        });
      }
    }

    if (isPromptFile) continue; // 아래 규칙은 코드 전용

    // ── 모델 교체 ───────────────────────────────────────────────
    const remModels = literals(removed).filter(isKnownModel);
    const addModels = literals(added).filter(isKnownModel);
    if (remModels.length && addModels.length) {
      const from = baseModel(remModels[0]!);
      const to = baseModel(addModels[0]!);
      if (from !== to) {
        out.push({
          kind: 'model_change',
          file: f.path,
          line: lineOf(f, '+', (t) => t.includes(addModels[0]!)),
          detail: `\`${from}\` → \`${to}\``,
          effect: { modelFrom: from, modelTo: to, sites: Math.min(remModels.length, addModels.length) },
          confidence: 0.9,
        });
      }
    }

    // ── max_tokens ──────────────────────────────────────────────
    const mtRe =
      /\b(max_tokens|maxTokens|max_output_tokens|maxOutputTokens|max_completion_tokens)\s*[:=]\s*(\d[\d_]*)/;
    const mtOld = firstNum(removed, mtRe) ?? firstNum(unchangedText(f), mtRe);
    const mtNew = firstNum(added, mtRe);
    if (mtNew !== null && mtOld !== null && mtNew !== mtOld) {
      out.push({
        kind: 'max_tokens',
        file: f.path,
        line: lineOf(f, '+', (t) => mtRe.test(t)),
        detail: `출력 상한 ${mtOld?.toLocaleString('ko-KR') ?? '없음'} → ${mtNew.toLocaleString('ko-KR')}`,
        effect: { outputCap: mtNew },
        confidence: 0.6,
      });
    }

    // ── 재시도 설정 ─────────────────────────────────────────────
    const rtRe = /\b(maxRetries|max_retries|retries|retryCount|max_attempts)\s*[:=]\s*(\d+)/;
    const rtOld = firstNum(removed, rtRe);
    const rtNew = firstNum(added, rtRe);
    if (rtNew !== null && rtNew !== rtOld) {
      out.push({
        kind: 'retry_config',
        file: f.path,
        line: lineOf(f, '+', (t) => rtRe.test(t)),
        detail: `최대 재시도 ${rtOld ?? '기본값'} → ${rtNew}`,
        effect: { maxRetriesFrom: rtOld ?? 2, maxRetriesTo: rtNew },
        confidence: 0.7,
      });
    }

    // ── n 파라미터 ──────────────────────────────────────────────
    const nRe = /(?:^|[\s,{(])n\s*[:=]\s*(\d+)\b/;
    const nOld = firstNum(removed, nRe, 1);
    const nNew = firstNum(added, nRe, 1);
    if (nNew !== null && nNew !== (nOld ?? 1) && CALL_RE.test(contextText(f))) {
      out.push({
        kind: 'n_choices',
        file: f.path,
        line: lineOf(f, '+', (t) => nRe.test(t)),
        detail: `응답 후보 수 n ${nOld ?? 1} → ${nNew}`,
        effect: { outputMultiplier: nNew / (nOld ?? 1) },
        confidence: 0.8,
      });
    }

    // ── 이미지·파일 입력 ────────────────────────────────────────
    const imgRe =
      /\b(image_url|input_image|input_file|attachments|type:\s*['"]image['"]|inlineData|file_data)\b/g;
    const imgDelta = (added.match(imgRe) ?? []).length - (removed.match(imgRe) ?? []).length;
    if (imgDelta !== 0) {
      out.push({
        kind: 'image_input',
        file: f.path,
        line: lineOf(f, imgDelta > 0 ? '+' : '-', (t) =>
          /image_url|input_image|input_file|attachments|inlineData|file_data|type:\s*['"]image/.test(t),
        ),
        detail: `이미지·파일 입력 ${imgDelta > 0 ? '+' : ''}${imgDelta}개(1개당 약 ${cfg.imageTokens.toLocaleString('ko-KR')} 토큰 가정)`,
        effect: { inputTokensDelta: imgDelta * cfg.imageTokens },
        confidence: 0.55,
      });
    }

    // ── 캐시 플래그 ─────────────────────────────────────────────
    const cacheRe = /\b(cache_control|prompt_cache_key|cachedContent)\b/;
    const cacheAdded = cacheRe.test(added) && !cacheRe.test(removed);
    const cacheRemoved = cacheRe.test(removed) && !cacheRe.test(added);
    if (cacheAdded || cacheRemoved) {
      out.push({
        kind: 'cache_flag',
        file: f.path,
        line: lineOf(f, cacheAdded ? '+' : '-', (t) => cacheRe.test(t)),
        detail: cacheAdded
          ? `프롬프트 캐시 활성화(입력의 ${Math.round(cfg.cacheableShare * 100)}%가 캐시 읽기 단가라고 가정)`
          : '프롬프트 캐시 제거',
        effect: { cache: cacheAdded ? 'on' : 'off' },
        confidence: 0.6,
      });
    }

    // ── RAG top_k ───────────────────────────────────────────────
    const kRe = /\b(top_k|topK|similarity_top_k|k)\s*[:=]\s*(\d+)/;
    const kOld = firstNum(removed, kRe);
    const kNew = firstNum(added, kRe);
    if (
      kOld !== null &&
      kNew !== null &&
      kOld !== kNew &&
      /retriev|search|vector|rag|similar|top_?k/i.test(contextText(f))
    ) {
      out.push({
        kind: 'rag_top_k',
        file: f.path,
        line: lineOf(f, '+', (t) => kRe.test(t)),
        detail: `검색 결과 ${kOld} → ${kNew}개(청크당 약 ${cfg.ragChunkTokens} 토큰 가정)`,
        effect: { inputTokensDelta: (kNew - kOld) * cfg.ragChunkTokens },
        confidence: 0.6,
      });
    }

    // ── 대화 전체 재전송 ────────────────────────────────────────
    if (
      /\.\.\.(messages|history|conversation)\b|messages\.concat\(|\[\s*system\w*\s*,\s*\.\.\./.test(added)
    ) {
      out.push({
        kind: 'resend_history',
        file: f.path,
        line: lineOf(f, '+', (t) => /\.\.\.(messages|history|conversation)|concat\(/.test(t)),
        detail:
          '대화 배열 전체를 매 턴 다시 보내는 패턴 — 턴이 길어질수록 입력 토큰이 누적됩니다(금액 미반영)',
        effect: {},
        confidence: 0.4,
      });
    }

    // ── LLM 호출 지점: 반복문 안 추가 / 단순 증감 ────────────────
    for (const h of f.hunks) {
      h.lines.forEach((l, i) => {
        if (l.type === ' ' || !CALL_RE.test(l.text)) return;
        if (l.type === '-') {
          callsRemoved++;
          return;
        }
        const window = h.lines.slice(Math.max(0, i - 8), i).filter((x) => x.type !== '-');
        const inLoop = window.some((x) => LOOP_RE.test(x.text));
        if (inLoop) {
          out.push({
            kind: 'loop_call',
            file: f.path,
            line: l.newLine,
            detail: `반복문 안에서 LLM 호출 — 반복 ${cfg.loopIterations}회로 가정`,
            effect: { callsDelta: cfg.loopIterations },
            confidence: 0.5,
          });
        } else {
          callsAdded++;
          if (!firstCallFile) {
            firstCallFile = f.path;
            firstCallLine = l.newLine;
          }
        }
      });
    }
  }

  const net = callsAdded - callsRemoved;
  if (net !== 0) {
    out.push({
      kind: 'call_site',
      file: firstCallFile || files[0]?.path || '',
      line: firstCallLine,
      detail: `LLM 호출 지점 ${net > 0 ? '+' : ''}${net}개(업무 1건당 호출 수 변화로 가정)`,
      effect: { callsDelta: net },
      confidence: 0.55,
    });
  }
  return out;
}

function literals(text: string): string[] {
  return [...text.matchAll(MODEL_RE)].map((m) => m[1]!.toLowerCase());
}

function firstNum(text: string, re: RegExp, group = 2): number | null {
  for (const line of text.split('\n')) {
    const m = re.exec(line);
    if (m) {
      const v = Number((m[group] ?? m[1] ?? '').replace(/_/g, ''));
      if (Number.isFinite(v)) return v;
    }
  }
  return null;
}

function firstAddedLine(f: DiffFile): number | null {
  for (const h of f.hunks) for (const l of h.lines) if (l.type === '+') return l.newLine;
  return null;
}

function lineOf(f: DiffFile, type: '+' | '-', pred: (t: string) => boolean): number | null {
  for (const h of f.hunks)
    for (const l of h.lines) if (l.type === type && pred(l.text)) return type === '+' ? l.newLine : l.oldLine;
  return null;
}

function unchangedText(f: DiffFile): string {
  return f.hunks.flatMap((h) => h.lines.filter((l) => l.type === ' ').map((l) => l.text)).join('\n');
}

function contextText(f: DiffFile): string {
  return f.hunks.flatMap((h) => h.lines.map((l) => l.text)).join('\n');
}

/** 코드 파일에서 프롬프트성 줄만 모은다(백틱 블록 안 + 산문 줄) */
function proseOf(f: DiffFile, type: '+' | '-'): { text: string; firstLine: number | null } {
  const out: string[] = [];
  let first: number | null = null;
  for (const h of f.hunks) {
    let inTemplate = false;
    for (const l of h.lines) {
      const ticks = (l.text.match(/`/g) ?? []).length;
      const counted = l.type === type && (inTemplate || isProse(l.text));
      if (counted) {
        out.push(l.text);
        first ??= type === '+' ? l.newLine : l.oldLine;
      }
      if (l.type !== (type === '+' ? '-' : '+') && ticks % 2 === 1) inTemplate = !inTemplate;
    }
  }
  return { text: out.join('\n'), firstLine: first };
}
