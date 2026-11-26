import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { isFavoriteModel } from './favorites';
import { renderUnifiedDiffHtml } from './fileChanges';
import { escapeHtml, renderMarkdown } from './markdown';
import { ACTIVE_STATUSES } from './mcpProtocol';
import { formatAge, splitSelectionContextMessage } from './quickActionsPure';
import type { T3Controller } from './t3Controller';
import type {
  ChatViewMode,
  ChatViewStatePayload,
  ComposerAttachment,
  ExtToWebviewMessage,
  GroupedThreads,
  T3ChangedFile,
  T3PromptButton,
  T3ThreadItem,
  T3ThreadSummary,
  WebviewToExtMessage,
} from './types';

const ICONS = {
  branch:
    '<svg class="t3-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="4.5" cy="3.5" r="1.75"/><circle cx="4.5" cy="12.5" r="1.75"/><circle cx="11.5" cy="5.5" r="1.75"/><path d="M4.5 5.25v5.5M11.5 7.25c0 2.25-1.5 3.25-4 3.25H4.5"/></svg>',
  sparkle:
    '<svg class="t3-icon" width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false"><path d="M8 1.25c.35 2.9 1.35 4.9 4.75 5.75-3.4.85-4.4 2.85-4.75 5.75-.35-2.9-1.35-4.9-4.75-5.75 3.4-.85 4.4-2.85 4.75-5.75ZM12.75 10.5c.15 1.15.55 1.95 1.75 2.25-1.2.3-1.6 1.1-1.75 2.25-.15-1.15-.55-1.95-1.75-2.25 1.2-.3 1.6-1.1 1.75-2.25Z"/></svg>',
  star:
    '<svg class="t3-icon" width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false"><path d="M8 1.4l1.95 4.1 4.5.62-3.28 3.15.8 4.48L8 11.6l-3.97 2.15.8-4.48L1.55 6.12l4.5-.62L8 1.4z"/></svg>',
  zap:
    '<svg class="t3-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9.25 1.5L3 9h4.75l-1 5.5L13 7H8.25l1-5.5z"/></svg>',
  file:
    '<svg class="t3-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 1.75h5.25L12.5 5v9.25H4V1.75z"/><path d="M9 1.75V5.25h3.5"/></svg>',
  diff:
    '<svg class="t3-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="2" y="1.5" width="12" height="13" rx="2"/><path d="M8 4v4M6 6h4M6 11.25h4"/></svg>',
  openExternal:
    '<svg class="t3-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9.5 2.5h4v4M13.5 2.5L7.5 8.5M12 9.25v3.25a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.25"/></svg>',
  chevron:
    '<svg class="t3-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M6 3.75L10.25 8 6 12.25"/></svg>',
  terminal:
    '<svg class="t3-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M3 4.5L6.5 8 3 11.5M8 11.5h5"/></svg>',
  plus:
    '<svg class="t3-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M8 3v10M3 8h10"/></svg>',
  stop:
    '<svg class="t3-icon" width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false"><rect x="3.5" y="3.5" width="9" height="9" rx="1.5"/></svg>',
  send:
    '<svg class="t3-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M13.75 2.25L7.25 8.75M13.75 2.25l-4 11.5-2.5-5-5-2.5 11.5-4z"/></svg>',
  check:
    '<svg class="t3-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M3 8.5l3.25 3.25L13 4.5"/></svg>',
  warning:
    '<svg class="t3-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M8 2.25L1.75 13.25h12.5L8 2.25z"/><path d="M8 6.25v3.25"/><circle cx="8" cy="11.5" r="0.65" fill="currentColor" stroke="none"/></svg>',
  list:
    '<svg class="t3-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M5.5 4h8M5.5 8h8M5.5 12h8"/><circle cx="2.75" cy="4" r="0.85" fill="currentColor" stroke="none"/><circle cx="2.75" cy="8" r="0.85" fill="currentColor" stroke="none"/><circle cx="2.75" cy="12" r="0.85" fill="currentColor" stroke="none"/></svg>',
  archive:
    '<svg class="t3-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="1.75" y="2.25" width="12.5" height="3" rx="0.75"/><path d="M3 5.25v7.5a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-7.5M6.25 8.5h3.5"/></svg>',
  close:
    '<svg class="t3-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M4.25 4.25l7.5 7.5M11.75 4.25l-7.5 7.5"/></svg>',
  settings:
    '<svg class="t3-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="2.25"/><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.15 1.15M11.45 11.45l1.15 1.15M12.6 3.4l-1.15 1.15M4.55 11.45L3.4 12.6"/></svg>',
} as const;

type IconName = keyof typeof ICONS;

function renderIcon(name: IconName, extraClass?: string): string {
  const svg = ICONS[name];
  if (!extraClass) {
    return svg;
  }
  return svg.replace('class="t3-icon"', `class="t3-icon ${extraClass}"`);
}

function truncateInline(str: string | null | undefined, max: number): string {
  const clean = (str ?? '').replace(/[\r\n\t]+/g, ' ').trim();
  if (clean.length <= max) {
    return clean;
  }
  return clean.slice(0, Math.max(1, max - 1)) + '…';
}

function statusDotClass(status: string): string {
  if (ACTIVE_STATUSES.has(status)) {
    return 'status-run';
  }
  switch (status) {
    case 'waiting':
      return 'status-wait';
    case 'completed':
      return 'status-done';
    case 'failed':
      return 'status-fail';
    default:
      return 'status-idle';
  }
}

function statusBadgeInfo(status: string): { label: string; cls: string } {
  if (ACTIVE_STATUSES.has(status)) {
    return { label: status, cls: 'status-run' };
  }
  switch (status) {
    case 'waiting':
      return { label: 'esperando', cls: 'status-wait' };
    case 'completed':
      return { label: 'listo', cls: 'status-done' };
    case 'failed':
      return { label: 'error', cls: 'status-fail' };
    case 'interrupted':
    case 'cancelled':
      return { label: status, cls: 'status-idle' };
    default:
      return { label: status || 'idle', cls: 'status-idle' };
  }
}

function kindBadgeInfo(kind: string): {
  code: string;
  cls: string;
  label: string;
} {
  const k = (kind || 'modified').toLowerCase();
  if (k === 'added' || k === 'a') {
    return { code: 'A', cls: 'kind-add', label: 'Añadido' };
  }
  if (k === 'created' || k === 'c') {
    return { code: 'C', cls: 'kind-add', label: 'Creado' };
  }
  if (k === 'deleted' || k === 'd') {
    return { code: 'D', cls: 'kind-del', label: 'Eliminado' };
  }
  if (k === 'renamed' || k === 'r') {
    return { code: 'R', cls: 'kind-ren', label: 'Renombrado' };
  }
  return { code: 'M', cls: 'kind-mod', label: 'Modificado' };
}

function splitFilePath(filePath: string): { basename: string; dir: string } {
  const normalized = filePath.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  if (idx === -1) {
    return { basename: normalized, dir: '' };
  }
  return {
    basename: normalized.slice(idx + 1) || normalized,
    dir: normalized.slice(0, idx),
  };
}

interface ItemGroup {
  runId: string | null;
  items: T3ThreadItem[];
}

function groupConsecutiveItemsByRun(items: T3ThreadItem[]): ItemGroup[] {
  const groups: ItemGroup[] = [];
  for (const item of items) {
    const runId = item.runId && item.runId.trim() ? item.runId.trim() : null;
    const prev = groups.length > 0 ? groups[groups.length - 1] : null;
    if (runId && prev && prev.runId === runId) {
      prev.items.push(item);
    } else {
      groups.push({ runId, items: [item] });
    }
  }
  return groups;
}

interface RenderedPayload {
  state: ChatViewStatePayload;
  metaBarHtml: string;
  promptBarHtml: string;
  chipsHtml: string;
  transcriptHtml: string;
  codeBlocks: string[];
  isBusy: boolean;
  effectiveViewMode: ChatViewMode;
}

