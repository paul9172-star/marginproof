import { getCtx, getFrontier, getSimulatorBase } from '@marginproof/db';
import { Card, EmptyState } from '@marginproof/ui';
import { FrontierChart } from '@/components/FrontierChart';
import { ServiceSelect } from '@/components/ServiceSelect';
import { ApplyRulesButton, SimulatorPanel } from '@/components/SimulatorPanel';
import { Toolbar } from '@/components/Toolbar';
import { db, pickService, serviceOptions } from '@/lib/data';

export const dynamic = 'force-dynamic';

/** 기준 월 말일 24:00 KST(= 다음 달 1일 00:00 KST)를 UTC ISO로 */
function monthEndIso(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 1) - 9 * 3600_000).toISOString().replace('.000Z', 'Z');
}

export default async function SimulatorPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const d = await db();
  const ctx = await getCtx(d);
  const options = await serviceOptions(d);
  // 기본: 데모는 자소서 첨삭 AI, 내 워크스페이스는 업무가 가장 많은 서비스
  const slug = pickService(options, sp.service ?? 'resume') ?? '';
  const base = slug ? await getSimulatorBase(d, slug, ctx) : null;
  const frontier = slug ? await getFrontier(d, slug, ctx) : null;
  return (
    <>
      <Toolbar
        section="절감 시뮬레이터"
        page="모델 교체 및 적자 방어"
        showGlobal={false}
        showActions={false}
        extra={
          <>
            {options.length > 0 && <ServiceSelect value={slug} options={options} basePath="/simulator" />}
            <span
              className="hidden h-9 items-center rounded-lg border border-line px-3 text-[13px] text-ink md:inline-flex"
              title={`이번 달 ${ctx.elapsedDays}일 실측 토큰 프로파일을 월(${ctx.monthDays}일)로 환산`}
            >
              <span className="text-slate-500">기준:&nbsp;</span>최근 {ctx.elapsedDays}일 실측 → 월 환산
            </span>
            {base && <ApplyRulesButton />}
          </>
        }
      />
      <div className="space-y-6 px-4 py-5 sm:px-8 sm:py-6">
        {base ? (
          <>
            {base.targetModel && base.targetPriceRatio === null && (
              <p className="rounded-md bg-amber-50 px-4 py-3 text-[13px] text-amber-900">
                경량 모델 {base.targetModel}의 단가가 단가표에 없어 절감액을 계산할 수 없습니다. 설정 →
                단가표에서 추가하거나, 아래에서 다른 후보 모델을 고르세요.
              </p>
            )}
            <SimulatorPanel key={slug} base={base} until={monthEndIso(ctx.month)} />
          </>
        ) : (
          <EmptyState
            title="시뮬레이션할 표본이 없습니다"
            body={
              options.length === 0
                ? '서비스가 없습니다. 설정에서 서비스를 등록하거나 SDK·CSV로 사용량을 넣으세요.'
                : '이번 기간 업무 1건 이상과, 강등 후보 모델(설정 → 서비스의 경량 모델)이 필요합니다.'
            }
          />
        )}
        {frontier && (
          <Card
            title="비용-품질 프론티어"
            action={
              <span className="text-[12px] text-muted">
                회의는 이 한 장으로 — 프론티어 위 모델은 교체 후보
              </span>
            }
          >
            <FrontierChart data={frontier} />
          </Card>
        )}
      </div>
    </>
  );
}
