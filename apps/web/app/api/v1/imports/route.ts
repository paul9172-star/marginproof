import { analyzeCsv, type ColumnMap, type CsvAdapter } from '@marginproof/core';
import { getCtx } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { db } from '@/lib/data';
import { clientIp, LIMITS, rateLimit } from '@/lib/http';

export const runtime = 'nodejs';
const MAX_BYTES = 20 * 1024 * 1024;

/** 바이트 → 문자열. UTF-8로 읽다 실패하면 CP949(EUC-KR)로 다시 읽는다 */
function decode(buf: ArrayBuffer): { text: string; encoding: 'utf-8' | 'cp949' } {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'utf-8' };
  } catch {
    return { text: new TextDecoder('euc-kr').decode(buf), encoding: 'cp949' };
  }
}

/** POST /v1/imports — CSV 업로드 즉시 분석(저장하지 않음, 1단계) */
export async function POST(req: Request) {
  const limited = rateLimit('imports', clientIp(req), LIMITS.imports.perMinute);
  if (limited) return limited.res;
  // formData()는 본문 전체를 메모리에 읽으므로 먼저 Content-Length로 거른다
  const declared = Number(req.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > LIMITS.imports.maxBytes)
    return NextResponse.json({ error: '파일은 20MB 이하만 받습니다' }, { status: 413 });
  const form = await req.formData().catch(() => null);
  const file = form?.get('file');
  if (!(file instanceof File))
    return NextResponse.json({ error: 'file 필드에 CSV를 올려 주세요' }, { status: 400 });
  if (file.size > MAX_BYTES)
    return NextResponse.json({ error: '파일은 20MB 이하만 받습니다' }, { status: 413 });
  let mapping: ColumnMap | undefined;
  const m = form?.get('mapping');
  if (typeof m === 'string' && m) {
    try {
      mapping = JSON.parse(m) as ColumnMap;
    } catch {
      return NextResponse.json({ error: 'mapping JSON 형식 오류' }, { status: 400 });
    }
  }
  const a = form?.get('adapter');
  const adapter =
    a === 'generic' || a === 'openai-usage' || a === 'anthropic-console' ? (a as CsvAdapter) : undefined;
  const { text, encoding } = decode(await file.arrayBuffer());
  const t0 = Date.now();
  const analysis = analyzeCsv(text, {
    usdKrw: (await getCtx(await db())).usdKrw,
    mapping,
    adapter,
    fileName: file.name,
  });
  return NextResponse.json({ ...analysis, encoding, fileName: file.name, ms: Date.now() - t0 });
}
