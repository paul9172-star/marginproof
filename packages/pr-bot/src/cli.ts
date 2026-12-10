/**
 * marginproof-pr CLI
 *   marginproof-pr scan [--base origin/main] [--head HEAD] [--diff file|-] [--config .marginproof.yml]
 *                       [--api http://localhost:3000] [--labels a,b] [--json]
 *   marginproof-pr explain --file src/prompts/refund.ts [--base origin/main]
 *   marginproof-pr init
 * 종료 코드: 0 통과/경고, 1 차단, 2 사용법·설정 오류
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { analyzeDiff } from './analyze';
import { CONFIG_TEMPLATE, type Profile, parseConfig, profileFromConfig } from './config';
import { countTokens, tokenizerFor } from './tokenize';

export interface CliIO {
  argv: string[];
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  cwd: string;
  readStdin?: () => string;
  git?: (args: string[]) => string;
  fetch?: typeof fetch;
}

function args(argv: string[]): { cmd: string; flags: Record<string, string | true> } {
  const [cmd = 'help', ...rest] = argv;
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = rest[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i++;
    } else flags[key] = true;
  }
  return { cmd, flags };
}

/** 실측 프로파일: Marginproof API → 없으면 설정 수동값 */
export async function loadProfile(
  service: string,
  api: string | undefined,
  fallback: Profile | null,
  f: typeof fetch = fetch,
): Promise<Profile | null> {
  if (api) {
    try {
      const res = await f(`${api.replace(/\/$/, '')}/api/v1/profiles/${encodeURIComponent(service)}`);
      if (res.ok) return (await res.json()) as Profile;
    } catch {
      // 오프라인이면 수동 프로파일로 진행
    }
  }
  return fallback;
}

export async function runCli(io: CliIO): Promise<number> {
  const { cmd, flags } = args(io.argv);
  const git =
    io.git ??
    ((a: string[]) => execFileSync('git', a, { cwd: io.cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
  const cfgPath = typeof flags.config === 'string' ? flags.config : `${io.cwd}/.marginproof.yml`;

  if (cmd === 'init') {
    if (existsSync(cfgPath)) {
      io.stderr(`이미 있습니다: ${cfgPath}\n`);
      return 2;
    }
    writeFileSync(cfgPath, CONFIG_TEMPLATE);
    io.stdout(`✔ ${cfgPath} 생성\n`);
    return 0;
  }

  const config = parseConfig(existsSync(cfgPath) ? readFileSync(cfgPath, 'utf8') : null);

  if (cmd === 'explain') {
    const file = flags.file;
    if (typeof file !== 'string') {
      io.stderr('사용법: marginproof-pr explain --file <경로> [--base origin/main]\n');
      return 2;
    }
    const base = typeof flags.base === 'string' ? flags.base : 'origin/main';
    const model = config.profile?.model ?? 'gpt-4o';
    const now = existsSync(`${io.cwd}/${file}`) ? readFileSync(`${io.cwd}/${file}`, 'utf8') : '';
    let before = '';
    try {
      before = git(['show', `${base}:${file}`]);
    } catch {
      before = '';
    }
    const a = countTokens(before, model);
    const b = countTokens(now, model);
    io.stdout(
      `${file}\n  토크나이저: ${tokenizerFor(model)} (${model})\n  ${base}: ${a.toLocaleString('ko-KR')} 토큰\n  작업 트리: ${b.toLocaleString('ko-KR')} 토큰\n  Δ ${b - a >= 0 ? '+' : ''}${(b - a).toLocaleString('ko-KR')} 토큰\n`,
    );
    return 0;
  }

  if (cmd === 'scan') {
    let diff: string;
    if (flags.diff === '-' || flags.diff === true) diff = io.readStdin?.() ?? readFileSync(0, 'utf8');
    else if (typeof flags.diff === 'string') diff = readFileSync(flags.diff, 'utf8');
    else {
      const base = typeof flags.base === 'string' ? flags.base : 'origin/main';
      const head = typeof flags.head === 'string' ? flags.head : 'HEAD';
      diff = git(['diff', '--no-color', '--unified=8', `${base}...${head}`]);
    }
    const api = typeof flags.api === 'string' ? flags.api : config.api;
    const profile = await loadProfile(config.service, api, profileFromConfig(config), io.fetch);
    if (!profile) {
      io.stderr(
        '프로파일이 없습니다. .marginproof.yml에 profile(또는 api)을 설정하세요: marginproof-pr init\n',
      );
      return 2;
    }
    const labels = typeof flags.labels === 'string' ? flags.labels.split(',').map((s) => s.trim()) : [];
    const r = analyzeDiff({ diff, profile, config, labels });
    if (flags.json) {
      io.stdout(
        `${JSON.stringify(
          {
            service: profile.service,
            profile_source: profile.source,
            gate: r.gate,
            prediction: r.prediction,
            detections: r.detections,
            files: r.files.map((f) => f.path),
          },
          null,
          2,
        )}\n`,
      );
    } else io.stdout(`${r.comment}\n`);
    return r.gate.result === 'block' ? 1 : 0;
  }

  io.stdout(`marginproof-pr — PR의 AI 원가 변화를 정적으로 추정합니다

  scan     [--base origin/main] [--head HEAD] [--diff file|-] [--api URL] [--labels a,b] [--json]
  explain  --file <경로> [--base origin/main]
  init     .marginproof.yml 템플릿 생성
`);
  return cmd === 'help' || cmd === '--help' ? 0 : 2;
}

// 직접 실행
const isMain = process.argv[1] && /cli\.(ts|js|mjs)$/.test(process.argv[1]);
if (isMain) {
  runCli({
    argv: process.argv.slice(2),
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
    cwd: process.cwd(),
  }).then((code) => process.exit(code));
}
