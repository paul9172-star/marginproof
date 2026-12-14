import { getTraceProfile, savePrCheck } from '@marginproof/db';
import {
  GitHubClient,
  handlePullRequest,
  type PullRequestEvent,
  verifyWebhookSignature,
} from '@marginproof/pr-bot';
import { NextResponse } from 'next/server';
import { machineWorkspaceDb } from '@/lib/data';
import { clientIp, LIMITS, rateLimit, readText } from '@/lib/http';

export const runtime = 'nodejs';

/**
 * POST /v1/github/webhook — GitHub App pull_request 이벤트.
 * 필요 환경 변수: GITHUB_APP_ID, GITHUB_PRIVATE_KEY(PEM), GITHUB_WEBHOOK_SECRET  (docs/PR-BOT.md)
 * 설정 전에는 501을 돌려준다(계정 작업 대기).
 */
export async function POST(req: Request) {
  const appId = process.env.GITHUB_APP_ID;
  const key = process.env.GITHUB_PRIVATE_KEY?.replace(/\\n/g, '\n');
  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  if (!appId || !key || !secret) {
    return NextResponse.json(
      {
        error:
          'GitHub App이 아직 설정되지 않았습니다(GITHUB_APP_ID / GITHUB_PRIVATE_KEY / GITHUB_WEBHOOK_SECRET)',
      },
      { status: 501 },
    );
  }
  const limited = await rateLimit('webhook', clientIp(req), LIMITS.webhook.perMinute);
  if (limited) return limited.res;
  const read = await readText(req, LIMITS.webhook.maxBytes);
  if (!read.ok) return read.res;
  const raw = read.text;
  if (!verifyWebhookSignature(secret, raw, req.headers.get('x-hub-signature-256'))) {
    return NextResponse.json({ error: 'invalid signature' }, { status: 401 });
  }
  const event = req.headers.get('x-github-event');
  if (event === 'ping') return NextResponse.json({ ok: true });
  if (event !== 'pull_request') return NextResponse.json({ skipped: event });
  let ev: PullRequestEvent;
  try {
    ev = JSON.parse(raw) as PullRequestEvent;
  } catch {
    return NextResponse.json({ error: 'JSON 형식 오류' }, { status: 400 });
  }
  if (!ev.installation?.id) return NextResponse.json({ error: 'installation id 없음' }, { status: 400 });
  // 쿠키 없는 웹훅은 db()를 쓰면 데모 DB로 떨어진다 — 워크스페이스로 고정하고,
  // 워크스페이스가 없으면 코멘트를 달기 전에 실패한다(데모 오염·기록 없는 코멘트 방지).
  const d = await machineWorkspaceDb();
  if (!d) {
    return NextResponse.json(
      { error: '워크스페이스가 없습니다. 먼저 「내 데이터로 시작」으로 워크스페이스를 만드세요.' },
      { status: 503 },
    );
  }
  const client = await GitHubClient.forInstallation(appId, key, ev.installation.id);
  const out = await handlePullRequest(ev, {
    client,
    loadProfile: async (service) => await getTraceProfile(d, service),
    dashboardUrl: process.env.MARGINPROOF_PUBLIC_URL ? `${process.env.MARGINPROOF_PUBLIC_URL}/pr` : undefined,
  });
  if (!out.skipped) {
    await savePrCheck(d, out.result, {
      repo: out.repo,
      prNumber: out.pr,
      headSha: out.headSha,
      baseSha: out.baseSha,
    });
  }
  return NextResponse.json(
    out.skipped ? out : { ok: true, gate: out.result.gate.result, commentId: out.commentId },
  );
}
