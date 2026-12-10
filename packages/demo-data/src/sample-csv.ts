/**
 * CSV 업로드 체험용 샘플 파일(범용 형식, OpenAI식 헤더 별칭 사용).
 * 11월 전체 + 12월 1~10일, 서비스 2개, 재시도·오류 행 포함. seed 고정.
 */
import { mulberry32 } from './prng';

export function sampleUsageCsv(seed = 7): string {
  const rng = mulberry32(seed);
  const rows: string[] = [
    'created_at,model_name,prompt_tokens,completion_tokens,service,trace_id,status,is_retry',
  ];
  const pad = (n: number) => String(n).padStart(2, '0');
  let t = 0;
  const days: string[] = [];
  for (let d = 1; d <= 30; d++) days.push(`2026-11-${pad(d)}`);
  for (let d = 1; d <= 10; d++) days.push(`2026-12-${pad(d)}`);
  for (const day of days) {
    const n = day.startsWith('2026-12') ? 60 : 48;
    for (let i = 0; i < n; i++) {
      const ts = `${day}T${pad(9 + Math.floor(rng() * 12))}:${pad(Math.floor(rng() * 60))}:00+09:00`;
      const isSupport = rng() < 0.7;
      const trace = `t${++t}`;
      if (isSupport) {
        const inp = 3000 + Math.floor(rng() * 4000);
        const out = 800 + Math.floor(rng() * 1200);
        if (rng() < 0.06) {
          rows.push(`${ts},gpt-4o,${inp},0,support-bot,${trace},error,false`);
          rows.push(`${ts},gpt-4o,${inp},${out},support-bot,${trace},ok,true`);
        } else {
          rows.push(`${ts},gpt-4o,${inp},${out},support-bot,${trace},ok,false`);
        }
      } else {
        // 다단계 업무: 같은 trace_id로 3콜
        for (const [i2, o2] of [
          [6000, 1200],
          [18000, 4000],
          [9000, 3500],
        ] as const) {
          rows.push(
            `${ts},claude-sonnet-4-5,${i2 + Math.floor(rng() * 1000)},${o2},report-writer,${trace},ok,false`,
          );
        }
      }
    }
  }
  return `${rows.join('\n')}\n`;
}

/** OpenAI 사용량 내보내기 형태(일 버킷 × 프로젝트 × 모델 집계) 샘플 */
export function sampleOpenAiUsageCsv(seed = 11): string {
  const rng = mulberry32(seed);
  const rows = [
    'start_time,end_time,start_time_iso,end_time_iso,project_id,project_name,num_model_requests,input_tokens,output_tokens,input_cached_tokens,model,batch',
  ];
  const day0 = Date.UTC(2026, 10, 1) / 1000;
  for (let d = 0; d < 40; d++) {
    const s = day0 + d * 86400;
    const iso = (t: number) => new Date(t * 1000).toISOString().replace('.000Z', '+00:00');
    for (const [pid, name, model, req, inPer, outPer, cacheShare] of [
      ['proj_cs', 'support-bot', 'gpt-4o-2024-08-06', 1800, 5000, 1500, 0.2],
      ['proj_cs', 'support-bot', 'gpt-4o-mini-2024-07-18', 600, 3000, 800, 0],
      ['proj_tr', 'translator', 'gpt-4o-mini-2024-07-18', 900, 40000, 8000, 0.1],
    ] as const) {
      const n = Math.round(req * (0.85 + rng() * 0.3));
      const input = n * inPer;
      rows.push(
        `${s},${s + 86400},${iso(s)},${iso(s + 86400)},${pid},${name},${n},${input},${n * outPer},${Math.round(input * cacheShare)},${model},false`,
      );
    }
  }
  return `${rows.join('\n')}\n`;
}

/** Anthropic Console 사용량 내보내기 형태(일 × 워크스페이스 × 모델) 샘플 */
export function sampleAnthropicConsoleCsv(seed = 13): string {
  const rng = mulberry32(seed);
  const rows = [
    'usage_date_utc,model_version,api_key,workspace,usage_type,input_tokens,input_cache_write_5m,input_cache_write_1h,input_cache_read,output_tokens',
  ];
  for (let d = 1; d <= 40; d++) {
    const date = new Date(Date.UTC(2026, 10, d)).toISOString().slice(0, 10);
    for (const [model, ws, traces] of [
      ['claude-sonnet-4-5-20250929', 'resume', 340],
      ['claude-haiku-4-5-20251001', 'resume-lite', 120],
    ] as const) {
      const n = Math.round(traces * (0.85 + rng() * 0.3));
      // 1건 = 50,000 입력 중 시스템 프롬프트 8,000을 캐시(첫 호출 쓰기, 이후 읽기)
      rows.push(
        `${date},${model},key_main,${ws},standard,${n * 42000},${8000 * 3},0,${n * 8000 - 24000},${n * 16000}`,
      );
    }
  }
  return `${rows.join('\n')}\n`;
}
