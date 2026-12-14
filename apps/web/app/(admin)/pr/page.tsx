import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot, getCtx, getPrChecks } from '@marginproof/db';
import {
  Badge,
  Card,
  cx,
  exactWon,
  Note,
  num,
  pct,
  Stat,
  Table,
  Td,
  Th,
  unitWon,
  wonSigned,
} from '@marginproof/ui';
import { PrPlayground } from '@/components/PrPlayground';
import { Toolbar } from '@/components/Toolbar';
import { db, serviceOptions } from '@/lib/data';

export const dynamic = 'force-dynamic';

const GATE = {
  pass: { label: '통과', tone: 'positive' },
  warn: { label: '경고', tone: 'warn' },
  block: { label: '차단', tone: 'loss' },
  override: { label: '수동 통과', tone: 'neutral' },
} as const;

const SAMPLE_META: Record<string, { name: string; service: string }> = {
  'prompt-growth': { name: '프롬프트 +표·모델 교체', service: 'chatbot' },
  'loop-call': { name: '반복문 안 호출', service: 'resume' },
  'model-downgrade': { name: '1단계만 Haiku', service: 'resume' },
  'rag-topk': { name: 'RAG top_k 3→10', service: 'chatbot' },
  'cache-removed': { name: '캐시 제거', service: 'resume' },
  'no-ai': { name: 'AI 무관 변경', service: 'chatbot' },
};

function loadSamples() {
  try {
    const dir = join(findRepoRoot(), 'packages/pr-bot/fixtures');
    return readdirSync(/*turbopackIgnore: true*/ dir)
      .filter((f) => f.endsWith('.diff'))
      .map((f) => f.replace(/\.diff$/, ''))
      .filter((k) => SAMPLE_META[k])
      .sort((a, b) => Object.keys(SAMPLE_META).indexOf(a) - Object.keys(SAMPLE_META).indexOf(b))
      .map((k) => ({
        ...SAMPLE_META[k]!,
        diff: readFileSync(/*turbopackIgnore: true*/ join(dir, `${k}.diff`), 'utf8'),
      }));
  } catch {
    return [];
  }
}