export class T3ChatViewProvider
  implements vscode.WebviewViewProvider, vscode.Disposable
{
  static readonly viewType = 't3Code.chatView';

  private readonly controller: T3Controller;
  private view: vscode.WebviewView | undefined;
  private pollTimer: NodeJS.Timeout | undefined;
  private readonly controllerSub: vscode.Disposable;

  constructor(controller: T3Controller) {
    this.controller = controller;
    this.controllerSub = this.controller.onDidChangeState(() => {
      this.syncPollTimer();
      this.postState();
    });
  }

  dispose(): void {
    this.stopPollTimer();
    this.controllerSub.dispose();
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
    };

    webviewView.webview.html = this.getHtmlShell(webviewView.webview);

    webviewView.webview.onDidReceiveMessage((msg: WebviewToExtMessage) => {
      void this.handleMessage(msg);
    });

    webviewView.onDidChangeVisibility(() => {
      this.syncPollTimer();
      if (webviewView.visible) {
        this.postState();
        if (
          this.controller.getActiveThreadId() &&
          this.controller.getViewMode() !== 'threads'
        ) {
          void this.controller.refreshActiveThread(true);
        }
      }
    });

    webviewView.onDidDispose(() => {
      this.stopPollTimer();
      if (this.view === webviewView) {
        this.view = undefined;
      }
    });

    this.syncPollTimer();
    this.postState();
  }

  focusComposer(): void {
    void this.postRaw({ type: 'focusComposer' });
  }

  setComposerText(text: string): void {
    void this.postRaw({ type: 'setComposerText', text });
  }

  private async postRaw(msg: ExtToWebviewMessage): Promise<void> {
    if (this.view) {
      await this.view.webview.postMessage(msg);
    }
  }

  private stopPollTimer(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
  }

  private syncPollTimer(): void {
    this.stopPollTimer();
    if (!this.view || !this.view.visible) {
      return;
    }
    const state = this.controller.getChatViewState();
    if (!state.connection.configured || !state.connection.authenticated) {
      return;
    }
    if (state.viewMode === 'threads') {
      return;
    }
    const threadId = this.controller.getActiveThreadId();
    if (!threadId) {
      return;
    }
    const isFast =
      this.controller.isActiveThreadBusy() || state.thread?.status === 'waiting';
    const intervalMs = isFast ? 2000 : 8000;
    this.pollTimer = setInterval(() => {
      if (
        this.view?.visible &&
        this.controller.getActiveThreadId() &&
        this.controller.getViewMode() !== 'threads'
      ) {
        void this.controller.refreshActiveThread(true);
      } else {
        this.stopPollTimer();
      }
    }, intervalMs);
  }

  private async handleMessage(msg: WebviewToExtMessage): Promise<void> {
    switch (msg.type) {
      case 'ready':
        this.postState();
        if (
          this.controller.getActiveThreadId() &&
          this.controller.getViewMode() !== 'threads'
        ) {
          void this.controller.refreshActiveThread(true);
        }
        break;
      case 'send':
        await this.controller.sendFromComposer(msg.text);
        break;
      case 'pickThread':
        await this.controller.pickThread();
        break;
      case 'selectThread':
        await this.controller.openThread(msg.threadId, false);
        break;
      case 'newThread':
        await this.controller.createNewThread();
        break;
      case 'attachSelection':
        await this.controller.attachCurrentSelection();
        break;
      case 'removeAttachment':
        this.controller.removeAttachment(msg.id);
        break;
      case 'quickAction':
        await this.controller.runQuickAction();
        break;
      case 'runPromptButton':
        await this.controller.runPromptButtonById(msg.id);
        break;
      case 'managePromptButtons':
        await this.controller.managePromptButtons();
        break;
      case 'pickModel':
        await this.controller.pickModel(true);
        break;
      case 'toggleView':
        await this.controller.toggleActivityView();
        break;
      case 'setViewMode':
        await this.controller.setViewMode(msg.mode);
        break;
      case 'toggleSettle':
        await this.controller.toggleSettleThread(msg.threadId, msg.settled);
        break;
      case 'refresh':
        await this.controller.refreshThreads(true);
        if (
          this.controller.getActiveThreadId() &&
          this.controller.getViewMode() !== 'threads'
        ) {
          await this.controller.refreshActiveThread(true);
        }
        break;
      case 'interrupt':
        await this.controller.interruptActiveThread();
        break;
      case 'handlePending':
        await this.controller.handlePendingRequests();
        break;
      case 'openInBrowser':
        await this.controller.openActiveThreadInBrowser();
        break;
      case 'setup':
        await this.controller.setupWizard();
        break;
      case 'login':
        await this.controller.login();
        break;
      case 'setToken':
        await this.controller.setToken();
        break;
      case 'openFile':
        await this.controller.openFileLocation(msg.file, msg.line);
        break;
      case 'openDiff':
        await this.controller.openFileDiff(msg.file, msg.kind);
        break;
      case 'openUrl':
        if (/^https?:\/\//i.test(msg.url)) {
          await vscode.env.openExternal(vscode.Uri.parse(msg.url));
        }
        break;
      case 'copyCode':
        await vscode.env.clipboard.writeText(msg.code);
        void vscode.window.setStatusBarMessage(
          'T3 Code: bloque copiado al portapapeles',
          2200
        );
        break;
      case 'insertCode':
        await this.controller.insertCodeAtCursor(msg.code);
        break;
    }
  }

  private renderMetaBar(state: ChatViewStatePayload): string {
    if (!state.connection.configured || !state.connection.authenticated) {
      return `<span class="meta-disconnected">${renderIcon('warning', 'icon-xs')}<span>Sin conexión MCP</span></span>`;
    }

    const parts: string[] = [];
    const thread = state.thread;

    if (thread) {
      const proj = state.projects[thread.projectId ?? '']?.title ?? 'scratch';
      parts.push(
        `<span class="meta-chip" title="Proyecto">${escapeHtml(
          truncateInline(proj, 24)
        )}</span>`
      );
      if (thread.branch) {
        parts.push(
          `<span class="meta-branch" title="${escapeHtml(
            thread.branch
          )}">${renderIcon('branch', 'icon-xs')}<span>${escapeHtml(
            truncateInline(thread.branch, 26)
          )}</span></span>`
        );
      }
    }

    const modelName = thread?.model || state.defaultModel?.model || 'Auto';
    const favProvider = thread
      ? thread.providerInstanceId || ''
      : state.defaultModel?.provider || state.defaultModel?.instanceId || '';
    const isFav = isFavoriteModel(
      state.favoriteModels ?? [],
      favProvider,
      modelName
    );
    const starHtml = isFav
      ? `<span class="fav-star" title="Modelo favorito">${renderIcon('star', 'icon-xs')}</span>`
      : '';

    parts.push(
      `<button type="button" class="meta-btn model-pill" data-action="pickModel" title="Cambiar modelo">${starHtml}${renderIcon('sparkle', 'icon-xs')}<span class="model-name">${escapeHtml(
        truncateInline(modelName, 26)
      )}</span></button>`
    );

    if (thread && state.activeThreadId) {
      const isSettled = Boolean(thread.settled);
      const nextSettled = isSettled ? 'false' : 'true';
      const settleIcon = isSettled
        ? renderIcon('check', 'icon-xs')
        : renderIcon('archive', 'icon-xs');
      const settleLabel = isSettled ? 'Settled' : 'Settle';
      const settleTitle = isSettled
        ? 'Reabrir hilo (quitar settled)'
        : 'Marcar hilo como settled';
      parts.push(
        `<button type="button" class="meta-btn settle-btn${
          isSettled ? ' is-settled' : ''
        }" data-action="toggle-settle" data-thread-id="${escapeHtml(
          thread.threadId
        )}" data-settled="${nextSettled}" title="${settleTitle}">${settleIcon}<span>${settleLabel}</span></button>`
      );
    }

    return parts.join('');
  }

  private renderPromptBarHtml(buttons: T3PromptButton[]): string {
    const items = (buttons ?? []).map((btn) => {
      const iconName: IconName =
        btn.icon && Object.prototype.hasOwnProperty.call(ICONS, btn.icon)
          ? (btn.icon as IconName)
          : 'sparkle';
      const tooltip = `${btn.label}: ${truncateInline(btn.prompt, 120)}`;
      return `<button type="button" class="prompt-pill" data-action="run-prompt-button" data-button-id="${escapeHtml(
        btn.id
      )}" title="${escapeHtml(tooltip)}">${renderIcon(
        iconName,
        'icon-xs'
      )}<span>${escapeHtml(btn.label)}</span></button>`;
    });

    const manageBtn =
      items.length === 0
        ? `<button type="button" class="prompt-pill prompt-pill-manage" data-action="manage-prompt-buttons" title="Configurar botones de prompts">${renderIcon(
            'plus',
            'icon-xs'
          )}<span>Botón de prompt</span></button>`
        : `<button type="button" class="prompt-pill prompt-pill-manage icon-only" data-action="manage-prompt-buttons" title="Configurar botones de prompts" aria-label="Configurar botones de prompts">${renderIcon(
            'settings',
            'icon-xs'
          )}</button>`;

    return [...items, manageBtn].join('');
  }

  private renderChipsHtml(attachments: ComposerAttachment[]): string {
    if (!attachments || attachments.length === 0) {
      return '';
    }
    return attachments
      .map(
        (att) =>
          `<span class="attach-chip">${renderIcon('file', 'icon-xs')}<span class="attach-chip-label" title="${escapeHtml(
            att.label
          )}">${escapeHtml(
            att.label
          )}</span><button type="button" class="chip-remove" title="Quitar adjunto" aria-label="Quitar adjunto" data-action="remove-attachment" data-id="${escapeHtml(
            att.id
          )}">${renderIcon('close', 'icon-xs')}</button></span>`
      )
      .join('');
  }

  private renderThreadRow(
    thread: T3ThreadSummary,
    state: ChatViewStatePayload,
    isSettledBucket: boolean
  ): string {
    const proj = state.projects[thread.projectId ?? '']?.title ?? 'scratch';
    const age = formatAge(thread.updatedAt);
    const dotCls = statusDotClass(thread.status);
    const isActive = thread.threadId === state.activeThreadId;
    const isWaiting = thread.status === 'waiting';
    const isFailed = thread.status === 'failed';
    const isRunning = ACTIVE_STATUSES.has(thread.status);
    const pendingCount = thread.pendingRequestCount ?? 0;

    const metaParts = [
      truncateInline(proj, 20),
      thread.model ? truncateInline(thread.model, 22) : '',
      age,
    ].filter(Boolean);

    let statusPill = '';
    if (pendingCount > 0) {
      statusPill = `<span class="badge status-wait">${renderIcon('warning', 'icon-xs')} ${pendingCount}</span>`;
    } else if (isRunning || isWaiting || isFailed) {
      const badge = statusBadgeInfo(thread.status);
      statusPill = `<span class="badge ${badge.cls}">${escapeHtml(badge.label)}</span>`;
    }

    const nextSettled = isSettledBucket ? 'false' : 'true';
    const settleTitle = isSettledBucket
      ? 'Reabrir hilo (unsettle)'
      : 'Marcar como settled';
    const settleBtnIcon = isSettledBucket
      ? renderIcon('check', 'icon-xs')
      : renderIcon('archive', 'icon-xs');
    const settleBtnText = isSettledBucket ? 'Reabrir' : 'Settle';

    return `
      <div class="thread-row${isActive ? ' is-active' : ''}${
        isSettledBucket ? ' is-settled-row' : ''
      }">
        <button type="button" class="thread-row-main" data-action="select-thread" data-thread-id="${escapeHtml(
          thread.threadId
        )}">
          <div class="thread-row-top">
            <span class="status-dot ${dotCls}"></span>
            <span class="thread-row-title" title="${escapeHtml(
              thread.title || thread.threadId
            )}">${escapeHtml(truncateInline(thread.title || thread.threadId, 48))}</span>
            ${statusPill}
          </div>
          <div class="thread-row-meta">${escapeHtml(metaParts.join(' · '))}</div>
        </button>
        <button type="button" class="thread-settle-btn${
          isSettledBucket ? ' unsettle' : ''
        }" data-action="toggle-settle" data-thread-id="${escapeHtml(
          thread.threadId
        )}" data-settled="${nextSettled}" title="${settleTitle}" aria-label="${settleTitle}">
          ${settleBtnIcon}
          <span>${settleBtnText}</span>
        </button>
      </div>`;
  }

  private renderThreadsView(state: ChatViewStatePayload): string {
    const grouped: GroupedThreads = state.groupedThreads ?? {
      working: [],
      completed: [],
      settled: [],
    };
    const working = grouped.working ?? [];
    const completed = grouped.completed ?? [];
    const settled = grouped.settled ?? [];
    const totalCount = working.length + completed.length + settled.length;
    const autoOpenSettled = working.length === 0 && completed.length === 0;

    const workingRows =
      working.length > 0
        ? working.map((t) => this.renderThreadRow(t, state, false)).join('')
        : '<div class="bucket-empty">Sin hilos en curso</div>';

    const completedRows =
      completed.length > 0
        ? completed.map((t) => this.renderThreadRow(t, state, false)).join('')
        : '<div class="bucket-empty">Sin hilos completados</div>';

    const settledRows =
      settled.length > 0
        ? settled.map((t) => this.renderThreadRow(t, state, true)).join('')
        : '<div class="bucket-empty">Sin hilos settled</div>';

    return `
      <div class="threads-view" data-threads-view="true">
        <div class="threads-toolbar">
          <div class="filter-pills" role="tablist" aria-label="Filtrar hilos">
            <button type="button" class="filter-pill" data-action="filter-threads" data-filter="all">Todos <span class="filter-count">${totalCount}</span></button>
            <button type="button" class="filter-pill" data-action="filter-threads" data-filter="working">Working <span class="filter-count">${working.length}</span></button>
            <button type="button" class="filter-pill" data-action="filter-threads" data-filter="completed">Completados <span class="filter-count">${completed.length}</span></button>
            <button type="button" class="filter-pill" data-action="filter-threads" data-filter="settled">Settled <span class="filter-count">${settled.length}</span></button>
          </div>
          <div class="threads-quick-actions">
            <button type="button" class="btn-primary btn-compact" data-action="newThread">${renderIcon('plus', 'icon-xs')}<span>Nuevo hilo</span></button>
            <button type="button" class="btn-secondary btn-compact" data-action="quickAction">${renderIcon('zap', 'icon-xs')}<span>Acción rápida</span></button>
          </div>
        </div>

        <section class="thread-bucket" data-bucket="working">
          <div class="bucket-header">
            <span class="bucket-title-group">
              <span class="status-dot ${working.length > 0 ? 'status-run' : 'status-idle'}"></span>
              <span class="bucket-title">Working (${working.length})</span>
            </span>
          </div>
          <div class="bucket-list">${workingRows}</div>
        </section>

        <section class="thread-bucket" data-bucket="completed">
          <div class="bucket-header">
            <span class="bucket-title-group">
              <span class="status-dot status-done"></span>
              <span class="bucket-title">Completados (${completed.length})</span>
            </span>
          </div>
          <div class="bucket-list">${completedRows}</div>
        </section>

        <section class="thread-bucket bucket-settled-section" data-bucket="settled">
          <details class="bucket-details" data-detail-id="bucket:settled"${
            autoOpenSettled ? ' open' : ''
          }>
            <summary class="bucket-summary">
              <span class="detail-chevron">${renderIcon('chevron', 'icon-xs')}</span>
              ${renderIcon('archive', 'icon-xs')}
              <span class="bucket-title">Settled (${settled.length})</span>
            </summary>
            <div class="bucket-list">${settledRows}</div>
          </details>
        </section>
      </div>`;
  }

  private renderChangesCard(runKey: string, files: T3ChangedFile[]): string {
    if (!files || files.length === 0) {
      return '';
    }

    let totalAdd = 0;
    let totalDel = 0;
    let hasStats = false;
    for (const f of files) {
      if (typeof f.additions === 'number') {
        totalAdd += f.additions;
        hasStats = true;
      }
      if (typeof f.deletions === 'number') {
        totalDel += f.deletions;
        hasStats = true;
      }
    }

    const totalStatsHtml = hasStats
      ? `<span class="changes-totals">${
          totalAdd > 0 ? `<span class="stat-add">+${totalAdd}</span>` : ''
        }${totalDel > 0 ? `<span class="stat-del">-${totalDel}</span>` : ''}</span>`
      : '';

    const filesHtml = files
      .map((file) => {
        const kindInfo = kindBadgeInfo(file.kind);
        const { basename, dir } = splitFilePath(file.path);
        const detailId = `chg:${runKey}:${file.path}`;
        const addHtml =
          typeof file.additions === 'number' && file.additions > 0
            ? `<span class="stat-add">+${file.additions}</span>`
            : '';
        const delHtml =
          typeof file.deletions === 'number' && file.deletions > 0
            ? `<span class="stat-del">-${file.deletions}</span>`
            : '';
        const statsHtml =
          addHtml || delHtml
            ? `<span class="change-file-stats">${addHtml}${delHtml}</span>`
            : '';

        let bodyHtml: string;
        if (file.diff && file.diff.trim()) {
          const truncatedBar = file.diffTruncated
            ? `<div class="diff-truncated-bar">
                <span class="dim-note">Vista previa truncada</span>
                <button type="button" class="diff-full-btn" data-action="open-diff" data-file="${escapeHtml(
                  file.path
                )}" data-kind="${escapeHtml(file.kind)}">${renderIcon(
                'openExternal',
                'icon-xs'
              )}<span>Ver diff completo en VS Code</span></button>
              </div>`
            : '';
          bodyHtml = `${renderUnifiedDiffHtml(file.diff)}${truncatedBar}`;
        } else {
          bodyHtml = `<div class="change-empty-note">Sin diff inline disponible. Usa <strong>Diff</strong> o <strong>Abrir</strong> para ver los cambios en VS Code.</div>`;
        }

        return `
          <details class="change-file" data-detail-id="${escapeHtml(detailId)}">
            <summary class="change-file-summary">
              <span class="detail-chevron">${renderIcon('chevron', 'icon-xs')}</span>
              <span class="kind-pill ${kindInfo.cls}" title="${escapeHtml(
          kindInfo.label
        )}">${kindInfo.code}</span>
              <span class="change-file-path" title="${escapeHtml(file.path)}">
                <span class="change-basename">${escapeHtml(basename)}</span>
                ${dir ? `<span class="change-dir">${escapeHtml(dir)}</span>` : ''}
              </span>
              ${statsHtml}
              <span class="change-file-actions">
                <button type="button" class="change-act-btn" data-action="open-diff" data-file="${escapeHtml(
                  file.path
                )}" data-kind="${escapeHtml(
          file.kind
        )}" title="Abrir diff en VS Code">Diff</button>
                <button type="button" class="change-act-btn" data-action="open-file" data-file="${escapeHtml(
                  file.path
                )}" title="Abrir archivo en VS Code">Abrir</button>
              </span>
            </summary>
            <div class="change-file-body">${bodyHtml}</div>
          </details>`;
      })
      .join('');

    return `
      <div class="changes-card">
        <div class="changes-header">
          <span class="changes-header-left">
            ${renderIcon('diff', 'icon-sm')}
            <span class="changes-title">Archivos modificados (${files.length})</span>
          </span>
          ${totalStatsHtml}
        </div>
        <div class="changes-list">${filesHtml}</div>
      </div>`;
  }

  private renderRunStepsPill(stepKey: string, steps: T3ThreadItem[]): string {
    if (steps.length === 0) {
      return '';
    }
    const label =
      steps.length === 1
        ? '1 paso ejecutado'
        : `${steps.length} pasos ejecutados`;
    const rowsHtml = steps
      .map((step) => {
        const isReasoning = step.type === 'reasoning';
        const stepIcon = isReasoning
          ? renderIcon('sparkle', 'icon-xs')
          : renderIcon('terminal', 'icon-xs');
        const title = isReasoning
          ? 'Razonamiento'
          : truncateInline(step.title || step.type, 56);
        const age = formatAge(step.updatedAt);
        const statusHtml =
          step.status && step.status !== 'completed'
            ? `<span class="step-status">${escapeHtml(step.status)}</span>`
            : '';
        const preview = (step.text ?? '').trim().slice(0, 2000);
        return `
          <div class="run-step-item">
            <div class="run-step-head">
              <span class="run-step-title">${stepIcon}<span>${escapeHtml(title)}</span>${statusHtml}</span>
              ${age ? `<span class="msg-meta">${escapeHtml(age)}</span>` : ''}
            </div>
            ${preview ? `<pre class="step-pre">${escapeHtml(preview)}</pre>` : ''}
          </div>`;
      })
      .join('');

    return `
      <details class="run-steps-pill" data-detail-id="${escapeHtml(`steps:${stepKey}`)}">
        <summary class="run-steps-summary">
          <span class="detail-chevron">${renderIcon('chevron', 'icon-xs')}</span>
          ${renderIcon('terminal', 'icon-xs')}
          <span>${escapeHtml(label)}</span>
        </summary>
        <div class="run-steps-body">${rowsHtml}</div>
      </details>`;
  }

  private renderTranscript(state: ChatViewStatePayload): RenderedPayload {
    const codeBlocks: string[] = [];
    const isBusy =
      state.awaitingReply ||
      Boolean(state.thread && ACTIVE_STATUSES.has(state.thread.status));
    const effectiveViewMode: ChatViewMode = !state.activeThreadId
      ? 'threads'
      : state.viewMode;
    const metaBarHtml = this.renderMetaBar(state);
    const promptBarHtml =
      state.connection.configured && state.connection.authenticated
        ? this.renderPromptBarHtml(state.promptButtons ?? [])
        : '';
    const chipsHtml = this.renderChipsHtml(state.attachments);

    if (!state.connection.configured || !state.connection.authenticated) {
      const errHtml = state.connection.authError
        ? `<div class="alert-banner alert-warn">${renderIcon(
            'warning',
            'icon-sm'
          )}<span>${escapeHtml(state.connection.authError)}</span></div>`
        : '';
      const html = `
        <div class="empty-hero">
          <div class="hero-icon">${renderIcon('sparkle', 'icon-lg')}</div>
          <h3>Conecta con T3 Code</h3>
          <p>Usa tu sesión de T3 Code directamente en esta barra lateral y lanza acciones rápidas sobre el código seleccionado.</p>
          ${errHtml}
          <div class="hero-actions">
            <button type="button" class="btn-primary" data-action="login">Conectar con OAuth 2.1</button>
            <button type="button" class="btn-secondary" data-action="setToken">Pegar Bearer Token</button>
            <button type="button" class="btn-ghost" data-action="setup">Configurar MCP URL</button>
          </div>
        </div>`;
      return {
        state,
        metaBarHtml,
        promptBarHtml,
        chipsHtml,
        transcriptHtml: html,
        codeBlocks,
        isBusy: false,
        effectiveViewMode: 'threads',
      };
    }

    if (effectiveViewMode === 'threads') {
      return {
        state,
        metaBarHtml,
        promptBarHtml,
        chipsHtml,
        transcriptHtml: this.renderThreadsView(state),
        codeBlocks,
        isBusy,
        effectiveViewMode: 'threads',
      };
    }

    const parts: string[] = [];

    if (state.error) {
      parts.push(
        `<div class="alert-banner alert-error">${renderIcon(
          'warning',
          'icon-sm'
        )}<span>Error cargando hilo: ${escapeHtml(state.error)}</span></div>`
      );
    }

    if (state.earlierPosition !== null) {
      parts.push(
        `<div class="dim-note history-note">${renderIcon(
          'list',
          'icon-xs'
        )}<span>Mostrando los últimos ${state.items.length} elementos</span></div>`
      );
    }

    const pendingCount = state.thread?.pendingRequestCount ?? 0;
    if (pendingCount > 0) {
      parts.push(`
        <div class="alert-banner alert-warn pending-banner">
          <span class="banner-text">${renderIcon(
            'warning',
            'icon-sm'
          )}<span>T3 espera tu respuesta (${pendingCount} pendiente)</span></span>
          <button type="button" class="btn-small" data-action="handlePending">Responder</button>
        </div>`);
    }

    const sortedItems = [...state.items].sort(
      (a, b) => (a.position ?? 0) - (b.position ?? 0)
    );
    const groups = groupConsecutiveItemsByRun(sortedItems);
    const renderedChangeRuns = new Set<string>();
    const renderedChangedPaths = new Set<string>();
    let renderedContentCount = 0;

    for (const group of groups) {
      const groupHtml = this.renderItemGroup(
        group,
        state,
        codeBlocks,
        renderedChangeRuns,
        renderedChangedPaths
      );
      if (groupHtml) {
        parts.push(groupHtml);
        renderedContentCount++;
      }
    }

    // Fallback card for thread-level changed files not already attached to a visible run
    const unattachedFiles = (state.threadChangedFiles ?? []).filter(
      (f) => !renderedChangedPaths.has(f.path)
    );
    if (unattachedFiles.length > 0) {
      parts.push(this.renderChangesCard('thread', unattachedFiles));
      renderedContentCount++;
    }

    if (renderedContentCount === 0 && !state.optimisticMessage) {
      parts.push(
        `<div class="dim-note center-note">Chat vacío. Escribe tu primer mensaje abajo o adjunta una selección de código.</div>`
      );
    }

    if (state.optimisticMessage) {
      parts.push(
        this.renderUserMessage(
          'optimistic',
          state.optimisticMessage.text,
          'enviando…',
          codeBlocks
        )
      );
    }

    if (isBusy) {
      const stLabel =
        state.thread?.status && ACTIVE_STATUSES.has(state.thread.status)
          ? `Trabajando en T3 Code (${state.thread.status})…`
          : 'Esperando respuesta de T3 Code…';
      parts.push(`
        <div class="working-bar">
          <span class="pulse-dot"></span>
          <span>${escapeHtml(stLabel)}</span>
        </div>`);
    }

    return {
      state,
      metaBarHtml,
      promptBarHtml,
      chipsHtml,
      transcriptHtml: parts.join('\n'),
      codeBlocks,
      isBusy,
      effectiveViewMode,
    };
  }

  private renderItemGroup(
    group: ItemGroup,
    state: ChatViewStatePayload,
    codeBlocks: string[],
    renderedChangeRuns: Set<string>,
    renderedChangedPaths: Set<string>
  ): string {
    const out: string[] = [];
    const isActivity = state.viewMode === 'activity';
    const threadModel = state.thread?.model;

    const runFiles =
      group.runId && !renderedChangeRuns.has(group.runId)
        ? state.runChanges?.[group.runId] ?? []
        : [];

    if (!isActivity) {
      // Messages mode: render user messages, compact collapsible pill for steps,
      // cohesive assistant messages (single header per run), and prominent changes card
      const userItems: T3ThreadItem[] = [];
      const stepItems: T3ThreadItem[] = [];
      const assistantItems: T3ThreadItem[] = [];

      for (const item of group.items) {
        if (item.type === 'user_message') {
          userItems.push(item);
        } else if (item.type === 'assistant_message') {
          assistantItems.push(item);
        } else if (
          item.type === 'command_execution' ||
          item.type === 'reasoning'
        ) {
          stepItems.push(item);
        }
      }

      for (const u of userItems) {
        out.push(
          this.renderUserMessage(
            u.itemId,
            u.text ?? '',
            formatAge(u.updatedAt),
            codeBlocks
          )
        );
      }

      const turnParts: string[] = [];

      if (stepItems.length > 0) {
        const stepKey = group.runId ?? stepItems[0].itemId;
        turnParts.push(this.renderRunStepsPill(stepKey, stepItems));
      }

      assistantItems.forEach((item, idx) => {
        turnParts.push(
          this.renderAssistantMessage(item, threadModel, idx === 0, codeBlocks)
        );
      });

      if (group.runId && runFiles.length > 0) {
        renderedChangeRuns.add(group.runId);
        for (const f of runFiles) {
          renderedChangedPaths.add(f.path);
        }
        turnParts.push(this.renderChangesCard(group.runId, runFiles));
      }

      if (turnParts.length > 0) {
        out.push(`<div class="run-turn">${turnParts.join('\n')}</div>`);
      }

      return out.join('\n');
    }

    // Activity mode: chronological items, cohesive assistant header once per run,
    // plus prominent changes card at the bottom of the run
    const turnParts: string[] = [];
    let assistantHeaderShown = false;

    for (const item of group.items) {
      if (item.type === 'user_message') {
        if (turnParts.length > 0) {
          out.push(`<div class="run-turn">${turnParts.join('\n')}</div>`);
          turnParts.length = 0;
        }
        out.push(
          this.renderUserMessage(
            item.itemId,
            item.text ?? '',
            formatAge(item.updatedAt),
            codeBlocks
          )
        );
      } else if (item.type === 'assistant_message') {
        turnParts.push(
          this.renderAssistantMessage(
            item,
            threadModel,
            !assistantHeaderShown,
            codeBlocks
          )
        );
        assistantHeaderShown = true;
      } else {
        turnParts.push(this.renderActivityItem(item));
      }
    }

    if (group.runId && runFiles.length > 0) {
      renderedChangeRuns.add(group.runId);
      for (const f of runFiles) {
        renderedChangedPaths.add(f.path);
      }
      turnParts.push(this.renderChangesCard(group.runId, runFiles));
    }

    if (turnParts.length > 0) {
      out.push(`<div class="run-turn">${turnParts.join('\n')}</div>`);
    }

    return out.join('\n');
  }

  private renderUserMessage(
    itemId: string,
    text: string,
    meta: string,
    codeBlocks: string[]
  ): string {
    const split = splitSelectionContextMessage(text);
    let bodyHtml: string;
    if (split) {
      const chipsHtml = split.attachments
        .map((att, idx) => {
          const blockId = codeBlocks.length;
          codeBlocks.push(att.code);
          const detId = `ctx:${itemId}:${idx}`;
          const locMatch = /^(.*?):(\d+)(?:-\d+)?$/.exec(att.location);
          const rawFile =
            locMatch && locMatch[1] ? locMatch[1] : att.location;
          const linePart = locMatch ? locMatch[2] : undefined;
          const lineAttr = linePart
            ? ` data-line="${escapeHtml(linePart)}"`
            : '';
          return `
            <details class="context-card" data-detail-id="${escapeHtml(detId)}">
              <summary class="context-summary">
                <span class="detail-chevron">${renderIcon('chevron', 'icon-xs')}</span>
                <span class="ctx-icon">${renderIcon('file', 'icon-xs')}</span>
                <span class="ctx-loc" title="${escapeHtml(att.location)}">${escapeHtml(
            att.location
          )}</span>
                ${
                  att.language
                    ? `<span class="ctx-lang">${escapeHtml(att.language)}</span>`
                    : ''
                }
                <button type="button" class="ctx-open-btn" data-action="open-file" data-file="${escapeHtml(
                  rawFile
                )}"${lineAttr} title="Abrir archivo" aria-label="Abrir archivo">
                  ${renderIcon('openExternal', 'icon-xs')}
                </button>
              </summary>
              <div class="code-card nested-code">
                <div class="code-header">
                  <span class="code-lang">${escapeHtml(
                    att.language || 'código'
                  )}</span>
                  <span class="code-actions">
                    <button type="button" class="code-btn" data-action="copy-code" data-block-id="${blockId}">Copiar</button>
                  </span>
                </div>
                <pre><code>${escapeHtml(att.code)}</code></pre>
              </div>
            </details>`;
        })
        .join('');
      const instrHtml = split.instruction
        ? `<div class="msg-body">${renderMarkdown(
            split.instruction,
            codeBlocks
          )}</div>`
        : '';
      bodyHtml = `${instrHtml}${chipsHtml}`;
    } else {
      bodyHtml = `<div class="msg-body">${renderMarkdown(text, codeBlocks)}</div>`;
    }

    return `
      <div class="msg msg-user">
        <div class="msg-head">
          <span class="author-tag user-tag">Tú</span>
          ${meta ? `<span class="msg-meta">${escapeHtml(meta)}</span>` : ''}
        </div>
        ${bodyHtml}
      </div>`;
  }

  private renderAssistantMessage(
    item: T3ThreadItem,
    threadModel: string | null | undefined,
    showHeader: boolean,
    codeBlocks: string[]
  ): string {
    const age = formatAge(item.updatedAt);
    const truncatedNote = item.textTruncated
      ? `<div class="dim-note">[texto truncado por longitud]</div>`
      : '';
    const bodyHtml = `<div class="msg-body">${renderMarkdown(
      item.text ?? '',
      codeBlocks
    )}</div>`;

    if (!showHeader) {
      const statusNote =
        item.status && item.status !== 'completed'
          ? `<div class="continuation-meta">${escapeHtml(item.status)}</div>`
          : '';
      return `
        <div class="msg msg-assistant assistant-continuation">
          ${statusNote}
          ${bodyHtml}
          ${truncatedNote}
        </div>`;
    }

    const metaParts = [
      threadModel ? truncateInline(threadModel, 26) : '',
      item.status && item.status !== 'completed' ? item.status : '',
      age,
    ].filter(Boolean);

    return `
      <div class="msg msg-assistant">
        <div class="msg-head">
          <span class="author-tag assistant-tag">${renderIcon(
            'sparkle',
            'icon-xs'
          )}<span>T3</span></span>
          ${
            metaParts.length > 0
              ? `<span class="msg-meta">${escapeHtml(
                  metaParts.join(' · ')
                )}</span>`
              : ''
          }
        </div>
        ${bodyHtml}
        ${truncatedNote}
      </div>`;
  }

  private renderActivityItem(item: T3ThreadItem): string {
    const age = formatAge(item.updatedAt);
    if (item.type === 'checkpoint') {
      return `<div class="activity-pill">${renderIcon(
        'check',
        'icon-xs'
      )}<span>checkpoint${age ? ` · ${escapeHtml(age)}` : ''}</span></div>`;
    }

    const title =
      item.type === 'reasoning'
        ? 'Razonamiento'
        : truncateInline(item.title || item.type, 46);
    const iconName: IconName =
      item.type === 'reasoning'
        ? 'sparkle'
        : item.type === 'command_execution'
          ? 'terminal'
          : item.type === 'file_change'
            ? 'diff'
            : 'list';
    const st = item.status ? ` [${item.status}]` : '';
    const textPreview = (item.text ?? '').slice(0, 4000);

    return `
      <details class="activity-card" data-detail-id="${escapeHtml(item.itemId)}">
        <summary class="activity-summary">
          <span class="activity-summary-left">
            <span class="detail-chevron">${renderIcon('chevron', 'icon-xs')}</span>
            ${renderIcon(iconName, 'icon-xs')}
            <span class="activity-title">${escapeHtml(title)}${escapeHtml(st)}</span>
          </span>
          ${age ? `<span class="msg-meta">${escapeHtml(age)}</span>` : ''}
        </summary>
        ${
          textPreview
            ? `<pre class="activity-pre">${escapeHtml(textPreview)}</pre>`
            : '<div class="dim-note activity-empty">Sin salida adicional</div>'
        }
      </details>`;
  }

  postState(): void {
    if (!this.view) {
      return;
    }
    const state = this.controller.getChatViewState();
    const rendered = this.renderTranscript(state);
    void this.view.webview.postMessage({
      type: 'renderedState',
      payload: rendered,
    });
  }

  private getHtmlShell(webview: vscode.Webview): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src ${webview.cspSource} https: data:;">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>T3 Code Chat</title>
