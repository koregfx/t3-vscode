import { execFile } from 'node:child_process';
import { lstat, open, readlink, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { escapeHtml } from './markdown';
import type { T3ChangedFile, T3ThreadItem } from './types';

const execFileAsync = promisify(execFile);
const gitOptions = { maxBuffer: 5 * 1024 * 1024 };
const maxNewFileBytes = 1024 * 1024;

export function parseCheckpointFiles(text: string | null | undefined): T3ChangedFile[] {
  if (!text) {
    return [];
  }

  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.filter((file): file is T3ChangedFile =>
      file !== null &&
      typeof file === 'object' &&
      typeof file.path === 'string' &&
      file.path.trim() !== '' &&
      typeof file.kind === 'string' &&
      (file.additions === undefined || Number.isFinite(file.additions)) &&
      (file.deletions === undefined || Number.isFinite(file.deletions)) &&
      (file.diff === undefined || typeof file.diff === 'string') &&
      (file.diffTruncated === undefined || typeof file.diffTruncated === 'boolean')
    );
  } catch {
    return [];
  }
}

function isWithinRoot(relative: string, paths = path): boolean {
  return relative !== '..' && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative);
}

function normalizeFilePath(filePath: string, repoRoot?: string | null): string {
  const paths = /^[A-Za-z]:[\\/]|^\\\\/.test(repoRoot ?? filePath) ? path.win32 : path;
  const normalized = paths.normalize(filePath);
  if (repoRoot && paths.isAbsolute(normalized)) {
    const relative = paths.relative(repoRoot, normalized);
    if (relative && isWithinRoot(relative, paths)) {
      return relative.split(paths.sep).join('/');
    }
  }
  return normalized.split(paths.sep).join('/');
}

export function parseFileChangeItemPaths(
  text: string | null | undefined,
  repoRoot?: string | null
): string[] {
  const paths = (text ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  return [...new Set(paths.map(filePath => normalizeFilePath(filePath, repoRoot)))];
}

export function mergeThreadItems(msgItems: T3ThreadItem[], actItems: T3ThreadItem[]): T3ThreadItem[] {
  const merged = new Map<string, T3ThreadItem>();
  for (const item of [...msgItems, ...actItems]) {
    const key = item.itemId || `${item.position}:${item.type}`;
    const previous = merged.get(key);
    const length = item.text?.length ?? 0;
    const previousLength = previous?.text?.length ?? 0;
    const complete = length > 0 && !item.textTruncated;
    const previousComplete = previousLength > 0 && !previous?.textTruncated;
    if (!previous || (complete === previousComplete ? length > previousLength : complete)) {
      merged.set(key, item);
    }
  }
  return [...merged.values()].sort((a, b) => a.position - b.position);
}

export function extractRunFileChanges(
  items: T3ThreadItem[],
  repoRoot?: string | null
): { byRun: Record<string, T3ChangedFile[]>; all: T3ChangedFile[] } {
  const runs = new Map<string, T3ThreadItem[]>();
  for (const item of [...items].sort((a, b) => a.position - b.position)) {
    const runId = item.runId ?? '__default__';
    const run = runs.get(runId);
    if (run) {
      run.push(item);
    } else {
      runs.set(runId, [item]);
    }
  }

  const byRun = new Map<string, T3ChangedFile[]>();
  const all = new Map<string, { file: T3ChangedFile; position: number }>();
  for (const [runId, run] of runs) {
    const files = new Map<string, { file: T3ChangedFile; position: number }>();
    const checkpoint = run.filter(item => item.type === 'checkpoint').at(-1);
    if (checkpoint) {
      for (const file of parseCheckpointFiles(checkpoint.text)) {
        const normalized = normalizeFilePath(file.path, repoRoot);
        files.set(normalized, { file: { ...file, path: normalized }, position: checkpoint.position });
      }
    }

    for (const item of run) {
      if (item.type !== 'file_change') {
        continue;
      }
      for (const filePath of parseFileChangeItemPaths(item.text, repoRoot)) {
        const existing = files.get(filePath);
        if (!existing || existing.position !== checkpoint?.position) {
          files.set(filePath, { file: { path: filePath, kind: 'modified' }, position: item.position });
        }
      }
    }

    byRun.set(runId, [...files.values()].map(entry => entry.file));
    for (const [filePath, entry] of files) {
      const previous = all.get(filePath);
      if (!previous || entry.position >= previous.position) {
        all.set(filePath, entry);
      }
    }
  }
  return { byRun: Object.fromEntries(byRun), all: [...all.values()].map(entry => entry.file) };
}

export async function getGitHeadFileContent(repoRoot: string, relPath: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoRoot, 'show', `HEAD:${relPath}`], gitOptions);
    return stdout;
  } catch {
    return null;
  }
}

