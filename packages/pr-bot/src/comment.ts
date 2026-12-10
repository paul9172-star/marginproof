/**
 * PR 코멘트(sticky) — 숨은 마커로 기존 코멘트를 찾아 갱신한다(커밋마다 새 코멘트 금지).
 */
import type { Detection } from './detect';
import type { GateDecision } from './gate';
import { modelLabel, type Prediction } from './predict';

export const COMMENT_MARKER = '<!-- marginproof:pr-cost -->';

const won = (n: number) => `₩${Math.round(n).toLocaleString('ko-KR')}`;
const unit = (n: number) => {
  const a = Math.abs(n);
  const step = a < 100 ? 1 : 10;
  return `₩${(Math.floor(a / step + 0.5) * step).toLocaleString('ko-KR')}`;
};
const signed = (n: number, f: (x: number) => string) => `${n > 0 ? '+' : n < 0 ? '-' : '±'}${f(Math.abs(n))}`;
const num = (n: number) => Math.round(n).toLocaleString('ko-KR');

const GATE_LABEL = { pass: '✅ 통과', warn: '⚠️ 경고', block: '⛔ 차단', override: '✅ 수동 통과' } as const;

export function renderComment(
  p: Prediction,
  detections: readonly Detection[],
  gate: GateDecision,
  meta: { service: string; profileSource: 'measured' | 'config'; dashboardUrl?: string } = {
    service: 'default',
    profileSource: 'config',
  },
): string {
  const pct = p.deltaPct;
  const headline =
    detections.length === 0
      ? '### 💸 AI 원가 영향 — 감지된 변화 없음'
      : `### 💸 AI 원가 영향 — 이 PR로 건당 원가 **${pct === null ? '—' : `${pct > 0 ? '+' : ''}${pct.toFixed(0)}%`}**`;
  const rows = [
    `| 항목 | base | 이 PR | Δ |`,
    `|---|---:|---:|---:|`,
    `| 건당 원가 | ${unit(p.base.unitKrw)} | ${unit(p.head.unitKrw)} | **${signed(p.deltaKrw, unit)}${pct === null ? '' : ` (${pct > 0 ? '+' : ''}${pct.toFixed(0)}%)`}** |`,
    `| 모델 | \`${modelLabel(p.base)}\` | \`${modelLabel(p.head)}\` | ${modelLabel(p.base) === modelLabel(p.head) ? '—' : '교체'} |`,
    `| trace당 호출 수 | ${p.base.callsPerTrace.toFixed(1)} | ${p.head.callsPerTrace.toFixed(1)} | ${signed(p.head.callsPerTrace - p.base.callsPerTrace, (x) => x.toFixed(1))} |`,
    `| 평균 입력 토큰 | ${num(p.base.inputTokens)} | ${num(p.head.inputTokens)} | ${signed(p.head.inputTokens - p.base.inputTokens, num)} |`,
    `| 평균 출력 토큰 | ${num(p.base.outputTokens)} | ${num(p.head.outputTokens)} | ${signed(p.head.outputTokens - p.base.outputTokens, num)} |`,
    `| 월 영향 (월 ${num(p.monthlyTraces)}건 기준) | ${won(p.monthlyBaseKrw)} | ${won(p.monthlyHeadKrw)} | **${signed(p.monthlyDeltaKrw, won)}** |`,
  ];
  const evidence = detections.map(
    (d) =>
      `- \`${d.file}${d.line ? `:${d.line}` : ''}\` — ${d.detail}${d.confidence < 0.6 ? ' _(휴리스틱)_' : ''}`,
  );
  const suggestions = suggest(p, detections);
  const lines = [
    COMMENT_MARKER,
    headline,
    '',
    `**게이트: ${GATE_LABEL[gate.result]}**${gate.wouldBlock && gate.result === 'warn' ? ' (차단 조건 충족 — warn 모드라 경고만)' : ''} · 서비스 \`${meta.service}\` · 신뢰도 ${Math.round(p.confidence * 100)}%`,
    gate.reasons.length ? `> ${gate.reasons.join(' · ')}` : '',
    '',
    ...rows,
    '',
  ];
  if (evidence.length) lines.push('**변경 근거**', ...evidence, '');
  if (suggestions.length) lines.push('**제안**', ...suggestions.map((s) => `- ${s}`), '');
  if (p.unpricedModels.length)
    lines.push(`> ⚠️ 단가표에 없는 모델: ${p.unpricedModels.join(', ')} — 금액 미포함`, '');
  lines.push(
    `<sub>정적 추정(±15~25%) · ${meta.profileSource === 'measured' ? '실측 보정: Marginproof 운영 trace 프로파일' : '수동 프로파일(.marginproof.yml) 기준 — 실측 연결 시 정확해집니다'} · ${p.assumptions.join(' · ')}. \`[cost-ok]\` 또는 \`cost-override\` 라벨로 통과할 수 있습니다.${meta.dashboardUrl ? ` · [대시보드](${meta.dashboardUrl})` : ''}</sub>`,
  );
  return lines.filter((l, i, arr) => !(l === '' && arr[i - 1] === '')).join('\n');
}

function suggest(p: Prediction, ds: readonly Detection[]): string[] {
  const out: string[] = [];
  const prompt = ds.find((d) => d.kind === 'prompt_size' && (d.effect.inputTokensDelta ?? 0) > 500);
  if (prompt)
    out.push(
      '늘어난 프롬프트(정책 표·예시)를 검색(RAG top_k=3)으로 옮기면 입력 증가를 크게 줄일 수 있습니다',
    );
  if (ds.some((d) => d.kind === 'loop_call'))
    out.push('반복 호출을 한 번의 배치 요청으로 묶거나, 반복 횟수 상한을 두세요');
  if (ds.some((d) => d.kind === 'cache_flag' && d.effect.cache === 'off'))
    out.push('프롬프트 캐시를 제거하면 고정 시스템 프롬프트가 매번 정가로 청구됩니다');
  if (
    p.deltaPct !== null &&
    p.deltaPct > 20 &&
    !p.head.model.includes('mini') &&
    !p.head.model.includes('haiku') &&
    !p.head.model.includes('flash')
  )
    out.push('이 기능만 경량 모델로 분리하는 안을 절감 시뮬레이터에서 품질과 함께 검증해 보세요');
  return out;
}
