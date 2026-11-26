import { access } from 'node:fs/promises';
import path from 'node:path';
import * as vscode from 'vscode';
import { getGitHeadFileContent } from './fileChanges';

export const T3_GIT_HEAD_SCHEME = 't3-git-head';

export function buildGitHeadUri(repoRoot: string, relPath: string, empty?: boolean): vscode.Uri {
  return vscode.Uri.from({
    scheme: T3_GIT_HEAD_SCHEME,
    path: '/' + relPath.replace(/^\/+/, ''),
    query: new URLSearchParams({
      root: repoRoot,
      rel: relPath,
      ...(empty ? { empty: '1' } : {}),
    }).toString(),
  });
}

export class T3GitHeadContentProvider implements vscode.TextDocumentContentProvider {
  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const query = new URLSearchParams(uri.query);
    const root = query.get('root');
    const rel = query.get('rel');
    if (query.get('empty') === '1' || !root || !rel) {
      return '';
    }
    return (await getGitHeadFileContent(root, rel)) ?? '';
  }
}

export async function openNativeFileDiff(
  repoRoot: string | null,
  filePath: string,
  kind?: string
): Promise<void> {
  const absPath = path.resolve(repoRoot ?? '', filePath);
  const relPath = repoRoot ? path.relative(repoRoot, absPath).split(path.sep).join('/') : filePath;
  const exists = await access(absPath).then(() => true, () => false);
  const emptyLeft = !repoRoot || kind === 'added' || kind === 'created';
  const leftUri = buildGitHeadUri(repoRoot ?? '', relPath, emptyLeft);
  const rightUri = exists ? vscode.Uri.file(absPath) : buildGitHeadUri(repoRoot ?? '', relPath, true);
  await vscode.commands.executeCommand(
    'vscode.diff',
    leftUri,
    rightUri,
    `${path.basename(relPath)} (Cambios T3)`,
    { viewColumn: vscode.ViewColumn.One, preserveFocus: false }
  );
}
