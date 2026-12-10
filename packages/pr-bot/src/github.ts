/**
 * GitHub App 연동 — 의존성 없이 fetch로 REST를 호출한다(토큰·fetch 주입 → 오프라인 테스트 가능).
 * 실제 App 등록·Webhook URL 연결은 계정 작업이라 나중에 한다(docs/PR-BOT.md).
 */
import { createHmac, createSign, timingSafeEqual } from 'node:crypto';
import { type AnalyzeResult, analyzeDiff } from './analyze';
import { COMMENT_MARKER } from './comment';
import { type BotConfig, type Profile, parseConfig, profileFromConfig } from './config';

/** X-Hub-Signature-256 검증 */
export function verifyWebhookSignature(
  secret: string,
  rawBody: string,
  signatureHeader: string | null | undefined,
): boolean {
  if (!signatureHeader?.startsWith('sha256=')) return false;
  const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`);
  const got = Buffer.from(signatureHeader);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

/** GitHub App JWT(RS256, 10분) */
export function createAppJwt(
  appId: string,
  privateKeyPem: string,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = b64({ alg: 'RS256', typ: 'JWT' });
  const payload = b64({ iat: nowSec - 60, exp: nowSec + 540, iss: appId });
  const sig = createSign('RSA-SHA256').update(`${head}.${payload}`).sign(privateKeyPem).toString('base64url');
  return `${head}.${payload}.${sig}`;
}

export interface GitHubClientOptions {
  token: string;
  fetch?: typeof fetch;
  baseUrl?: string;
}

export class GitHubClient {
  private readonly f: typeof fetch;
  private readonly base: string;
  constructor(private readonly o: GitHubClientOptions) {
    this.f = o.fetch ?? globalThis.fetch;
    this.base = o.baseUrl ?? 'https://api.github.com';
  }

  static async forInstallation(
    appId: string,
    privateKeyPem: string,
    installationId: number,
    opts: Omit<GitHubClientOptions, 'token'> = {},
  ): Promise<GitHubClient> {
    const jwt = createAppJwt(appId, privateKeyPem);
    const f = opts.fetch ?? globalThis.fetch;
    const res = await f(
      `${opts.baseUrl ?? 'https://api.github.com'}/app/installations/${installationId}/access_tokens`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${jwt}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
        },
      },
    );
    if (!res.ok) throw new Error(`installation token 발급 실패: ${res.status}`);
    const { token } = (await res.json()) as { token: string };
    return new GitHubClient({ ...opts, token });
  }

  private async req(
    method: string,
    path: string,
    body?: unknown,
    accept = 'application/vnd.github+json',
  ): Promise<Response> {
    const res = await this.f(`${this.base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.o.token}`,
        accept,
        'x-github-api-version': '2022-11-28',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok && res.status !== 404) throw new Error(`GitHub ${method} ${path} → ${res.status}`);
    return res;
  }

  async getPullDiff(owner: string, repo: string, pr: number): Promise<string> {
    return (
      await this.req('GET', `/repos/${owner}/${repo}/pulls/${pr}`, undefined, 'application/vnd.github.diff')
    ).text();
  }

  async getFileText(owner: string, repo: string, path: string, ref: string): Promise<string | null> {
    const res = await this.req(
      'GET',
      `/repos/${owner}/${repo}/contents/${encodeURIComponent(path)}?ref=${encodeURIComponent(ref)}`,
      undefined,
      'application/vnd.github.raw',
    );
    return res.status === 404 ? null : res.text();
  }

  async listPullCommitMessages(owner: string, repo: string, pr: number): Promise<string[]> {
    const res = await this.req('GET', `/repos/${owner}/${repo}/pulls/${pr}/commits?per_page=100`);
    const list = (await res.json()) as { commit: { message: string } }[];
    return Array.isArray(list) ? list.map((c) => c.commit.message) : [];
  }

  async findStickyComment(owner: string, repo: string, pr: number): Promise<number | null> {
    for (let page = 1; page <= 10; page++) {
      const res = await this.req(
        'GET',
        `/repos/${owner}/${repo}/issues/${pr}/comments?per_page=100&page=${page}`,
      );
      const list = (await res.json()) as { id: number; body?: string }[];
      const hit = list.find((c) => c.body?.includes(COMMENT_MARKER));
      if (hit) return hit.id;
      if (list.length < 100) break;
    }
    return null;
  }

  /** 있으면 갱신, 없으면 생성 — 코멘트는 PR당 1개 */
  async upsertStickyComment(
    owner: string,
    repo: string,
    pr: number,
    body: string,
  ): Promise<{ id: number; created: boolean }> {
    const existing = await this.findStickyComment(owner, repo, pr);
    if (existing) {
      await this.req('PATCH', `/repos/${owner}/${repo}/issues/comments/${existing}`, { body });
      return { id: existing, created: false };
    }
    const res = await this.req('POST', `/repos/${owner}/${repo}/issues/${pr}/comments`, { body });
    const c = (await res.json()) as { id: number };
    return { id: c.id, created: true };
  }

  async createCheckRun(
    owner: string,
    repo: string,
    headSha: string,
    conclusion: 'success' | 'neutral' | 'failure',
    title: string,
    summary: string,
  ): Promise<void> {
    await this.req('POST', `/repos/${owner}/${repo}/check-runs`, {
      name: 'Marginproof · AI 원가',
      head_sha: headSha,
      status: 'completed',
      conclusion,
      output: { title, summary: summary.slice(0, 65_000) },
    });
  }
}

export interface PullRequestEvent {
  action: string;
  number: number;
  pull_request: {
    head: { sha: string; ref: string };
    base: { sha: string; ref: string };
    labels?: { name: string }[];
  };
  repository: { name: string; owner: { login: string } };
  installation?: { id: number };
}

export interface HandleDeps {
  client: GitHubClient;
  /** 서비스 슬러그 → 실측 프로파일(Marginproof DB/API). 없으면 null */
  loadProfile: (service: string) => Promise<Profile | null>;
  dashboardUrl?: string;
}

export type HandleOutcome =
  | { skipped: true; reason: string }
  | {
      skipped: false;
      repo: string;
      pr: number;
      headSha: string;
      baseSha: string;
      commentId: number;
      result: AnalyzeResult;
    };

const HANDLED = new Set(['opened', 'synchronize', 'reopened', 'labeled', 'unlabeled', 'ready_for_review']);

/** pull_request 이벤트 처리: diff → 분석 → sticky 코멘트 → check run */
export async function handlePullRequest(ev: PullRequestEvent, deps: HandleDeps): Promise<HandleOutcome> {
  if (!HANDLED.has(ev.action)) return { skipped: true, reason: `action=${ev.action}` };
  const owner = ev.repository.owner.login;
  const repo = ev.repository.name;
  const pr = ev.number;
  const { client } = deps;

  const cfgText = await client.getFileText(owner, repo, '.marginproof.yml', ev.pull_request.head.sha);
  const config: BotConfig = parseConfig(cfgText);
  const profile = (await deps.loadProfile(config.service)) ?? profileFromConfig(config);
  if (!profile) {
    await client.createCheckRun(
      owner,
      repo,
      ev.pull_request.head.sha,
      'neutral',
      '프로파일 없음',
      '`.marginproof.yml`에 service와 profile(또는 api)을 설정하세요.',
    );
    return { skipped: true, reason: 'no profile' };
  }
  const [diff, commitMessages] = await Promise.all([
    client.getPullDiff(owner, repo, pr),
    client.listPullCommitMessages(owner, repo, pr),
  ]);
  const result = analyzeDiff({
    diff,
    profile,
    config,
    labels: (ev.pull_request.labels ?? []).map((l) => l.name),
    commitMessages,
    dashboardUrl: deps.dashboardUrl,
  });
  const { id } = await client.upsertStickyComment(owner, repo, pr, result.comment);
  const p = result.prediction;
  const title =
    result.detections.length === 0
      ? 'AI 원가 변화 없음'
      : `건당 원가 ${p.deltaPct === null ? '—' : `${p.deltaPct > 0 ? '+' : ''}${p.deltaPct.toFixed(0)}%`} · 월 ${p.monthlyDeltaKrw >= 0 ? '+' : ''}₩${p.monthlyDeltaKrw.toLocaleString('ko-KR')}`;
  await client.createCheckRun(
    owner,
    repo,
    ev.pull_request.head.sha,
    result.gate.conclusion,
    title,
    result.comment,
  );
  return {
    skipped: false,
    repo: `${owner}/${repo}`,
    pr,
    headSha: ev.pull_request.head.sha,
    baseSha: ev.pull_request.base.sha,
    commentId: id,
    result,
  };
}
