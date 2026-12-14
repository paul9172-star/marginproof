import { getBudgets, getCtx, getGuardrailEvents, getGuardrailRules, loadPriceBook } from '@marginproof/db';
import { Badge, Card, Note, ProgressBar, pct, Table, Td, Th, won } from '@marginproof/ui';
import { GuardrailEditor } from '@/components/GuardrailEditor';
import { Toolbar } from '@/components/Toolbar';
import { db } from '@/lib/data';

export const dynamic = 'force-dynamic';

const KIND_LABEL: Record<string, string> = {
  alert: '경보',
  downgrade: '자동 강등',
  hardcap: '하드캡',
  recover: '정상 복귀',
  manual_release: '수동 해제',
};

const LEVEL = {
  normal: { label: '정상', tone: 'positive' },
  alert: { label: '경보(≥80%)', tone: 'warn' },
  downgrade: { label: '강등 구간(≥100%)', tone: 'loss' },
  hardcap: { label: '하드캡(≥120%)', tone: 'loss' },
} as const;

export default async function BudgetPage() {
  const d = await db();
  const ctx = await getCtx(d);
  const rows = await getBudgets(d, ctx);
  const rules = await getGuardrailRules(d, ctx);
  const events = await getGuardrailEvents(d, ctx);
  const models = (await loadPriceBook(d))
    .all()
    .filter((p) => p.outputMicro > 0)
    .map((p) => ({ model: p.model, label: p.label }));
  return (
    <>
      <Toolbar section="예산·가드레일" page="예산 소진과 규칙" from={ctx.from} to={ctx.to} />
      <div className="space-y-6 px-4 py-5 sm:px-8 sm:py-6">
        <Note>
          Marginproof는 게이트웨이가 아닙니다. 규칙이 발동하면 라우팅 변경안과 설정 파일(LiteLLM·웹훅)을
          만들고, 집행은 고객 시스템이 합니다. 자동 강등은 기본 OFF(관찰 모드)입니다.
        </Note>
        <Card title="예산 표 — 예상 소진율 기준" padded={false}>
          <Table>
            <thead>
              <tr>
                <Th>스코프</Th>
                <Th align="right">월 예산</Th>
                <Th align="right">현재 지출</Th>
                <Th align="right">월말 예상</Th>
                <Th className="w-[240px]">예상 소진율</Th>
                <Th align="right">남은 일수</Th>
                <Th>상태</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name} className={r.scope === 'tenant' ? 'bg-canvas/60 font-medium' : ''}>
                  <Td>{r.name}</Td>
                  <Td align="right">{won(r.budgetKrw)}</Td>
                  <Td align="right">{won(r.spentKrw)}</Td>
                  <Td align="right">{won(r.forecastKrw)}</Td>
                  <Td>
                    <div className="flex items-center gap-3">
                      <span
                        className={`w-14 text-right tabular-nums ${(r.burnPct ?? 0) >= 100 ? 'text-loss' : ''}`}
                      >
                        {pct(r.burnPct)}
                      </span>
                      <ProgressBar value={r.burnPct} label={`${r.name} 예상 소진율`} />
                    </div>
                  </Td>
                  <Td align="right">{r.remainingDays}일</Td>
                  <Td>
                    <Badge tone={LEVEL[r.level].tone}>{LEVEL[r.level].label}</Badge>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <p className="px-6 py-3 text-[12px] text-muted">
            서비스 예산 합 = 전사 예산. 예상 소진율 = 월말 예상 ÷ 월 예산(10일째 실제 소진율이 아님).
          </p>
        </Card>
        <Card
          title="가드레일 규칙 편집기"
          action={
            <a
              href="/api/v1/guardrails/export?format=litellm&service=resume"
              className="rounded-md border border-line px-2.5 py-1 text-[12px] hover:bg-slate-50"
            >
              litellm-config.yaml 내보내기
            </a>
          }
        >
          <GuardrailEditor rules={rules} models={models} />
        </Card>
        <Card
          title="발동 이력"
          padded={false}
          action={
            <span className="text-[12px] text-muted">규칙 엔진이 이번 달 일별 예상 소진율에 적용한 결과</span>
          }
        >
          <Table>
            <thead>
              <tr>
                <Th>날짜</Th>
                <Th>스코프</Th>
                <Th>종류</Th>
                <Th align="right">예상 소진율</Th>
                <Th>조치</Th>
                <Th>집행</Th>
              </tr>
            </thead>
            <tbody>
              {events.length === 0 && (
                <tr>
                  <Td className="text-muted">발동 이력이 없습니다.</Td>
                </tr>
              )}
              {events.map((e) => (
                <tr key={e.id}>
                  <Td className="tabular-nums text-muted">{e.day}</Td>
                  <Td>{e.scopeName}</Td>
                  <Td>
                    <Badge tone={e.kind === 'recover' ? 'positive' : e.kind === 'alert' ? 'warn' : 'loss'}>
                      {KIND_LABEL[e.kind] ?? e.kind}
                    </Badge>
                  </Td>
                  <Td align="right">{pct(e.burnPct)}</Td>
                  <Td className="text-slate-600">{String(e.detail.action ?? '')}</Td>
                  <Td>
                    <Badge tone="muted">{e.observeOnly ? '관찰 모드 — 제안만' : '집행됨'}</Badge>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      </div>
    </>
  );
}
