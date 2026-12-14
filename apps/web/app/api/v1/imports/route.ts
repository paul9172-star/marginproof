import { analyzeCsv } from '@marginproof/core';
import { getCtx, loadPriceBook } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { requireMultipartContentType, requireSameOrigin } from '@/lib/csrf';
import { csvOptions, decodeCsv } from '@/lib/csv';
import { db } from '@/lib/data';
import { clientIp, LIMITS, rateLimit } from '@/lib/http';

export const runtime = 'nodejs';
const MAX_BYTES = 20 * 1024 * 1024;

/** POST /v1/imports — CSV 업로드 즉시 분석(저장하지 않음). 저장은 POST /v1/workspace/usage */
export async function POST(req: Request) {
  const denied = requireSameOrigin(req) ?? requireMultipartContentType(req);
  if (denied) return denied;
  const limited = await rateLimit('imports', clientIp(req), LIMITS.imports.perMinute);
  if (limited) return limited.res;
  // formData()는 본문 전체를 메모리에 읽으므로 먼저 Content-Length로 거른다
  const declared = Number(req.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > LIMITS.imports.maxBytes)
    return NextResponse.json({ error: '파일은 20MB 이하만 받습니다' }, { status: 413 });
  const form = await req.formData().catch(() => null);
  const file = form?.get('file');
  if (!form || !(file instanceof File))
    return NextResponse.json({ error: 'file 필드에 CSV를 올려 주세요' }, { status: 400 });
  if (file.size > MAX_BYTES)
    return NextResponse.json({ error: '파일은 20MB 이하만 받습니다' }, { status: 413 });
  const opt = csvOptions(form);
  if (!opt.ok) return NextResponse.json({ error: opt.error }, { status: 400 });
  const { text, encoding } = decodeCsv(await file.arrayBuffer());
  const d = await db();
  const t0 = Date.now();
  const analysis = analyzeCsv(text, {
    usdKrw: (await getCtx(d)).usdKrw,
    priceBook: await loadPriceBook(d),
    mapping: opt.mapping,
    adapter: opt.adapter,
    fileName: file.name,
  });
  return NextResponse.json({ ...analysis, encoding, fileName: file.name, ms: Date.now() - t0 });
}
