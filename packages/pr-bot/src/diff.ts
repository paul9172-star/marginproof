/**
 * unified diff 파서(순수 함수). `git diff` · GitHub `.diff` 형식을 받는다.
 */
export interface DiffLine {
  type: '+' | '-' | ' ';
  text: string;
  /** 새 파일 기준 줄 번호('-' 줄은 null) */
  newLine: number | null;
  oldLine: number | null;
}

export interface DiffHunk {
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
}

export interface DiffFile {
  path: string;
  oldPath: string | null;
  status: 'added' | 'deleted' | 'modified' | 'renamed';
  binary: boolean;
  hunks: DiffHunk[];
}

export function parseUnifiedDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let cur: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  const lines = text.replace(/\r\n/g, '\n').split('\n');

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      cur = { path: m?.[2] ?? '', oldPath: m?.[1] ?? null, status: 'modified', binary: false, hunks: [] };
      files.push(cur);
      hunk = null;
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('new file mode')) cur.status = 'added';
    else if (line.startsWith('deleted file mode')) cur.status = 'deleted';
    else if (line.startsWith('rename from ')) cur.status = 'renamed';
    else if (line.startsWith('Binary files')) cur.binary = true;
    else if (line.startsWith('--- ')) {
      const p = line.slice(4).replace(/^a\//, '');
      cur.oldPath = p === '/dev/null' ? null : p;
    } else if (line.startsWith('+++ ')) {
      const p = line.slice(4).replace(/^b\//, '');
      if (p !== '/dev/null') cur.path = p;
    } else if (line.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      oldNo = Number(m?.[1] ?? 1);
      newNo = Number(m?.[2] ?? 1);
      hunk = { oldStart: oldNo, newStart: newNo, lines: [] };
      cur.hunks.push(hunk);
    } else if (hunk) {
      if (line.startsWith('+'))
        hunk.lines.push({ type: '+', text: line.slice(1), newLine: newNo++, oldLine: null });
      else if (line.startsWith('-'))
        hunk.lines.push({ type: '-', text: line.slice(1), newLine: null, oldLine: oldNo++ });
      else if (line.startsWith(' ') || line === '') {
        if (line === '' && hunk.lines.length === 0) continue;
        hunk.lines.push({ type: ' ', text: line.slice(1), newLine: newNo++, oldLine: oldNo++ });
      } else if (line.startsWith('\\')) {
        // "\ No newline at end of file"
      }
    }
  }
  return files;
}

/** 파일의 추가/삭제 텍스트만 모은다 */
export function changedText(f: DiffFile): { added: string; removed: string } {
  const added: string[] = [];
  const removed: string[] = [];
  for (const h of f.hunks)
    for (const l of h.lines) {
      if (l.type === '+') added.push(l.text);
      else if (l.type === '-') removed.push(l.text);
    }
  return { added: added.join('\n'), removed: removed.join('\n') };
}

const REGEX_SPECIAL = new Set(['.', '+', '^', '$', '{', '}', '(', ')', '|', '[', ']', '\\']);

/** 간단한 glob(**, *) → 정규식 */
export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] as string;
    if (c === '*') {
      if (glob[i + 1] === '*') {
        re += '.*';
        i++;
        if (glob[i + 1] === '/') i++;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (REGEX_SPECIAL.has(c)) re += `\\${c}`;
    else re += c;
  }
  return new RegExp(`^${re}$`);
}

export function matchAny(path: string, globs: readonly string[]): boolean {
  return globs.some((g) => globToRegExp(g).test(path));
}
