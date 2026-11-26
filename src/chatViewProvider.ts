import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { escapeHtml, renderMarkdown } from './markdown';
import { ACTIVE_STATUSES } from './mcpProtocol';
import { formatAge, splitSelectionContextMessage } from './quickActionsPure';
import type { T3Controller } from './t3Controller';
import type {
  ChatViewStatePayload,
  ExtToWebviewMessage,
  T3ThreadItem,
  WebviewToExtMessage,
} from './types';

function truncateInline(str: string | null | undefined, max: number): string {
  const clean = (str ?? '').replace(/[\r\n\t]+/g, ' ').trim();
  if (clean.length <= max) {
    return clean;
  }
  return clean.slice(0, Math.max(1, max - 1)) + '…';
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

interface RenderedPayload {
  state: ChatViewStatePayload;
  transcriptHtml: string;
  codeBlocks: string[];
  isBusy: boolean;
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
        if (this.controller.getActiveThreadId()) {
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
    const threadId = this.controller.getActiveThreadId();
    if (!threadId) {
      return;
    }
    const state = this.controller.getChatViewState();
    if (!state.connection.configured || !state.connection.authenticated) {
      return;
    }
    const isFast =
      this.controller.isActiveThreadBusy() || state.thread?.status === 'waiting';
    const intervalMs = isFast ? 2000 : 8000;
    this.pollTimer = setInterval(() => {
      if (this.view?.visible && this.controller.getActiveThreadId()) {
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
        if (this.controller.getActiveThreadId()) {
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
      case 'pickModel':
        await this.controller.pickModel(true);
        break;
      case 'toggleView':
        await this.controller.toggleActivityView();
        break;
      case 'refresh':
        await this.controller.refreshThreads(true);
        if (this.controller.getActiveThreadId()) {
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

  private renderTranscript(state: ChatViewStatePayload): RenderedPayload {
    const codeBlocks: string[] = [];
    const isBusy =
      state.awaitingReply ||
      Boolean(state.thread && ACTIVE_STATUSES.has(state.thread.status));

    if (!state.connection.configured || !state.connection.authenticated) {
      const errHtml = state.connection.authError
        ? `<div class="alert-banner alert-warn">${escapeHtml(
            state.connection.authError
          )}</div>`
        : '';
      const html = `
        <div class="empty-hero">
          <div class="hero-icon">✦</div>
          <h3>Conecta con T3 Code</h3>
          <p>Usa tu sesión de T3 Code directamente en esta barra lateral y lanza acciones rápidas sobre el código seleccionado.</p>
          ${errHtml}
          <div class="hero-actions">
            <button type="button" class="btn-primary" data-action="login">Conectar con OAuth 2.1</button>
            <button type="button" class="btn-secondary" data-action="setToken">Pegar Bearer Token</button>
            <button type="button" class="btn-ghost" data-action="setup">Configurar MCP URL</button>
          </div>
        </div>`;
      return { state, transcriptHtml: html, codeBlocks, isBusy: false };
    }

    if (!state.activeThreadId) {
      const recentHtml = state.recentThreads
        .slice(0, 6)
        .map((t) => {
          const proj = state.projects[t.projectId ?? '']?.title ?? 'scratch';
          const age = formatAge(t.updatedAt);
          const badge = statusBadgeInfo(t.status);
          return `
            <button type="button" class="recent-item" data-action="select-thread" data-thread-id="${escapeHtml(
              t.threadId
            )}">
              <div class="recent-top">
                <span class="recent-title">${escapeHtml(
                  truncateInline(t.title || t.threadId, 46)
                )}</span>
                <span class="badge ${badge.cls}">${escapeHtml(badge.label)}</span>
              </div>
              <div class="recent-meta">${escapeHtml(proj)}${
                age ? ` · ${escapeHtml(age)}` : ''
              }</div>
            </button>`;
        })
        .join('');

      const html = `
        <div class="empty-hero">
          <div class="hero-icon">✦</div>
          <h3>Chat lateral T3 Code</h3>
          <p>Escribe abajo para empezar un hilo en el proyecto actual, o elige una acción rápida sobre tu código.</p>
          <div class="hero-actions row">
            <button type="button" class="btn-primary" data-action="quickAction">⚡ Acción rápida</button>
            <button type="button" class="btn-secondary" data-action="newThread">+ Nuevo hilo</button>
          </div>
          ${
            recentHtml
              ? `<div class="recent-section"><div class="section-label">Hilos recientes</div>${recentHtml}</div>`
              : ''
          }
        </div>`;
      return { state, transcriptHtml: html, codeBlocks, isBusy: false };
    }

    const parts: string[] = [];

    if (state.error) {
      parts.push(
        `<div class="alert-banner alert-error">Error cargando hilo: ${escapeHtml(
          state.error
        )}</div>`
      );
    }

    if (state.earlierPosition !== null) {
      parts.push(
        `<div class="dim-note">↑ Mostrando los últimos ${state.items.length} elementos</div>`
      );
    }

    const pendingCount = state.thread?.pendingRequestCount ?? 0;
    if (pendingCount > 0) {
      parts.push(`
        <div class="alert-banner alert-warn pending-banner">
          <span>◉ T3 espera tu respuesta (${pendingCount} pendiente)</span>
          <button type="button" class="btn-small" data-action="handlePending">Responder</button>
        </div>`);
    }

    const items = [...state.items].sort(
      (a, b) => (a.position ?? 0) - (b.position ?? 0)
    );
    const visibleItems = items.filter(
      (it) =>
        it.type === 'user_message' ||
        it.type === 'assistant_message' ||
        state.viewMode === 'activity'
    );

    if (visibleItems.length === 0 && !state.optimisticMessage) {
      parts.push(
        `<div class="dim-note center-note">Chat vacío. Escribe tu primer mensaje abajo o adjunta una selección de código.</div>`
      );
    }

    for (const item of visibleItems) {
      parts.push(this.renderItem(item, state.thread?.model, codeBlocks));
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
      const stLabel = state.thread?.status && ACTIVE_STATUSES.has(state.thread.status)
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
      transcriptHtml: parts.join('\n'),
      codeBlocks,
      isBusy,
    };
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
          const [rawFile, linePart] = att.location.split(/:(\d+)/);
          const lineAttr = linePart ? ` data-line="${escapeHtml(linePart)}"` : '';
          return `
            <details class="context-card" data-detail-id="${escapeHtml(detId)}">
              <summary>
                <span class="ctx-badge">⟨/⟩</span>
                <a href="#" class="file-link ctx-loc" data-action="open-file" data-file="${escapeHtml(
                  rawFile
                )}"${lineAttr}>${escapeHtml(att.location)}</a>
                ${
                  att.language
                    ? `<span class="ctx-lang">${escapeHtml(att.language)}</span>`
                    : ''
                }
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

  private renderItem(
    item: T3ThreadItem,
    threadModel: string | null | undefined,
    codeBlocks: string[]
  ): string {
    const age = formatAge(item.updatedAt);
    if (item.type === 'user_message') {
      return this.renderUserMessage(
        item.itemId,
        item.text ?? '',
        age,
        codeBlocks
      );
    }

    if (item.type === 'assistant_message') {
      const metaParts = [
        threadModel ? truncateInline(threadModel, 26) : '',
        item.status && item.status !== 'completed' ? item.status : '',
        age,
      ].filter(Boolean);
      const truncatedNote = item.textTruncated
        ? `<div class="dim-note">… [texto truncado por longitud]</div>`
        : '';
      return `
        <div class="msg msg-assistant">
          <div class="msg-head">
            <span class="author-tag assistant-tag">✦ T3</span>
            ${
              metaParts.length > 0
                ? `<span class="msg-meta">${escapeHtml(
                    metaParts.join(' · ')
                  )}</span>`
                : ''
            }
          </div>
          <div class="msg-body">${renderMarkdown(
            item.text ?? '',
            codeBlocks
          )}</div>
          ${truncatedNote}
        </div>`;
    }

    // Activity view items (reasoning, command_execution, file_change, checkpoint...)
    if (item.type === 'checkpoint') {
      return `<div class="activity-pill">◆ checkpoint${
        age ? ` · ${escapeHtml(age)}` : ''
      }</div>`;
    }

    const title =
      item.type === 'reasoning'
        ? 'Razonamiento'
        : truncateInline(item.title || item.type, 46);
    const icon = item.type === 'reasoning' ? '◌' : '⚙';
    const st = item.status ? ` [${item.status}]` : '';
    const textPreview = (item.text ?? '').slice(0, 4000);
    return `
      <details class="activity-card" data-detail-id="${escapeHtml(item.itemId)}">
        <summary>
          <span>${icon} ${escapeHtml(title)}${escapeHtml(st)}</span>
          ${age ? `<span class="msg-meta">${escapeHtml(age)}</span>` : ''}
        </summary>
        ${
          textPreview
            ? `<pre class="activity-pre">${escapeHtml(textPreview)}</pre>`
            : '<div class="dim-note">Sin salida adicional</div>'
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
  }
  button:focus-visible, textarea:focus-visible, a:focus-visible {
    outline: 1px solid var(--vscode-focusBorder);
    outline-offset: 1px;
  }

  /* Header */
  .topbar {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 8px var(--t3-pad) 6px;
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
    padding: 4px 7px;
    border-radius: 6px;
    text-align: left;
    background: var(--vscode-input-background);
    border: 1px solid var(--vscode-input-border, transparent);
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
  .status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--vscode-descriptionForeground);
  }
  .status-dot.status-run { background: var(--vscode-charts-purple, #cba6f7); animation: pulse 1.2s infinite ease-in-out; }
  .status-dot.status-wait { background: var(--vscode-editorWarning-foreground); }
  .status-dot.status-done { background: var(--vscode-testing-iconPassed, #a6e3a1); }
  .status-dot.status-fail { background: var(--vscode-editorError-foreground); }

  .icon-btn {
    padding: 4px 6px;
    border-radius: 5px;
    font-size: 12px;
    color: var(--vscode-icon-foreground);
    flex-shrink: 0;
  }
  .icon-btn:hover {
    background: var(--vscode-toolbar-hoverBackground);
  }
  .pill-btn {
    padding: 3px 7px;
    border-radius: 999px;
    font-size: 11px;
    border: 1px solid var(--vscode-panel-border);
    color: var(--vscode-descriptionForeground);
    flex-shrink: 0;
  }
  .pill-btn.active {
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
    border-color: transparent;
  }

  /* Meta strip */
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
  }
  .meta-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 1px 6px;
    border-radius: 4px;
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
    max-width: 170px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 1px 6px;
    border-radius: 4px;
    border: 1px solid var(--vscode-panel-border);
    color: var(--vscode-foreground);
    font-size: 11px;
  }
  .meta-btn:hover {
    background: var(--vscode-list-hoverBackground);
  }

  /* Transcript */
  .transcript {
    flex: 1;
    overflow-y: auto;
    padding: 10px var(--t3-pad) 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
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
    width: 36px;
    height: 36px;
    border-radius: 10px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 18px;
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
  .hero-actions.row {
    flex-direction: row;
    justify-content: center;
    flex-wrap: wrap;
    max-width: 100%;
  }
  .btn-primary {
    padding: 6px 12px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 500;
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
  }
  .btn-primary:hover { background: var(--vscode-button-hoverBackground); }
  .btn-secondary {
    padding: 6px 12px;
    border-radius: 6px;
    font-size: 12px;
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
  }
  .btn-secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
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
  }

  .recent-section {
    width: 100%;
    text-align: left;
    margin-top: 8px;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .section-label {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--vscode-descriptionForeground);
    margin-bottom: 2px;
  }
  .recent-item {
    width: 100%;
    text-align: left;
    padding: 7px 9px;
    border-radius: 6px;
    background: var(--vscode-input-background);
    border: 1px solid var(--vscode-panel-border);
  }
  .recent-item:hover {
    background: var(--vscode-list-hoverBackground);
  }
  .recent-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .recent-title {
    font-size: 12px;
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .recent-meta {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    margin-top: 2px;
  }

  .badge {
    font-size: 10px;
    padding: 1px 5px;
    border-radius: 999px;
    flex-shrink: 0;
  }
  .badge.status-run { background: rgba(203,166,247,0.2); color: var(--vscode-charts-purple, #cba6f7); }
  .badge.status-wait { background: rgba(250,179,135,0.2); color: var(--vscode-editorWarning-foreground); }
  .badge.status-done { background: rgba(166,227,161,0.18); color: var(--vscode-testing-iconPassed, #a6e3a1); }
  .badge.status-fail { background: rgba(243,139,168,0.2); color: var(--vscode-editorError-foreground); }
  .badge.status-idle { background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }

  /* Messages */
  .msg {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .msg-user {
    background: var(--vscode-input-background);
    border: 1px solid var(--vscode-panel-border);
    border-radius: var(--t3-radius);
    padding: 8px 10px;
  }
  .msg-assistant {
    padding: 4px 2px;
  }
  .msg-head {
    display: flex;
    align-items: center;
    gap: 7px;
  }
  .author-tag {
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

  /* Context cards inside user prompts */
  .context-card {
    margin-top: 4px;
    border: 1px solid var(--vscode-panel-border);
    border-radius: 6px;
    background: var(--vscode-sideBar-background);
    padding: 4px 7px;
  }
  .context-card summary {
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
    list-style: none;
  }
  .context-card summary::-webkit-details-marker { display: none; }
  .ctx-badge {
    font-family: var(--vscode-editor-font-family);
    color: var(--vscode-textLink-foreground);
    font-weight: 600;
  }
  .ctx-loc {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ctx-lang {
    margin-left: auto;
    font-size: 10px;
    color: var(--vscode-descriptionForeground);
  }
  .nested-code { margin-top: 6px; }

  /* Activity items */
  .activity-card {
    border: 1px solid var(--vscode-panel-border);
    border-radius: 6px;
    padding: 5px 8px;
    font-size: 12px;
    background: var(--vscode-input-background);
  }
  .activity-card summary {
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .activity-pre {
    margin: 6px 0 0;
    padding: 6px;
    max-height: 220px;
    overflow: auto;
    font-family: var(--vscode-editor-font-family);
    font-size: 11px;
    background: var(--vscode-textCodeBlock-background);
    border-radius: 4px;
    white-space: pre-wrap;
  }
  .activity-pill {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    padding: 2px 6px;
  }

  .alert-banner {
    padding: 7px 9px;
    border-radius: 6px;
    font-size: 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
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

  /* Bottom Composer (Copilot Chat style) */
  .composer-wrap {
    padding: 8px var(--t3-pad) 10px;
    border-top: 1px solid var(--vscode-panel-border);
    background: var(--vscode-sideBar-background);
    flex-shrink: 0;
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
  .attach-chip span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chip-remove {
    font-weight: bold;
    opacity: 0.8;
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
    padding: 4px 8px;
    border-radius: 5px;
    font-size: 11px;
    background: var(--vscode-inputValidation-errorBackground);
    color: var(--vscode-errorForeground);
    border: 1px solid var(--vscode-inputValidation-errorBorder);
  }
  .send-btn {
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
        <span>▾</span>
      </button>
      <button type="button" class="icon-btn" id="newThreadBtn" title="Nuevo hilo">+</button>
      <button type="button" class="icon-btn" id="quickActionBtn" title="Acción rápida T3">⚡</button>
      <button type="button" class="pill-btn" id="toggleViewBtn" title="Alternar Chat / Actividad">Chat</button>
      <button type="button" class="icon-btn" id="refreshBtn" title="Recargar">↻</button>
    </div>

    <div class="metabar" id="metaBar"></div>

    <div class="transcript" id="transcript"></div>

    <div class="composer-wrap">
      <div class="chips-row" id="chipsRow"></div>
      <div class="composer-box">
        <textarea id="composer" rows="1" placeholder="Pregunta a T3 Code o pide cambios… (Enter envía, Shift+Enter salto)"></textarea>
        <div class="composer-toolbar">
          <div class="toolbar-left">
            <button type="button" class="tool-chip" id="attachBtn" title="Adjuntar selección o archivo actual">+ Selección</button>
            <button type="button" class="tool-chip" id="composerQuickBtn" title="Menú Acción rápida T3">⚡ Acción</button>
          </div>
          <div class="toolbar-right">
            <button type="button" class="stop-btn" id="stopBtn" hidden>■ Detener</button>
            <button type="button" class="send-btn" id="sendBtn">Enviar</button>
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
  const chipsRowEl = document.getElementById('chipsRow');
  const headerDotEl = document.getElementById('headerDot');
  const headerTitleEl = document.getElementById('headerTitle');
  const toggleViewBtn = document.getElementById('toggleViewBtn');
  const stopBtn = document.getElementById('stopBtn');
  const sendBtn = document.getElementById('sendBtn');
  const composerEl = document.getElementById('composer');

  let currentCodeBlocks = [];
  let lastThreadId = null;
  let lastBusy = false;
  const openDetails = new Set();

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

  composerEl.addEventListener('input', autoResize);
  composerEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submitComposer();
    }
  });

  document.getElementById('threadPickerBtn').addEventListener('click', () => vscode.postMessage({ type: 'pickThread' }));
  document.getElementById('newThreadBtn').addEventListener('click', () => vscode.postMessage({ type: 'newThread' }));
  document.getElementById('quickActionBtn').addEventListener('click', () => vscode.postMessage({ type: 'quickAction' }));
  document.getElementById('composerQuickBtn').addEventListener('click', () => vscode.postMessage({ type: 'quickAction' }));
  document.getElementById('attachBtn').addEventListener('click', () => vscode.postMessage({ type: 'attachSelection' }));
  document.getElementById('refreshBtn').addEventListener('click', () => vscode.postMessage({ type: 'refresh' }));
  toggleViewBtn.addEventListener('click', () => vscode.postMessage({ type: 'toggleView' }));
  stopBtn.addEventListener('click', () => vscode.postMessage({ type: 'interrupt' }));
  sendBtn.addEventListener('click', submitComposer);

  document.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target.closest('[data-action]') : null;
    if (!target) return;
    const action = target.getAttribute('data-action');
    if (action === 'open-file') {
      e.preventDefault();
      const file = target.getAttribute('data-file');
      const lineRaw = target.getAttribute('data-line');
      if (file) {
        vscode.postMessage({
          type: 'openFile',
          file,
          line: lineRaw ? parseInt(lineRaw, 10) : undefined,
        });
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
        target.textContent = 'Copiado ✓';
        setTimeout(() => { target.textContent = prev; }, 1400);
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
        if (det.open) openDetails.add(did);
        else openDetails.delete(did);
      }
    }
  }, true);

  function renderHeaderAndMeta(payload) {
    const { state, isBusy } = payload;
    const thread = state.thread;
    const title = thread ? (thread.title || thread.threadId) : 'T3 Code (sin hilo)';
    headerTitleEl.textContent = title;

    headerDotEl.className = 'status-dot';
    if (isBusy) headerDotEl.classList.add('status-run');
    else if (thread && thread.status === 'waiting') headerDotEl.classList.add('status-wait');
    else if (thread && thread.status === 'failed') headerDotEl.classList.add('status-fail');
    else if (thread && thread.status === 'completed') headerDotEl.classList.add('status-done');

    const isAct = state.viewMode === 'activity';
    toggleViewBtn.textContent = isAct ? 'Actividad' : 'Chat';
    toggleViewBtn.classList.toggle('active', isAct);

    stopBtn.hidden = !isBusy;

    // Meta bar
    metaBarEl.textContent = '';
    if (!state.connection.configured || !state.connection.authenticated) {
      const span = document.createElement('span');
      span.textContent = 'Sin conexión MCP';
      metaBarEl.appendChild(span);
      return;
    }

    if (thread) {
      const proj = state.projects[thread.projectId || '']?.title || 'scratch';
      const projSpan = document.createElement('span');
      projSpan.className = 'meta-chip';
      projSpan.textContent = proj;
      metaBarEl.appendChild(projSpan);

      if (thread.branch) {
        const br = document.createElement('span');
        br.textContent = ' ' + thread.branch;
        metaBarEl.appendChild(br);
      }
    }

    const modelBtn = document.createElement('button');
    modelBtn.type = 'button';
    modelBtn.className = 'meta-btn';
    modelBtn.setAttribute('data-action', 'pickModel');
    const modelName = thread?.model || state.defaultModel?.model || 'Auto';
    modelBtn.textContent = '✦ ' + modelName;
    modelBtn.title = 'Cambiar modelo';
    metaBarEl.appendChild(modelBtn);
  }

  function renderChips(attachments) {
    chipsRowEl.textContent = '';
    for (const att of attachments || []) {
      const chip = document.createElement('span');
      chip.className = 'attach-chip';
      const lbl = document.createElement('span');
      lbl.textContent = '⟨/⟩ ' + att.label;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip-remove';
      btn.textContent = '×';
      btn.title = 'Quitar adjunto';
      btn.setAttribute('data-action', 'remove-attachment');
      btn.setAttribute('data-id', att.id);
      chip.appendChild(lbl);
      chip.appendChild(btn);
      chipsRowEl.appendChild(chip);
    }
  }

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg) return;
    if (msg.type === 'focusComposer') {
      composerEl.focus();
      return;
    }
    if (msg.type === 'renderedState') {
      const payload = msg.payload;
      const wasNearBottom =
        transcriptEl.scrollHeight - transcriptEl.scrollTop - transcriptEl.clientHeight < 90;
      const prevScroll = transcriptEl.scrollTop;
      const threadChanged = payload.state.activeThreadId !== lastThreadId;
      const justSent = Boolean(payload.state.optimisticMessage);

      currentCodeBlocks = payload.codeBlocks || [];
      renderHeaderAndMeta(payload);
      renderChips(payload.state.attachments);

      transcriptEl.innerHTML = payload.transcriptHtml;
      for (const el of transcriptEl.querySelectorAll('details[data-detail-id]')) {
        const did = el.getAttribute('data-detail-id');
        if (did && openDetails.has(did)) {
          el.open = true;
        }
      }

      if (threadChanged || justSent || wasNearBottom || (lastBusy && !payload.isBusy)) {
        transcriptEl.scrollTop = transcriptEl.scrollHeight;
      } else {
        transcriptEl.scrollTop = prevScroll;
      }

      lastThreadId = payload.state.activeThreadId;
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
