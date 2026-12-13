import 'server-only';
import type { ColumnMap, CsvAdapter } from '@marginproof/core';

/** 바이트 → 문자열. UTF-8로 읽다 실패하면 CP949(EUC-KR)로 다시 읽는다 */
export function decodeCsv(buf: ArrayBuffer): { text: string; encoding: 'utf-8' | 'cp949' } {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'utf-8' };
  } catch {
    return { text: new TextDecoder('euc-kr').decode(buf), encoding: 'cp949' };
  }
}

/** multipart의 mapping(JSON)·adapter 필드 */
export function csvOptions(
  form: FormData,
): { ok: true; mapping?: ColumnMap; adapter?: CsvAdapter } | { ok: false; error: string } {
  let mapping: ColumnMap | undefined;
  const m = form.get('mapping');
  if (typeof m === 'string' && m) {
    try {
      mapping = JSON.parse(m) as ColumnMap;
    } catch {
      return { ok: false, error: 'mapping JSON 형식 오류' };
    }
  }
  const a = form.get('adapter');
  const adapter =
    a === 'generic' || a === 'openai-usage' || a === 'anthropic-console' ? (a as CsvAdapter) : undefined;
  return { ok: true, mapping, adapter };
}
