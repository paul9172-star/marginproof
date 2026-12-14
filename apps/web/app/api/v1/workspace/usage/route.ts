import { createHash } from 'node:crypto';
import { analyzeCsv } from '@marginproof/core';
import { getCtx, loadPriceBook, saveUsageImport } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { requireAdminSameOrigin } from '@/lib/admin-auth';
import { requireMultipartContentType } from '@/lib/csrf';
import { csvOptions, decodeCsv } from '@/lib/csv';
import { clientIp, LIMITS, rateLimit } from '@/lib/http';
import { T, wsOrError } from '../_util';

export const runtime = 'nodejs';
const MAX_BYTES = 20 * 1024 * 1024;

/**
 * POST /v1/workspace/usage — CSV 사용량을 내 워크스페이스에 저장(multipart: file, mapping?, adapter?).
 * 화면에서 본 분석과 같은 매핑으로 다시 읽어 저장한다. 같은 파일(내용 해시)은 두 번 저장하지 않는다.
 */
export async function POST(req: Request): Promise<Response> {
  const denied = requireAdminSameOrigin(req) ?? requireMultipartContentType(req);
  if (denied) return denied;
  const limited = await rateLimit('imports', clientIp(req), LIMITS.imports.perMinute);
  if (limited) return limited.res;
  const declared = Number(req.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > LIMITS.imports.maxBytes)
    return NextResponse.json({ error: '파일은 20MB 이하만 받습니다' }, { status: 413 });
  const ws = await wsOrError();
  if (!ws.ok) return ws.error;
  const form = await req.formData().catch(() => null);
  const file = form?.get('file');
  if (!form || !(file instanceof File))
    return NextResponse.json({ error: 'file 필드에 CSV를 올려 주세요' }, { status: 400 });
  if (file.size > MAX_BYTES)
    return NextResponse.json({ error: '파일은 20MB 이하만 받습니다' }, { status: 413 });
  const opt = csvOptions(form);
  if (!opt.ok) return NextResponse.json({ error: opt.error }, { status: 400 });
  const buf = await file.arrayBuffer();
  const { text } = decodeCsv(buf);
  const a = analyzeCsv(text, {
    usdKrw: (await getCtx(ws.d)).usdKrw,
    priceBook: await loadPriceBook(ws.d, T),
    mapping: opt.mapping,
    adapter: opt.adapter,
    fileName: file.name,
    collect: true,
  });
  if (a.missingRequired.length)
    return NextResponse.json(
      { ok: false, error: `필수 컬럼 매핑이 필요합니다: ${a.missingRequired.join(', ')}` },
      { status: 400 },
    );
  const r = await saveUsageImport(ws.d, T, {
    fileName: file.name,
    sha256: createHash('sha256').update(Buffer.from(buf)).digest('hex'),
    records: a.records ?? [],
    requestCountKnown: a.requestCountKnown,
  });
  return NextResponse.json({ ...r, rejectedRows: a.rejected.length }, { status: r.ok ? 201 : 400 });
}