export default async function PrPage() {
  const d = await db();
  const ctx = await getCtx(d);
  const { rows, calibration } = await getPrChecks(d, ctx);
  const warned = rows.filter((r) => r.gate === 'warn' || r.gate === 'block').length;
  const monthly = rows.reduce((a, r) => a + r.monthlyDeltaKrw, 0);
  const options = await serviceOptions(d);
  // 예시 diff는 데모 서비스 기준 — 내 워크스페이스면 업무가 가장 많은 서비스로 돌린다
  const fallback = [...options].sort((a, b) => b.traces - a.traces)[0]?.slug;
  const samples = loadSamples().map((x) =>
    options.some((o) => o.slug === x.service) || !fallback ? x : { ...x, service: fallback },
  );
  return (
    <>
      <Toolbar section="PR 원가 감시" page="예측·보정" from={ctx.from} to={ctx.to} />
      <div className="space-y-6 px-4 py-5 sm:px-8 sm:py-6">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="rounded-lg border border-line bg-white px-5 py-4">
            <Stat label="분석한 PR" value={`${num(rows.length)}건`} sub="최근 30일" />
          </div>
          <div className="rounded-lg border border-line bg-white px-5 py-4">
            <Stat
              label="경고·차단"
              value={`${num(warned)}건`}
              sub={`차단 조건 충족 ${num(rows.filter((r) => r.wouldBlock).length)}건(warn 모드)`}
            />
          </div>
          <div className="rounded-lg border border-line bg-white px-5 py-4">
            <Stat
              label="예측 월 영향 합"
              value={
                <span className={monthly > 0 ? 'text-loss' : 'text-positive'}>{wonSigned(monthly)}</span>
              }
              sub="열린 PR 포함"
            />
          </div>
          <div className="rounded-lg border border-line bg-white px-5 py-4">
            <Stat
              label="건당 원가 예측 오차(중앙값)"
              value={pct(calibration.medianAbsErrorPct)}
              sub={`배포 후 실측 ${num(calibration.n)}건 · p90 ${pct(calibration.p90AbsErrorPct)} · 목표 ≤15%`}
            />
          </div>
        </div>

        <Card
          title="PR별 예측 이력"
          padded={false}
          action={<Badge tone="muted">데모: 머지 후 실측 값은 시연용 가상값</Badge>}
        >
          <Table>
            <thead>
              <tr>
                <Th>PR</Th>
                <Th>서비스</Th>
                <Th align="right">건당 base → 이 PR</Th>
                <Th align="right">Δ</Th>
                <Th align="right">월 영향</Th>
                <Th align="right">신뢰도</Th>
                <Th>게이트</Th>
                <Th align="right">배포 후 실측 · 오차</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="align-top">
                  <Td className="whitespace-normal">
                    <details>
                      <summary className="cursor-pointer list-none">
                        <span className="font-medium">#{r.prNumber}</span>{' '}
                        <span className="text-slate-700">{r.title ?? r.repo}</span>
                        <div className="text-[11px] text-muted">
                          {r.repo} · {r.author ?? '—'} · {r.createdAt.slice(5, 10).replace('-', '.')} · 감지{' '}
                          {r.detections.length}건 ▸ 코멘트 보기
                        </div>
                      </summary>
                      <pre className="mt-2 max-w-[640px] overflow-auto rounded-md bg-canvas p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
                        {r.comment}
                      </pre>
                    </details>
                  </Td>
                  <Td className="text-slate-600">
                    {options.find((s) => s.slug === r.service)?.name ?? r.service}
                  </Td>
                  <Td align="right">
                    {unitWon(r.baseUnitKrw)} → {unitWon(r.headUnitKrw)}
                  </Td>
                  <Td
                    align="right"
                    className={cx(
                      (r.deltaPct ?? 0) > 0
                        ? 'text-loss'
                        : (r.deltaPct ?? 0) < 0
                          ? 'text-positive'
                          : 'text-muted',
                    )}
                  >
                    {r.deltaPct === null
                      ? '—'
                      : `${r.deltaPct > 0 ? '▲ +' : r.deltaPct < 0 ? '▼ ' : ''}${r.deltaPct.toFixed(1)}%`}
                  </Td>
                  <Td align="right">{wonSigned(r.monthlyDeltaKrw)}</Td>
                  <Td align="right" className="text-muted">
                    {pct(r.confidence * 100, 0)}
                  </Td>
                  <Td>
                    <Badge tone={GATE[r.gate].tone}>{GATE[r.gate].label}</Badge>
                    {r.wouldBlock && r.gate === 'warn' && (
                      <div className="mt-1 text-[11px] text-muted">차단 조건 충족</div>
                    )}
                  </Td>
                  <Td align="right">
                    {r.actualUnitKrw === null ? (
                      <span className="text-muted">{r.mergedAt ? '측정 중' : '미머지'}</span>
                    ) : (
                      <>
                        {exactWon(r.actualUnitKrw)}
                        <div
                          className={cx(
                            'text-[11px]',
                            Math.abs(r.errorPct ?? 0) > 15 ? 'text-loss' : 'text-muted',
                          )}
                        >
                          오차 {r.errorPct! > 0 ? '+' : ''}
                          {r.errorPct!.toFixed(1)}%
                        </div>
                      </>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <p className="px-6 py-3 text-[12px] text-muted">
            예측은 대시보드와 같은 원가 함수(packages/core)와 이 서비스의 실측 trace 프로파일(평균 토큰·업무당
            호출 수·재시도율)로 계산합니다. 오차 = (예측 건당 원가 − 배포 후 7일 실측) ÷ 실측.
          </p>
        </Card>

        <Card
          title="diff로 바로 분석해 보기"
          action={
            <span className="text-[12px] text-muted">
              CLI: pnpm --filter @marginproof/pr-bot cli scan --base origin/main
            </span>
          }
        >
          {options.length > 0 ? (
            <PrPlayground services={options.map((o) => ({ slug: o.slug, name: o.name }))} samples={samples} />
          ) : (
            <p className="text-[13px] text-muted">
              서비스가 없습니다. 설정에서 서비스를 등록하거나 SDK·CSV로 사용량을 넣으면, 그 서비스의 실측
              프로파일로 PR 원가를 예측합니다.
            </p>
          )}
        </Card>

        <Note>
          GitHub 연결(App 등록·Webhook URL·저장소 설치)은 계정 작업이라 아직 하지 않았습니다. 웹훅 엔드포인트{' '}
          <code>/api/v1/github/webhook</code>과 sticky 코멘트·check run 로직은 구현·테스트돼 있고,{' '}
          <code>docs/PR-BOT.md</code> 순서대로 환경 변수 3개만 넣으면 동작합니다.
        </Note>
      </div>
    </>
  );
}
