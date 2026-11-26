import * as os from 'os';
import * as vscode from 'vscode';
import { DEFAULT_QUICK_ACTIONS } from './quickActionsPure';
import type { QuickActionDef, SelectionContext } from './types';

const IGNORED_SCHEMES = new Set([
  'output',
  'debug',
  'vscode-userdata',
  'vscode-terminal',
  'webview-panel',
]);

function shortenPath(rawPath: string): string {
  const home = os.homedir();
  if (home && rawPath.startsWith(home + '/')) {
    return '~' + rawPath.slice(home.length);
  }
  return rawPath;
}

export function formatRelativeUriPath(uri: vscode.Uri): string {
  const rel = vscode.workspace.asRelativePath(uri, false);
  if (rel && rel !== uri.fsPath) {
    return rel;
  }
  if (uri.scheme === 'untitled') {
    return uri.path || '[Sin título]';
  }
  return shortenPath(uri.fsPath || uri.path || '[Sin nombre]');
}

function formatDiagnosticsForLines(
  uri: vscode.Uri,
  startLine: number,
  endLine: number
): string | undefined {
  const all = vscode.languages.getDiagnostics(uri);
  if (!all || all.length === 0) {
    return undefined;
  }

  const sevLabels: Record<number, string> = {
    [vscode.DiagnosticSeverity.Error]: 'ERROR',
    [vscode.DiagnosticSeverity.Warning]: 'WARN',
    [vscode.DiagnosticSeverity.Information]: 'INFO',
    [vscode.DiagnosticSeverity.Hint]: 'HINT',
  };

  let matched = all.filter((d) => {
    const lnum = d.range.start.line + 1;
    const lend = d.range.end.line + 1;
    return lend >= startLine && lnum <= endLine;
  });

  if (matched.length === 0) {
    matched = all;
  }

  const lines = matched.slice(0, 15).map((d) => {
    const sev = sevLabels[d.severity] ?? 'DIAG';
    const msg = d.message.replace(/[\r\n\t]+/g, ' ').trim();
    return `- [${sev}] L${d.range.start.line + 1}: ${msg}`;
  });

  return lines.length > 0 ? lines.join('\n') : undefined;
}

export function captureFromTextEditor(
  editor: vscode.TextEditor | undefined,
  rangeOverride?: vscode.Range
): SelectionContext | null {
  if (!editor) {
    return null;
  }
  const doc = editor.document;
  if (IGNORED_SCHEMES.has(doc.uri.scheme)) {
    return null;
  }

  const targetRange = rangeOverride ?? editor.selection;
  let startLine: number;
  let endLine: number;
  let text: string;

  if (!targetRange.isEmpty) {
    startLine = targetRange.start.line + 1;
    const endsAtLineStart =
      targetRange.end.character === 0 &&
      targetRange.end.line > targetRange.start.line;
    endLine = endsAtLineStart ? targetRange.end.line : targetRange.end.line + 1;
    const effectiveEnd = endsAtLineStart
      ? new vscode.Position(
          targetRange.end.line - 1,
          doc.lineAt(targetRange.end.line - 1).text.length
        )
      : targetRange.end;
    text = doc.getText(new vscode.Range(targetRange.start, effectiveEnd));
  } else {
    const total = doc.lineCount;
    if (total <= 300) {
      startLine = 1;
      endLine = total;
    } else {
      const curLine = targetRange.start.line + 1;
      startLine = Math.max(1, curLine - 120);
      endLine = Math.min(total, curLine + 120);
    }
    const lastLineTextLen = doc.lineAt(endLine - 1).text.length;
    text = doc.getText(
      new vscode.Range(startLine - 1, 0, endLine - 1, lastLineTextLen)
    );
  }

  const filepath = doc.uri.fsPath || doc.uri.toString();
  const relativePath = formatRelativeUriPath(doc.uri);
  const diagnosticsText = formatDiagnosticsForLines(doc.uri, startLine, endLine);

  return {
    filepath,
    relativePath,
    startLine,
    endLine,
    languageId: doc.languageId || '',
    text,
    diagnosticsText,
  };
}