<style>
  :root {
    --t3-pad: 10px;
    --t3-radius: 8px;
  }
  * { box-sizing: border-box; }
  html, body {
    height: 100%;
    margin: 0;
    padding: 0;
    background: var(--vscode-sideBar-background);
    color: var(--vscode-foreground);
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    line-height: 1.45;
  }
  .shell {
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
  }
  button {
    font-family: inherit;
    font-size: inherit;
    color: inherit;
    background: transparent;
    border: none;
    cursor: pointer;
    padding: 0;
  }
  button:focus-visible, textarea:focus-visible, a:focus-visible, summary:focus-visible {
    outline: 1px solid var(--vscode-focusBorder);
    outline-offset: 1px;
  }

  /* Inline monochrome SVG icons */
  .t3-icon {
    display: inline-block;
    vertical-align: middle;
    flex-shrink: 0;
    width: 14px;
    height: 14px;
  }
  .t3-icon.icon-xs { width: 12px; height: 12px; }
  .t3-icon.icon-sm { width: 14px; height: 14px; }
  .t3-icon.icon-lg { width: 20px; height: 20px; }
  .t3-icon.chevron-down { transform: rotate(90deg); }

  .detail-chevron {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    color: var(--vscode-descriptionForeground);
    transition: transform 0.14s ease;
  }
  details[open] > summary .detail-chevron {
    transform: rotate(90deg);
  }
  details > summary {
    list-style: none;
  }
  details > summary::-webkit-details-marker {
    display: none;
  }

  /* Topbar: Thread picker + 3-way segmented control */
  .topbar {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px var(--t3-pad) 7px;
    border-bottom: 1px solid var(--vscode-sideBarSectionHeader-border, var(--vscode-panel-border));
    background: var(--vscode-sideBar-background);
    flex-shrink: 0;
  }
  .thread-picker-btn {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 8px;
    border-radius: 6px;
    text-align: left;
    background: var(--vscode-input-background);
    border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
  }
  .thread-picker-btn:hover {
    background: var(--vscode-list-hoverBackground);
  }
  .thread-title-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 600;
    font-size: 12px;
  }
  .picker-chevron {
    display: inline-flex;
    align-items: center;
    color: var(--vscode-descriptionForeground);
    flex-shrink: 0;
  }

  .segmented {
    display: inline-flex;
    align-items: center;
    padding: 2px;
    border-radius: 6px;
    background: var(--vscode-input-background);
    border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
    flex-shrink: 0;
    gap: 1px;
  }
  .seg-btn {
    padding: 3px 7px;
    border-radius: 4px;
    font-size: 11px;
    font-weight: 500;
    color: var(--vscode-descriptionForeground);
    transition: background 0.12s ease, color 0.12s ease;
  }
  .seg-btn:hover {
    color: var(--vscode-foreground);
    background: var(--vscode-toolbar-hoverBackground);
  }
  .seg-btn.active {
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    font-weight: 600;
  }

  .status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--vscode-descriptionForeground);
  }
  .status-dot.status-run {
    background: var(--vscode-charts-purple, #cba6f7);
    animation: pulse 1.2s infinite ease-in-out;
  }
  .status-dot.status-wait { background: var(--vscode-editorWarning-foreground); }
  .status-dot.status-done { background: var(--vscode-testing-iconPassed, #a6e3a1); }
  .status-dot.status-fail { background: var(--vscode-editorError-foreground); }

  /* Metabar */
  .metabar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    padding: 5px var(--t3-pad);
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    border-bottom: 1px solid var(--vscode-panel-border);
    flex-shrink: 0;
    min-height: 28px;
  }
  .meta-disconnected {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--vscode-editorWarning-foreground);
  }
  .meta-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 1px 6px;
    border-radius: 4px;
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
    font-weight: 500;
    max-width: 150px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta-branch {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 150px;
    color: var(--vscode-descriptionForeground);
  }
  .meta-branch span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 6px;
    border-radius: 4px;
    border: 1px solid var(--vscode-panel-border);
    color: var(--vscode-foreground);
    font-size: 11px;
    max-width: 180px;
  }
  .meta-btn:hover {
    background: var(--vscode-list-hoverBackground);
  }
  .model-pill .model-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .fav-star {
    display: inline-flex;
    align-items: center;
    color: var(--vscode-charts-yellow, var(--vscode-editorWarning-foreground));
  }
  .settle-btn {
    margin-left: auto;
    color: var(--vscode-descriptionForeground);
    border-color: transparent;
  }
  .settle-btn:hover {
    color: var(--vscode-foreground);
    border-color: var(--vscode-panel-border);
  }
  .settle-btn.is-settled {
    color: var(--vscode-testing-iconPassed, #a6e3a1);
    border-color: color-mix(in srgb, var(--vscode-testing-iconPassed, #a6e3a1) 35%, transparent);
    background: color-mix(in srgb, var(--vscode-testing-iconPassed, #a6e3a1) 12%, transparent);
  }

  /* Transcript container */
  .transcript {
    flex: 1;
    overflow-y: auto;
    padding: 10px var(--t3-pad) 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  /* Hero / Onboarding */
  .empty-hero {
    margin: auto 0;
    padding: 18px 12px;
    text-align: center;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
  }
  .hero-icon {
    width: 38px;
    height: 38px;
    border-radius: 10px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
  }
  .empty-hero h3 {
    margin: 0;
    font-size: 14px;
  }
  .empty-hero p {
    margin: 0;
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
    max-width: 280px;
  }
  .hero-actions {
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: 100%;
    max-width: 260px;
  }
  .btn-primary {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    padding: 6px 12px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 500;
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
  }
  .btn-primary:hover { background: var(--vscode-button-hoverBackground); }
  .btn-secondary {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    padding: 6px 12px;
    border-radius: 6px;
    font-size: 12px;
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
  }
  .btn-secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
  .btn-compact {
    padding: 4px 9px;
    font-size: 11px;
  }
  .btn-ghost {
    padding: 5px 10px;
    border-radius: 6px;
    font-size: 12px;
    color: var(--vscode-textLink-foreground);
  }
  .btn-small {
    padding: 2px 8px;
    border-radius: 4px;
    font-size: 11px;
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    flex-shrink: 0;
  }

  /* Dedicated Hilos (Threads) View */
  .threads-view {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .threads-toolbar {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .filter-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .filter-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 8px;
    border-radius: 999px;
    font-size: 11px;
    border: 1px solid var(--vscode-panel-border);
    color: var(--vscode-descriptionForeground);
    background: transparent;
  }
  .filter-pill:hover {
    color: var(--vscode-foreground);
    background: var(--vscode-list-hoverBackground);
  }
  .filter-pill.active {
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
    border-color: transparent;
    font-weight: 600;
  }
  .filter-count {
    font-size: 10px;
    opacity: 0.85;
  }
  .threads-quick-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .thread-bucket {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .thread-bucket[hidden] {
    display: none;
  }
  .bucket-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 2px;
  }
  .bucket-title-group {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .bucket-title {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--vscode-descriptionForeground);
  }
  .bucket-summary {
    display: flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    padding: 3px 2px;
    color: var(--vscode-descriptionForeground);
    user-select: none;
  }
  .bucket-summary:hover .bucket-title {
    color: var(--vscode-foreground);
  }
  .bucket-list {
    display: flex;
    flex-direction: column;
    gap: 5px;
    margin-top: 2px;
  }
  .bucket-empty {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    padding: 4px 6px;
    opacity: 0.8;
  }

  .thread-row {
    display: flex;
    align-items: stretch;
    border-radius: 6px;
    background: var(--vscode-input-background);
    border: 1px solid var(--vscode-panel-border);
    overflow: hidden;
    transition: border-color 0.12s ease, background 0.12s ease;
  }
  .thread-row:hover {
    border-color: var(--vscode-focusBorder);
  }
  .thread-row.is-active {
    border-color: var(--vscode-focusBorder);
    box-shadow: inset 2px 0 0 var(--vscode-focusBorder);
  }
  .thread-row.is-settled-row {
    opacity: 0.72;
    background: var(--vscode-sideBar-background);
  }
  .thread-row.is-settled-row:hover {
    opacity: 1;
  }
  .thread-row-main {
    flex: 1;
    min-width: 0;
    text-align: left;
    padding: 7px 8px;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .thread-row-main:hover {
    background: var(--vscode-list-hoverBackground);
  }
  .thread-row-top {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .thread-row-title {
    flex: 1;
    min-width: 0;
    font-size: 12px;
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .thread-row-meta {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding-left: 14px;
  }
  .thread-settle-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 8px;
    font-size: 10px;
    color: var(--vscode-descriptionForeground);
    border-left: 1px solid var(--vscode-panel-border);
    flex-shrink: 0;
  }
  .thread-settle-btn:hover {
    background: var(--vscode-toolbar-hoverBackground);
    color: var(--vscode-foreground);
  }
  .thread-settle-btn.unsettle:hover {
    color: var(--vscode-testing-iconPassed, #a6e3a1);
  }

  .badge {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 999px;
    flex-shrink: 0;
    font-weight: 500;
  }
  .badge.status-run { background: rgba(203,166,247,0.2); color: var(--vscode-charts-purple, #cba6f7); }
  .badge.status-wait { background: rgba(250,179,135,0.2); color: var(--vscode-editorWarning-foreground); }
  .badge.status-done { background: rgba(166,227,161,0.18); color: var(--vscode-testing-iconPassed, #a6e3a1); }
  .badge.status-fail { background: rgba(243,139,168,0.2); color: var(--vscode-editorError-foreground); }
  .badge.status-idle { background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }

  /* Run grouping & Messages */
  .run-turn {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .msg {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .msg-user {
    background: var(--vscode-editor-background, var(--vscode-input-background));
    border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border));
    border-left: 3px solid var(--vscode-focusBorder, var(--vscode-textLink-foreground));
    border-radius: var(--t3-radius);
    padding: 9px 11px;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.14);
  }
  .msg-assistant {
    padding: 2px 2px;
  }
  .assistant-continuation {
    padding-top: 6px;
    border-top: 1px solid color-mix(in srgb, var(--vscode-panel-border) 55%, transparent);
  }
  .continuation-meta {
    font-size: 10px;
    color: var(--vscode-descriptionForeground);
  }
  .msg-head {
    display: flex;
    align-items: center;
    gap: 7px;
  }
  .author-tag {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    font-weight: 600;
    padding: 1px 6px;
    border-radius: 4px;
  }
  .user-tag {
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
  }
  .assistant-tag {
    background: rgba(203,166,247,0.18);
    color: var(--vscode-charts-purple, #cba6f7);
  }
  .msg-meta {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
  }
  .msg-body {
    word-break: break-word;
  }
  .msg-body p { margin: 0 0 8px; }
  .msg-body p:last-child { margin-bottom: 0; }
  .msg-body h1, .msg-body h2, .msg-body h3, .msg-body h4 {
    margin: 10px 0 6px;
    font-size: 13px;
    line-height: 1.3;
  }
  .msg-body h1 { font-size: 14px; }
  .msg-body ul, .msg-body ol {
    margin: 4px 0 8px;
    padding-left: 18px;
  }
  .msg-body li { margin: 2px 0; }
  .msg-body blockquote {
    margin: 6px 0;
    padding: 2px 10px;
    border-left: 3px solid var(--vscode-textBlockQuote-border);
    background: var(--vscode-textBlockQuote-background);
  }
  .msg-body hr {
    border: none;
    border-top: 1px solid var(--vscode-panel-border);
    margin: 10px 0;
  }
  .msg-body code {
    font-family: var(--vscode-editor-font-family);
    font-size: 0.92em;
    padding: 1px 4px;
    border-radius: 4px;
    background: var(--vscode-textCodeBlock-background);
  }
  .file-link, .ext-link {
    color: var(--vscode-textLink-foreground);
    text-decoration: none;
  }
  .file-link:hover, .ext-link:hover {
    text-decoration: underline;
  }

  .table-wrap { overflow-x: auto; margin: 6px 0; }
  table { border-collapse: collapse; width: 100%; font-size: 12px; }
  th, td {
    border: 1px solid var(--vscode-panel-border);
    padding: 4px 7px;
    text-align: left;
  }
  th { background: var(--vscode-input-background); }

  /* Code blocks */
  .code-card {
    margin: 6px 0;
    border-radius: 6px;
    border: 1px solid var(--vscode-panel-border);
    background: var(--vscode-textCodeBlock-background);
    overflow: hidden;
  }
  .code-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 4px 8px;
    font-size: 11px;
    background: var(--vscode-editorGroupHeader-tabsBackground, var(--vscode-input-background));
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .code-lang {
    color: var(--vscode-descriptionForeground);
    font-family: var(--vscode-editor-font-family);
  }
  .code-actions { display: flex; gap: 6px; }
  .code-btn {
    font-size: 11px;
    padding: 1px 6px;
    border-radius: 4px;
    color: var(--vscode-foreground);
    border: 1px solid var(--vscode-panel-border);
  }
  .code-btn:hover { background: var(--vscode-toolbar-hoverBackground); }
  .code-btn.copied {
    color: var(--vscode-testing-iconPassed, #a6e3a1);
    border-color: var(--vscode-testing-iconPassed, #a6e3a1);
  }
  .code-card pre {
    margin: 0;
    padding: 8px 10px;
    overflow-x: auto;
    font-family: var(--vscode-editor-font-family);
    font-size: 12px;
    line-height: 1.4;
  }
  .code-card pre code {
    padding: 0;
    background: transparent;
  }

  /* Polished Context Chip inside user prompts */
  .context-card {
    margin-top: 4px;
    border: 1px solid var(--vscode-panel-border);
    border-radius: 6px;
    background: var(--vscode-sideBar-background);
    overflow: hidden;
  }
  .context-summary {
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 5px 7px;
    font-size: 11px;
    user-select: none;
  }
  .context-summary:hover {
    background: var(--vscode-list-hoverBackground);
  }
  .ctx-icon {
    display: inline-flex;
    align-items: center;
    color: var(--vscode-textLink-foreground);
    flex-shrink: 0;
  }
  .ctx-loc {
    flex: 1;
    min-width: 0;
    font-family: var(--vscode-editor-font-family);
    color: var(--vscode-foreground);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ctx-lang {
    font-size: 10px;
    padding: 0 5px;
    border-radius: 3px;
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
    flex-shrink: 0;
  }
  .ctx-open-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 2px 4px;
    border-radius: 4px;
    color: var(--vscode-descriptionForeground);
    flex-shrink: 0;
  }
  .ctx-open-btn:hover {
    background: var(--vscode-toolbar-hoverBackground);
    color: var(--vscode-textLink-foreground);
  }
  .nested-code {
    margin: 0;
    border: none;
    border-top: 1px solid var(--vscode-panel-border);
    border-radius: 0;
  }

  /* Compact inline steps pill in Messages mode */
  .run-steps-pill {
    border: 1px solid var(--vscode-panel-border);
    border-radius: 6px;
    background: color-mix(in srgb, var(--vscode-input-background) 65%, transparent);
    overflow: hidden;
  }
  .run-steps-summary {
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 8px;
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    user-select: none;
  }
  .run-steps-summary:hover {
    color: var(--vscode-foreground);
    background: var(--vscode-list-hoverBackground);
  }
  .run-steps-body {
    border-top: 1px solid var(--vscode-panel-border);
    padding: 6px 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .run-step-item {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .run-step-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-size: 11px;
  }
  .run-step-title {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    color: var(--vscode-foreground);
  }
  .run-step-title span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .step-status {
    font-size: 10px;
    color: var(--vscode-descriptionForeground);
  }
  .step-pre {
    margin: 0;
    padding: 5px 7px;
    max-height: 150px;
    overflow: auto;
    font-family: var(--vscode-editor-font-family);
    font-size: 11px;
    background: var(--vscode-textCodeBlock-background);
    border-radius: 4px;
    white-space: pre-wrap;
    word-break: break-word;
  }

  /* Prominent Changed-Files Card (.changes-card) */
  .changes-card {
    border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border));
    border-radius: var(--t3-radius);
    background: var(--vscode-editor-background, var(--vscode-input-background));
    overflow: hidden;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.14);
  }
  .changes-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 9px;
    background: var(--vscode-editorGroupHeader-tabsBackground, var(--vscode-input-background));
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .changes-header-left {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    font-weight: 600;
    color: var(--vscode-foreground);
  }
  .changes-totals {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    flex-shrink: 0;
  }
  .changes-list {
    display: flex;
    flex-direction: column;
  }
  .change-file {
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .change-file:last-child {
    border-bottom: none;
  }
  .change-file-summary {
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 8px;
    font-size: 11px;
    user-select: none;
  }
  .change-file-summary:hover {
    background: var(--vscode-list-hoverBackground);
  }
  .kind-pill {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 17px;
    height: 16px;
    padding: 0 4px;
    border-radius: 3px;
    font-family: var(--vscode-editor-font-family);
    font-size: 10px;
    font-weight: 700;
    flex-shrink: 0;
  }
  .kind-mod {
    color: var(--vscode-gitDecoration-modifiedResourceForeground, #e2c08d);
    background: color-mix(
      in srgb,
      var(--vscode-gitDecoration-modifiedResourceForeground, #e2c08d) 16%,
      transparent
    );
  }
  .kind-add {
    color: var(--vscode-gitDecoration-addedResourceForeground, #81b88b);
    background: color-mix(
      in srgb,
      var(--vscode-gitDecoration-addedResourceForeground, #81b88b) 16%,
      transparent
    );
  }
  .kind-del {
    color: var(--vscode-gitDecoration-deletedResourceForeground, #c74e39);
    background: color-mix(
      in srgb,
      var(--vscode-gitDecoration-deletedResourceForeground, #c74e39) 16%,
      transparent
    );
  }
  .kind-ren {
    color: var(--vscode-charts-blue, #75beff);
    background: color-mix(
      in srgb,
      var(--vscode-charts-blue, #75beff) 16%,
      transparent
    );
  }
  .change-file-path {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: baseline;
    gap: 5px;
    overflow: hidden;
  }
  .change-basename {
    font-weight: 600;
    color: var(--vscode-foreground);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex-shrink: 0;
    max-width: 100%;
  }
  .change-dir {
    font-size: 10px;
    color: var(--vscode-descriptionForeground);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .change-file-stats {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 10px;
    flex-shrink: 0;
  }
  .stat-add {
    font-family: var(--vscode-editor-font-family);
    font-weight: 600;
    color: var(--vscode-gitDecoration-addedResourceForeground, #81b88b);
  }
  .stat-del {
    font-family: var(--vscode-editor-font-family);
    font-weight: 600;
    color: var(--vscode-gitDecoration-deletedResourceForeground, #c74e39);
  }
  .change-file-actions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }
  .change-act-btn {
    padding: 1px 6px;
    border-radius: 4px;
    font-size: 10px;
    font-weight: 500;
    border: 1px solid var(--vscode-panel-border);
    color: var(--vscode-foreground);
    background: var(--vscode-sideBar-background);
  }
  .change-act-btn:hover {
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    border-color: transparent;
  }
  .change-file-body {
    border-top: 1px solid var(--vscode-panel-border);
    background: var(--vscode-editor-background, var(--vscode-textCodeBlock-background));
  }
  .change-empty-note {
    padding: 8px 10px;
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
  }

  /* Unified Diff Viewer (rendered by renderUnifiedDiffHtml) */
  .diff-view {
    font-family: var(--vscode-editor-font-family);
    font-size: 11px;
    line-height: 1.45;
    overflow-x: auto;
    max-height: 260px;
    overflow-y: auto;
    padding: 4px 0;
    background: var(--vscode-editor-background, var(--vscode-textCodeBlock-background));
  }
  .diff-line {
    display: block;
    padding: 0 8px;
    white-space: pre;
    min-width: max-content;
  }
  .diff-hunk {
    color: var(--vscode-textLink-foreground);
    background: var(--vscode-editorGroupHeader-tabsBackground, var(--vscode-input-background));
    padding-top: 2px;
    padding-bottom: 2px;
    font-weight: 600;
    border-top: 1px solid var(--vscode-panel-border);
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .diff-hunk:first-child {
    border-top: none;
  }
  .diff-add {
    background: var(--vscode-diffEditor-insertedLineBackground, rgba(166, 227, 161, 0.14));
    color: var(--vscode-gitDecoration-addedResourceForeground, var(--vscode-foreground));
  }
  .diff-del {
    background: var(--vscode-diffEditor-removedLineBackground, rgba(243, 139, 168, 0.14));
    color: var(--vscode-gitDecoration-deletedResourceForeground, var(--vscode-foreground));
  }
  .diff-ctx {
    color: var(--vscode-descriptionForeground);
  }
  .diff-truncated-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 5px 8px;
    border-top: 1px solid var(--vscode-panel-border);
    background: var(--vscode-editorGroupHeader-tabsBackground, var(--vscode-input-background));
  }
  .diff-full-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    color: var(--vscode-textLink-foreground);
    font-weight: 500;
  }
  .diff-full-btn:hover {
    text-decoration: underline;
  }

  /* Activity items */
  .activity-card {
    border: 1px solid var(--vscode-panel-border);
    border-radius: 6px;
    font-size: 12px;
    background: var(--vscode-input-background);
    overflow: hidden;
  }
  .activity-summary {
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 5px 8px;
    user-select: none;
  }
  .activity-summary:hover {
    background: var(--vscode-list-hoverBackground);
  }
  .activity-summary-left {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .activity-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .activity-pre {
    margin: 0;
    padding: 6px 8px;
    max-height: 220px;
    overflow: auto;
    font-family: var(--vscode-editor-font-family);
    font-size: 11px;
    background: var(--vscode-textCodeBlock-background);
    border-top: 1px solid var(--vscode-panel-border);
    white-space: pre-wrap;
    word-break: break-word;
  }
  .activity-empty {
    padding: 6px 8px;
    border-top: 1px solid var(--vscode-panel-border);
  }
  .activity-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    padding: 2px 6px;
  }

  /* Banners & Notes */
  .alert-banner {
    padding: 7px 9px;
    border-radius: 6px;
    font-size: 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .banner-text {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .alert-warn {
    background: var(--vscode-inputValidation-warningBackground);
    border: 1px solid var(--vscode-inputValidation-warningBorder);
  }
  .alert-error {
    background: var(--vscode-inputValidation-errorBackground);
    border: 1px solid var(--vscode-inputValidation-errorBorder);
  }
  .dim-note {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
  }
  .history-note {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .center-note {
    text-align: center;
    margin: 24px 0;
  }
  .working-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 4px;
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
  }
  .pulse-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--vscode-charts-purple, #cba6f7);
    animation: pulse 1.1s infinite ease-in-out;
  }
  @keyframes pulse {
    0%, 100% { opacity: 0.35; transform: scale(0.9); }
    50% { opacity: 1; transform: scale(1.15); }
  }

  /* Bottom Composer */
  .composer-wrap {
    padding: 8px var(--t3-pad) 10px;
    border-top: 1px solid var(--vscode-panel-border);
    background: var(--vscode-sideBar-background);
    flex-shrink: 0;
  }
  .prompt-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    margin-bottom: 6px;
    max-height: 58px;
    overflow-y: auto;
  }
  .prompt-bar:empty { display: none; }
  .prompt-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 8px;
    border-radius: 999px;
    font-size: 11px;
    line-height: 1.2;
    border: 1px solid var(--vscode-panel-border);
    background: var(--vscode-input-background);
    color: var(--vscode-foreground);
    max-width: 165px;
  }
  .prompt-pill:hover {
    background: var(--vscode-list-hoverBackground);
    border-color: var(--vscode-focusBorder);
  }
  .prompt-pill span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .prompt-pill-manage {
    color: var(--vscode-descriptionForeground);
  }
  .prompt-pill-manage.icon-only {
    padding: 3px 6px;
  }
  .chips-row {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    margin-bottom: 6px;
  }
  .chips-row:empty { display: none; }
  .attach-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 7px;
    border-radius: 999px;
    font-size: 11px;
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
    max-width: 100%;
  }
  .attach-chip-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chip-remove {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    opacity: 0.8;
    border-radius: 50%;
  }
  .chip-remove:hover { opacity: 1; }

  .composer-box {
    display: flex;
    flex-direction: column;
    border-radius: var(--t3-radius);
    border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
    background: var(--vscode-input-background);
    padding: 6px 8px;
    gap: 6px;
  }
  .composer-box:focus-within {
    border-color: var(--vscode-focusBorder);
  }
  textarea#composer {
    width: 100%;
    resize: none;
    border: none;
    outline: none;
    background: transparent;
    color: var(--vscode-input-foreground);
    font-family: inherit;
    font-size: inherit;
    line-height: 1.4;
    min-height: 22px;
    max-height: 140px;
  }
  textarea#composer::placeholder {
    color: var(--vscode-input-placeholderForeground);
  }
  .composer-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .toolbar-left, .toolbar-right {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .tool-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 7px;
    border-radius: 5px;
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    border: 1px solid transparent;
  }
  .tool-chip:hover {
    background: var(--vscode-toolbar-hoverBackground);
    color: var(--vscode-foreground);
  }
  .stop-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 8px;
    border-radius: 5px;
    font-size: 11px;
    background: var(--vscode-inputValidation-errorBackground);
    color: var(--vscode-errorForeground);
    border: 1px solid var(--vscode-inputValidation-errorBorder);
  }
  .stop-btn[hidden] { display: none; }
  .send-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 10px;
    border-radius: 5px;
    font-size: 11px;
    font-weight: 600;
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
  }
  .send-btn:hover { background: var(--vscode-button-hoverBackground); }
  .send-btn:disabled { opacity: 0.45; cursor: default; }
</style>
</head>
<body>
  <div class="shell">
    <div class="topbar">
      <button type="button" class="thread-picker-btn" id="threadPickerBtn" title="Cambiar hilo">
        <span class="status-dot" id="headerDot"></span>
        <span class="thread-title-text" id="headerTitle">T3 Code</span>
        <span class="picker-chevron">${renderIcon('chevron', 'icon-xs chevron-down')}</span>
      </button>
      <div class="segmented" role="tablist" aria-label="Modo de vista">
        <button type="button" class="seg-btn" role="tab" data-action="set-view-mode" data-mode="threads" title="Lista de hilos">Hilos</button>
        <button type="button" class="seg-btn" role="tab" data-action="set-view-mode" data-mode="messages" title="Vista de chat">Chat</button>
        <button type="button" class="seg-btn" role="tab" data-action="set-view-mode" data-mode="activity" title="Vista de actividad">Act</button>
      </div>
    </div>

    <div class="metabar" id="metaBar"></div>

    <div class="transcript" id="transcript"></div>

    <div class="composer-wrap">
      <div class="prompt-bar" id="promptBar"></div>
      <div class="chips-row" id="chipsRow"></div>
      <div class="composer-box">
        <textarea id="composer" rows="1" placeholder="Pregunta a T3 Code o pide cambios… (Enter envía, Shift+Enter salto)"></textarea>
        <div class="composer-toolbar">
          <div class="toolbar-left">
            <button type="button" class="tool-chip" id="attachBtn" title="Adjuntar selección o archivo actual">${renderIcon('plus', 'icon-xs')}<span>Selección</span></button>
            <button type="button" class="tool-chip" id="composerQuickBtn" title="Menú Acción rápida T3">${renderIcon('zap', 'icon-xs')}<span>Acción</span></button>
          </div>
          <div class="toolbar-right">
            <button type="button" class="stop-btn" id="stopBtn" hidden>${renderIcon('stop', 'icon-xs')}<span>Detener</span></button>
            <button type="button" class="send-btn" id="sendBtn">${renderIcon('send', 'icon-xs')}<span>Enviar</span></button>
          </div>
        </div>
      </div>
    </div>
  </div>

<script nonce="${nonce}">
(function() {
  const vscode = acquireVsCodeApi();
  const transcriptEl = document.getElementById('transcript');
  const metaBarEl = document.getElementById('metaBar');
  const promptBarEl = document.getElementById('promptBar');
  const chipsRowEl = document.getElementById('chipsRow');
  const headerDotEl = document.getElementById('headerDot');
  const headerTitleEl = document.getElementById('headerTitle');
  const stopBtn = document.getElementById('stopBtn');
  const sendBtn = document.getElementById('sendBtn');
  const composerEl = document.getElementById('composer');
  const segButtons = Array.from(document.querySelectorAll('.seg-btn[data-mode]'));

  let currentCodeBlocks = [];
  let lastThreadId = null;
  let lastViewMode = null;
  let lastBusy = false;
  let activeThreadFilter = 'all';
  const openDetails = new Set();
  const closedDetails = new Set();

  function autoResize() {
    composerEl.style.height = 'auto';
    composerEl.style.height = Math.min(composerEl.scrollHeight, 140) + 'px';
  }

  function submitComposer() {
    const text = composerEl.value;
    if (!text.trim() && chipsRowEl.children.length === 0) {
      return;
    }
    composerEl.value = '';
    autoResize();
    vscode.postMessage({ type: 'send', text });
  }

  function applyThreadFilter() {
    const view = transcriptEl.querySelector('[data-threads-view="true"]');
    if (!view) return;
    for (const pill of view.querySelectorAll('[data-action="filter-threads"]')) {
      const f = pill.getAttribute('data-filter');
      const isAct = f === activeThreadFilter;
      pill.classList.toggle('active', isAct);
      pill.setAttribute('aria-selected', isAct ? 'true' : 'false');
    }
    for (const bucket of view.querySelectorAll('[data-bucket]')) {
      const b = bucket.getAttribute('data-bucket');
      const visible = activeThreadFilter === 'all' || activeThreadFilter === b;
      bucket.hidden = !visible;
    }
    if (activeThreadFilter === 'settled') {
      const settledDetails = view.querySelector('details[data-detail-id="bucket:settled"]');
      if (settledDetails instanceof HTMLDetailsElement) {
        settledDetails.open = true;
      }
    }
  }

  composerEl.addEventListener('input', autoResize);
  composerEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submitComposer();
    }
  });

  document.getElementById('threadPickerBtn').addEventListener('click', () => vscode.postMessage({ type: 'pickThread' }));
  document.getElementById('composerQuickBtn').addEventListener('click', () => vscode.postMessage({ type: 'quickAction' }));
  document.getElementById('attachBtn').addEventListener('click', () => vscode.postMessage({ type: 'attachSelection' }));
  stopBtn.addEventListener('click', () => vscode.postMessage({ type: 'interrupt' }));
  sendBtn.addEventListener('click', submitComposer);

  document.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target.closest('[data-action]') : null;
    if (!target) return;
    const action = target.getAttribute('data-action');
    if (action === 'open-file') {
      e.preventDefault();
      e.stopPropagation();
      const file = target.getAttribute('data-file');
      const lineRaw = target.getAttribute('data-line');
      if (file) {
        vscode.postMessage({
          type: 'openFile',
          file,
          line: lineRaw ? parseInt(lineRaw, 10) : undefined,
        });
      }
    } else if (action === 'open-diff') {
      e.preventDefault();
      e.stopPropagation();
      const file = target.getAttribute('data-file');
      const kind = target.getAttribute('data-kind') || undefined;
      if (file) {
        vscode.postMessage({
          type: 'openDiff',
          file,
          kind,
        });
      }
    } else if (action === 'toggle-settle') {
      e.preventDefault();
      e.stopPropagation();
      const threadId = target.getAttribute('data-thread-id');
      const settled = target.getAttribute('data-settled') === 'true';
      if (threadId) {
        vscode.postMessage({ type: 'toggleSettle', threadId, settled });
      }
    } else if (action === 'set-view-mode') {
      const mode = target.getAttribute('data-mode');
      if (mode === 'threads' || mode === 'messages' || mode === 'activity') {
        vscode.postMessage({ type: 'setViewMode', mode });
      }
    } else if (action === 'filter-threads') {
      const filter = target.getAttribute('data-filter');
      if (filter === 'all' || filter === 'working' || filter === 'completed' || filter === 'settled') {
        activeThreadFilter = filter;
        applyThreadFilter();
      }
    } else if (action === 'open-url') {
      e.preventDefault();
      const url = target.getAttribute('data-url');
      if (url) vscode.postMessage({ type: 'openUrl', url });
    } else if (action === 'copy-code') {
      const id = Number(target.getAttribute('data-block-id'));
      const code = currentCodeBlocks[id];
      if (typeof code === 'string') {
        vscode.postMessage({ type: 'copyCode', code });
        const prev = target.textContent;
        target.textContent = 'Copiado';
        target.classList.add('copied');
        setTimeout(() => {
          target.textContent = prev;
          target.classList.remove('copied');
        }, 1400);
      }
    } else if (action === 'insert-code') {
      const id = Number(target.getAttribute('data-block-id'));
      const code = currentCodeBlocks[id];
      if (typeof code === 'string') {
        vscode.postMessage({ type: 'insertCode', code });
      }
    } else if (action === 'select-thread') {
      const tid = target.getAttribute('data-thread-id');
      if (tid) vscode.postMessage({ type: 'selectThread', threadId: tid });
    } else if (action === 'remove-attachment') {
      const id = target.getAttribute('data-id');
      if (id) vscode.postMessage({ type: 'removeAttachment', id });
    } else if (action === 'run-prompt-button') {
      const id = target.getAttribute('data-button-id');
      if (id) vscode.postMessage({ type: 'runPromptButton', id });
    } else if (action === 'manage-prompt-buttons') {
      vscode.postMessage({ type: 'managePromptButtons' });
    } else if (
      action === 'login' ||
      action === 'setToken' ||
      action === 'setup' ||
      action === 'quickAction' ||
      action === 'newThread' ||
      action === 'handlePending' ||
      action === 'pickModel'
    ) {
      vscode.postMessage({ type: action });
    }
  });

  transcriptEl.addEventListener('toggle', (e) => {
    const det = e.target;
    if (det instanceof HTMLDetailsElement) {
      const did = det.getAttribute('data-detail-id');
      if (did) {
        if (det.open) {
          openDetails.add(did);
          closedDetails.delete(did);
        } else {
          openDetails.delete(did);
          closedDetails.add(did);
        }
      }
    }
  }, true);

  function renderHeaderAndMeta(payload) {
    const { state, isBusy, effectiveViewMode } = payload;
    const thread = state.thread;
    const title = thread ? (thread.title || thread.threadId) : 'T3 Code (sin hilo)';
    headerTitleEl.textContent = title;

    headerDotEl.className = 'status-dot';
    if (isBusy) headerDotEl.classList.add('status-run');
    else if (thread && thread.status === 'waiting') headerDotEl.classList.add('status-wait');
    else if (thread && thread.status === 'failed') headerDotEl.classList.add('status-fail');
    else if (thread && thread.status === 'completed') headerDotEl.classList.add('status-done');

    for (const btn of segButtons) {
      const active = btn.getAttribute('data-mode') === effectiveViewMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    }

    stopBtn.hidden = !isBusy;
    metaBarEl.innerHTML = payload.metaBarHtml || '';
  }

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg) return;
    if (msg.type === 'focusComposer') {
      composerEl.focus();
      return;
    }
    if (msg.type === 'clearComposer') {
      composerEl.value = '';
      autoResize();
      return;
    }
    if (msg.type === 'setComposerText') {
      composerEl.value = msg.text || '';
      autoResize();
      composerEl.focus();
      return;
    }
    if (msg.type === 'renderedState') {
      const payload = msg.payload;
      const wasNearBottom =
        transcriptEl.scrollHeight - transcriptEl.scrollTop - transcriptEl.clientHeight < 90;
      const prevScroll = transcriptEl.scrollTop;
      const threadChanged = payload.state.activeThreadId !== lastThreadId;
      const modeChanged = payload.effectiveViewMode !== lastViewMode;
      const justSent = Boolean(payload.state.optimisticMessage);
      const isThreadsView = payload.effectiveViewMode === 'threads';

      currentCodeBlocks = payload.codeBlocks || [];
      renderHeaderAndMeta(payload);
      promptBarEl.innerHTML = payload.promptBarHtml || '';
      chipsRowEl.innerHTML = payload.chipsHtml || '';

      transcriptEl.innerHTML = payload.transcriptHtml;
      for (const el of transcriptEl.querySelectorAll('details[data-detail-id]')) {
        const did = el.getAttribute('data-detail-id');
        if (!did) continue;
        if (openDetails.has(did)) {
          el.open = true;
        } else if (closedDetails.has(did)) {
          el.open = false;
        }
      }

      if (isThreadsView) {
        applyThreadFilter();
        if (modeChanged) {
          transcriptEl.scrollTop = 0;
        } else {
          transcriptEl.scrollTop = prevScroll;
        }
      } else if (
        threadChanged ||
        (modeChanged && lastViewMode === 'threads') ||
        justSent ||
        wasNearBottom ||
        (lastBusy && !payload.isBusy)
      ) {
        transcriptEl.scrollTop = transcriptEl.scrollHeight;
      } else {
        transcriptEl.scrollTop = prevScroll;
      }

      lastThreadId = payload.state.activeThreadId;
      lastViewMode = payload.effectiveViewMode;
      lastBusy = payload.isBusy;
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
</script>
</body>
</html>`;
  }
}