function splitLines(text: string): string[] {
  return text ? text.replace(/\r?\n$/, '').split(/\r?\n/) : [];
}

async function readAddedFile(
  repoRoot: string,
  absPath: string
): Promise<{ text: string; truncated: boolean } | null> {
  const [root, parent] = await Promise.all([realpath(repoRoot), realpath(path.dirname(absPath))]);
  if (!isWithinRoot(path.relative(root, parent))) {
    return null;
  }

  const stat = await lstat(absPath);
  if (stat.isSymbolicLink()) {
    return { text: await readlink(absPath), truncated: false };
  }
  if (!stat.isFile()) {
    return null;
  }

  const handle = await open(absPath, 'r');
  try {
    const buffer = Buffer.alloc(Math.min(stat.size + 1, maxNewFileBytes + 1));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const truncated = bytesRead > maxNewFileBytes || bytesRead < (await handle.stat()).size;
    return { text: buffer.toString('utf8', 0, Math.min(bytesRead, maxNewFileBytes)), truncated };
  } finally {
    await handle.close();
  }
}

export async function getRepoFileDiffs(
  repoRoot: string | null,
  files: T3ChangedFile[],
  maxLinesPerFile = 180
): Promise<T3ChangedFile[]> {
  if (!repoRoot || files.length === 0) {
    return files;
  }

  const runGit = async (args: string[]) => (await execFileAsync('git', ['-C', repoRoot, ...args], {
    ...gitOptions,
    env: { ...process.env, GIT_LITERAL_PATHSPECS: '1' },
  })).stdout;
  const lineLimit = Math.max(0, Math.floor(maxLinesPerFile));
  const result: T3ChangedFile[] = [];
  for (const file of files.slice(0, 20)) {
    try {
      const absPath = path.resolve(repoRoot, file.path);
      const relPath = path.relative(repoRoot, absPath);
      if (!relPath || !isWithinRoot(relPath)) {
        result.push(file);
        continue;
      }

      const flags = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-U3'];
      let diff = await runGit([...flags, 'HEAD', '--', relPath])
        .catch(() => runGit([...flags, '--', relPath]));
      let sourceTruncated = false;
      if (!diff) {
        const status = await runGit(['status', '--porcelain', '--', relPath]);
        if (status.startsWith('?? ') || file.kind === 'added' || file.kind === 'created') {
          const added = await readAddedFile(repoRoot, absPath).catch(() => null);
          if (added) {
            const lines = splitLines(added.text);
            diff = [`@@ -0,0 +1,${lines.length} @@`, ...lines.map(line => `+${line}`)].join('\n');
            sourceTruncated = added.truncated;
          }
        }
      }

      const lines = splitLines(diff);
      const firstHunk = lines.findIndex(line => line.startsWith('@@'));
      const body = firstHunk >= 0 ? lines.slice(firstHunk) : lines.filter(line =>
        !/^(diff --git |index |--- |\+\+\+ )/.test(line)
      );
      const additions = body.filter(line => line.startsWith('+')).length;
      const deletions = body.filter(line => line.startsWith('-')).length;
      result.push({
        ...file,
        additions: file.additions ?? additions,
        deletions: file.deletions ?? deletions,
        diff: body.length ? body.slice(0, lineLimit).join('\n') : file.diff,
        diffTruncated: body.length ? sourceTruncated || body.length > lineLimit : file.diffTruncated,
      });
    } catch {
      result.push(file);
    }
  }
  return [...result, ...files.slice(20)];
}

export function renderUnifiedDiffHtml(diffText: string): string {
  const lines = splitLines(diffText).map(line => {
    let kind = 'ctx';
    if (line.startsWith('@@')) {
      kind = 'hunk';
    } else if (line.startsWith('+')) {
      kind = 'add';
    } else if (line.startsWith('-')) {
      kind = 'del';
    }
    return `<div class="diff-line diff-${kind}">${escapeHtml(line)}</div>`;
  });
  return `<div class="diff-view">${lines.join('')}</div>`;
}
