/**
 * Pretendard 글꼴 CSS 생성 → app/fonts/pretendard.css
 *   node scripts/gen-font-css.mjs   (pretendard 패키지를 올릴 때만 다시 실행)
 * 패키지 CSS를 그대로 쓰되 font-display만 swap → optional로 바꾼다.
 * swap은 글꼴이 늦게 오면 화면을 다시 그려 레이아웃이 밀린다(Lighthouse CLS 0.176, PR 화면).
 * optional은 0.1초 안에 오면 바로 쓰고, 늦으면 그 화면은 시스템 글꼴로 유지 → 밀림 0, 다음 화면부터 캐시된 글꼴.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = createRequire(import.meta.url).resolve(
  'pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css',
);
const outDir = join(here, '..', 'app', 'fonts');
// app/fonts에서 패키지 폴더까지 상대 경로(번들러가 woff2를 정적 파일로 복사한다)
const rel = relative(outDir, join(here, '..', 'node_modules', 'pretendard', 'dist', 'web', 'variable'))
  .split('\\')
  .join('/');
const css = readFileSync(src, 'utf8')
  .replace(/font-display:\s*swap/g, 'font-display: optional')
  .replace(/url\(\.\/woff2-dynamic-subset\//g, `url(${rel}/woff2-dynamic-subset/`);
const n = (css.match(/font-display: optional/g) ?? []).length;
if (n < 50) throw new Error(`예상과 다른 CSS 형식(@font-face ${n}개)`);
writeFileSync(
  join(outDir, 'pretendard.css'),
  `/* 생성 파일 — scripts/gen-font-css.mjs. 손으로 고치지 마세요 */\n${css}`,
);
console.log(`✔ app/fonts/pretendard.css (@font-face ${n}개, font-display: optional)`);