export async function captureEditorContext(
  fallback?: SelectionContext | null,
  uri?: vscode.Uri,
  rangeOverride?: vscode.Range
): Promise<SelectionContext | null> {
  if (uri) {
    const matchingEditor = vscode.window.visibleTextEditors.find(
      (e) => e.document.uri.toString() === uri.toString()
    );
    if (matchingEditor) {
      return captureFromTextEditor(matchingEditor, rangeOverride);
    }
    const doc = await vscode.workspace.openTextDocument(uri);
    const total = doc.lineCount;
    let startLine = 1;
    let endLine = total;
    let text = doc.getText();
    if (rangeOverride && !rangeOverride.isEmpty) {
      startLine = rangeOverride.start.line + 1;
      const endsAtLineStart =
        rangeOverride.end.character === 0 &&
        rangeOverride.end.line > rangeOverride.start.line;
      endLine = endsAtLineStart ? rangeOverride.end.line : rangeOverride.end.line + 1;
      const effectiveEnd = endsAtLineStart
        ? new vscode.Position(
            rangeOverride.end.line - 1,
            doc.lineAt(rangeOverride.end.line - 1).text.length
          )
        : rangeOverride.end;
      text = doc.getText(new vscode.Range(rangeOverride.start, effectiveEnd));
    }
    return {
      filepath: doc.uri.fsPath || doc.uri.toString(),
      relativePath: formatRelativeUriPath(doc.uri),
      startLine,
      endLine,
      languageId: doc.languageId || '',
      text,
      diagnosticsText: formatDiagnosticsForLines(doc.uri, startLine, endLine),
    };
  }

  const direct = captureFromTextEditor(
    vscode.window.activeTextEditor,
    rangeOverride
  );
  if (direct) {
    return direct;
  }
  return fallback ?? null;
}

export function getConfiguredQuickActions(): QuickActionDef[] {
  const cfg = vscode.workspace.getConfiguration('t3Code');
  const rawCustom = cfg.get<
    Array<{ id?: string; label?: string; prompt?: string; icon?: string }>
  >('customQuickActions', []);

  const customDefs: QuickActionDef[] = [];
  if (Array.isArray(rawCustom)) {
    for (const item of rawCustom) {
      if (item && item.id && item.label && item.prompt) {
        customDefs.push({
          id: String(item.id),
          codicon: item.icon ? String(item.icon) : 'sparkle',
          label: String(item.label),
          prompt: String(item.prompt),
        });
      }
    }
  }

  const baseWithoutCustom = DEFAULT_QUICK_ACTIONS.filter((a) => !a.custom);
  const customPromptItem = DEFAULT_QUICK_ACTIONS.find((a) => a.custom)!;
  return [...baseWithoutCustom, ...customDefs, customPromptItem];
}

export class T3CodeActionProvider implements vscode.CodeActionProvider {
  static readonly providedCodeActionKinds = [
    vscode.CodeActionKind.QuickFix,
    vscode.CodeActionKind.Refactor,
  ];

  provideCodeActions(
    document: vscode.TextDocument,
    range: vscode.Range,
    context: vscode.CodeActionContext
  ): vscode.CodeAction[] {
    if (IGNORED_SCHEMES.has(document.uri.scheme)) {
      return [];
    }

    const actions: vscode.CodeAction[] = [];

    if (context.diagnostics.length > 0) {
      const fixDiag = new vscode.CodeAction(
        'T3 Code: Arreglar diagnósticos aquí',
        vscode.CodeActionKind.QuickFix
      );
      fixDiag.diagnostics = [...context.diagnostics];
      fixDiag.command = {
        command: 't3Code.runSpecificQuickAction',
        title: 'Arreglar diagnósticos con T3 Code',
        arguments: ['diagnostics', document.uri, range],
      };
      actions.push(fixDiag);
    }

    if (!range.isEmpty) {
      const quickMenu = new vscode.CodeAction(
        'T3 Code: Acción rápida…',
        vscode.CodeActionKind.Refactor
      );
      quickMenu.command = {
        command: 't3Code.runSpecificQuickAction',
        title: 'Abrir Acción rápida T3',
        arguments: ['__MENU__', document.uri, range],
      };
      actions.push(quickMenu);

      const explainAct = new vscode.CodeAction(
        'T3 Code: Explicar selección',
        vscode.CodeActionKind.Refactor
      );
      explainAct.command = {
        command: 't3Code.runSpecificQuickAction',
        title: 'Explicar selección con T3 Code',
        arguments: ['explain', document.uri, range],
      };
      actions.push(explainAct);

      const refactorAct = new vscode.CodeAction(
        'T3 Code: Refactorizar selección',
        vscode.CodeActionKind.Refactor
      );
      refactorAct.command = {
        command: 't3Code.runSpecificQuickAction',
        title: 'Refactorizar selección con T3 Code',
        arguments: ['refactor', document.uri, range],
      };
      actions.push(refactorAct);
    }

    return actions;
  }
}
