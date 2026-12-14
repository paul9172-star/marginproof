import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '@marginproof/db';
import { marked } from 'marked';
import Link from 'next/link';
import { Toolbar } from '@/components/Toolbar';

export const dynamic = 'force-dynamic';

/** 저장소의 문서를 그대로 보여 준다 — 문서를 고치면 화면도 바뀐다 */
const DOCS = {
  integration: { file: 'docs/INTEGRATION.md', title: '연동·사용 가이드' },
  'my-data': { file: 'docs/MY-DATA.md', title: '내 데이터로 쓰기' },
} as const;
type DocKey = keyof typeof DOCS;

/** 문서 안의 다른 .md 링크는 이 화면의 탭으로, 나머지 상대 링크는 GitHub로 */
function rewriteLinks(html: string): string {
  return html.replace(/href="([^"#:]+\.md)(#[^"]*)?"/g, (_m, path: string, hash = '') => {
    const name = path.split('/').pop()!;
    if (name === 'INTEGRATION.md') return `href="/guide${hash}"`;
    if (name === 'MY-DATA.md') return `href="/guide?doc=my-data${hash}"`;
    return `href="https://github.com/paul9172-star/marginproof/blob/main/docs/${name}${hash}" target="_blank" rel="noreferrer"`;
  });
}

/** 제목에 id를 붙여 목차·앵커로 이동할 수 있게 */
function slugOf(text: string) {
  return text
    .replace(/<[^>]+>/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');
}

export default async function GuidePage({ searchParams }: { searchParams: Promise<{ doc?: string }> }) {
  const sp = await searchParams;
  const key: DocKey = sp.doc === 'my-data' ? 'my-data' : 'integration';
  const doc = DOCS[key];
  let md = '';
  try {
    md = readFileSync(join(/* turbopackIgnore: true */ findRepoRoot(), doc.file), 'utf8');
  } catch {
    md = `# ${doc.title}\n\n문서 파일(${doc.file})을 찾을 수 없습니다.`;
  }
  const toc: { id: string; text: string }[] = [];
  const renderer = new marked.Renderer();
  renderer.heading = ({ tokens, depth }) => {
    const text = marked.Parser.parseInline(tokens);
    const id = slugOf(text);
    if (depth === 2) toc.push({ id, text: text.replace(/<[^>]+>/g, '') });
    return `<h${depth} id="${id}">${text}</h${depth}>`;
  };
  const html = rewriteLinks(await marked.parse(md, { renderer, gfm: true }));

  return (
    <>
      <Toolbar section="연동 가이드" page={doc.title} showGlobal={false} />
      <div className="flex gap-8 px-4 py-5 sm:px-8 sm:py-6">
        <nav
          aria-label="문서 목차"
          className="sticky top-24 hidden h-fit w-56 shrink-0 space-y-1 text-[13px] xl:block"
        >
          <div className="mb-2 flex gap-1">
            {(Object.keys(DOCS) as DocKey[]).map((k) => (
              <Link
                key={k}
                href={k === 'integration' ? '/guide' : `/guide?doc=${k}`}
                className={
                  k === key
                    ? 'rounded-md bg-ink px-2.5 py-1 text-[12px] font-semibold text-white'
                    : 'rounded-md border border-line px-2.5 py-1 text-[12px] text-slate-600 hover:bg-slate-50'
                }
              >
                {DOCS[k].title}
              </Link>
            ))}
          </div>
          {toc.map((t) => (
            <a
              key={t.id}
              href={`#${t.id}`}
              className="block truncate rounded px-2 py-1 text-slate-600 hover:bg-slate-50 hover:text-ink"
            >
              {t.text}
            </a>
          ))}
        </nav>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: 저장소에 포함된 자체 문서(사용자 입력 아님) */}
        <article className="mp-doc min-w-0 max-w-4xl flex-1" dangerouslySetInnerHTML={{ __html: html }} />
      </div>
    </>
  );
}
