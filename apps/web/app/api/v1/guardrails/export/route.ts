import { getCtx, getServiceSummaries, getUserMargins } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { db } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/guardrails/export?format=litellm|webhook&service= — 설정 발급(우리는 게이트웨이가 아니다) */
export async function GET(req: Request) {
  const u = new URL(req.url);
  const format = u.searchParams.get('format') ?? 'litellm';
  const d = await db();
  const ctx = await getCtx(d);
  const all = await getServiceSummaries(d, ctx);
  const slug =
    u.searchParams.get('service') ??
    (all.some((x) => x.slug === 'resume') ? 'resume' : (all.find((x) => x.downgradeModel)?.slug ?? ''));
  // 기준 월 말일 24:00 KST
  const [yy, mm] = ctx.month.split('-').map(Number) as [number, number];
  const until = new Date(Date.UTC(yy, mm, 1) - 9 * 3600_000).toISOString().replace('.000Z', 'Z');
  const s = all.find((x) => x.slug === slug);
  if (!s?.downgradeModel) return NextResponse.json({ error: 'service not found' }, { status: 404 });
  const provider = s.model.startsWith('claude') ? 'anthropic' : 'openai';
  const env = provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY';
  if (format === 'webhook') {
    const users = (await getUserMargins(d, { service: slug, state: 'deficit' }, ctx)).rows;
    return NextResponse.json(
      users.map((x) => ({
        type: 'downgrade',
        scope: { service: slug, user_ref: x.userRef },
        from: s.model,
        to: s.downgradeModel,
        until,
        reason: 'margin<0 for 3d',
      })),
    );
  }
  const usd = Math.round(((s.budgetKrw ?? 0) / ctx.usdKrw) * 100) / 100;
  const yaml = `# Marginproof guardrail export — ${s.name} (${slug})
model_list:
  - model_name: ${slug}-primary
    litellm_params: { model: ${provider}/${s.model}, api_key: os.environ/${env} }
  - model_name: ${slug}-lite
    litellm_params: { model: ${provider}/${s.downgradeModel}, api_key: os.environ/${env} }
router_settings:
  fallbacks: [{ ${slug}-primary: [${slug}-lite] }]
litellm_settings:
  max_budget: ${usd}   # 월 예산 ₩${(s.budgetKrw ?? 0).toLocaleString('ko-KR')} ÷ ${ctx.usdKrw}
  budget_duration: 30d
`;
  return new Response(yaml, {
    headers: {
      'content-type': 'text/yaml; charset=utf-8',
      'content-disposition': `attachment; filename="litellm-config.${slug}.yaml"`,
    },
  });
}
