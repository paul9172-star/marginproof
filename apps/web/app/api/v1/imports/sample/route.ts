import { sampleAnthropicConsoleCsv, sampleOpenAiUsageCsv, sampleUsageCsv } from '@marginproof/demo-data';

export const runtime = 'nodejs';

const SAMPLES = {
  generic: { make: sampleUsageCsv, file: 'marginproof-sample-usage.csv' },
  openai: { make: sampleOpenAiUsageCsv, file: 'openai-usage-export-sample.csv' },
  anthropic: { make: sampleAnthropicConsoleCsv, file: 'anthropic-console-usage-sample.csv' },
} as const;

/** GET /v1/imports/sample?format=generic|openai|anthropic — 체험용 샘플 CSV */
export async function GET(req: Request) {
  const format = (new URL(req.url).searchParams.get('format') ?? 'generic') as keyof typeof SAMPLES;
  const s = SAMPLES[format] ?? SAMPLES.generic;
  return new Response(s.make(), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${s.file}"`,
    },
  });
}
