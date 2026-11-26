import * as vscode from 'vscode';
import { ACTIVE_STATUSES } from './mcpProtocol';
import { formatAge } from './quickActionsPure';
import type { GroupedThreads, T3Project, T3ThreadSummary } from './types';

interface ThreadItem extends vscode.QuickPickItem {
  entryKind?: 'current' | 'new' | 'thread';
  threadId?: string;
  settled?: boolean;
}

export function showGroupedThreadPicker(opts: {
  title: string;
  placeHolder: string;
  grouped: GroupedThreads;
  projects: Map<string, T3Project>;
  activeThreadId: string | null;
  includeNewOption?: boolean;
  newOptionLabel?: string;
  newOptionDescription?: string;
  includeCurrentOption?: { threadId: string; title: string } | null;
  onToggleSettle?: (threadId: string, settled: boolean) => Promise<GroupedThreads>;
}): Promise<{ entryKind: 'current' | 'new' | 'thread'; threadId?: string } | undefined> {
  return new Promise(resolve => {
    const qp = vscode.window.createQuickPick<ThreadItem>();
    const subscriptions: vscode.Disposable[] = [];
    let grouped = opts.grouped;
    let closed = false;
    qp.title = opts.title;
    qp.placeholder = opts.placeHolder;
    qp.matchOnDescription = true;
    qp.matchOnDetail = true;
    const item = (thread: T3ThreadSummary): ThreadItem => {
      const working = ACTIVE_STATUSES.has(thread.status);
      const icon = thread.status === 'waiting' || thread.blockedOnThreadWait ? 'watch' : working ? 'sync~spin' : thread.status === 'failed' ? 'error' : thread.status === 'completed' ? 'check' : 'circle-outline';
      const project = thread.projectId ? opts.projects.get(thread.projectId) : undefined;
      return {
        label: `$(${icon}) ${thread.threadId === opts.activeThreadId ? '$(star-full) ' : ''}${thread.title || thread.threadId}`,
        description: [`[${project?.title || thread.projectId || 'Sin proyecto'}]`, thread.model, formatAge(thread.updatedAt)].filter(Boolean).join(' · '),
        detail: thread.branch ? `$(git-branch) ${thread.branch}` : undefined,
        entryKind: 'thread', threadId: thread.threadId, settled: thread.settled === true,
        buttons: opts.onToggleSettle ? [{
          iconPath: new vscode.ThemeIcon(thread.settled ? 'history' : 'check-all'),
          tooltip: thread.settled ? 'Mover fuera de settled' : 'Marcar como settled',
        }] : undefined,
      };
    };
    const rebuild = () => {
      const filter = qp.value;
      const items: ThreadItem[] = [];
      if (opts.includeCurrentOption) items.push({ label: opts.includeCurrentOption.title, entryKind: 'current', threadId: opts.includeCurrentOption.threadId });
      if (opts.includeNewOption) items.push({ label: opts.newOptionLabel || '$(add) Nuevo hilo', description: opts.newOptionDescription, entryKind: 'new' });
      for (const [key, label] of [['working', 'Working'], ['completed', 'Completados'], ['settled', 'Settled']] as const) {
        items.push({ label: `${label} (${grouped[key].length})`, kind: vscode.QuickPickItemKind.Separator });
        items.push(...grouped[key].map(item));
      }
      qp.items = items;
      qp.value = filter;
    };
    subscriptions.push(qp.onDidTriggerItemButton(async event => {
      if (!event.item.threadId || !opts.onToggleSettle || qp.busy || closed) return;
      qp.busy = true;
      try {
        grouped = await opts.onToggleSettle(event.item.threadId, !event.item.settled);
        if (!closed) rebuild();
      } catch (error) {
        if (!closed) void vscode.window.showErrorMessage(String(error));
      } finally {
        if (!closed) qp.busy = false;
      }
    }));
    subscriptions.push(qp.onDidAccept(() => {
      const selected = qp.selectedItems[0];
      if (!selected?.entryKind) return;
      resolve({ entryKind: selected.entryKind, threadId: selected.threadId });
      qp.hide();
    }));
    subscriptions.push(qp.onDidHide(() => {
      closed = true;
      resolve(undefined);
      for (const subscription of subscriptions) subscription.dispose();
      qp.dispose();
    }));
    rebuild();
    qp.show();
  });
}
