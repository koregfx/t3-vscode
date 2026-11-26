import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { McpAuthError, McpClient } from './mcpClient';
import {
  ACTIVE_STATUSES,
  isProviderEnabled,
  matchWorkspaceProject,
  resolveModelSelection,
} from './mcpProtocol';
import {
  captureEditorContext,
  captureFromTextEditor,
  getConfiguredQuickActions,
} from './quickActions';
import {
  buildQuickActionMessage,
  formatAge,
  formatMultipleAttachmentsMessage,
  formatSelectionLocation,
  formatSelectionMessage,
} from './quickActionsPure';
import type {
  ChatViewStatePayload,
  ComposerAttachment,
  ConnectionStatus,
  QuickActionDef,
  SelectionContext,
  T3Capabilities,
  T3ModelSelection,
  T3Project,
  T3ThreadItem,
  T3ThreadReadResult,
  T3ThreadSummary,
} from './types';

const KEY_ACTIVE_THREAD = 't3Code.activeThreadId';
const KEY_DEFAULT_MODEL = 't3Code.defaultModel';

function sanitizeInline(text: string | null | undefined): string {
  if (!text) {
    return '';
  }
  return text.replace(/[\r\n\t]+/g, ' ').trim();
}

function truncateText(text: string, maxChars: number): string {
  const s = sanitizeInline(text);
  if (s.length <= maxChars) {
    return s;
  }
  return s.slice(0, Math.max(1, maxChars - 1)) + '…';
}

function statusCodicon(status: string): string {
  if (ACTIVE_STATUSES.has(status)) {
    return '$(sync~spin)';
  }
  switch (status) {
    case 'waiting':
      return '$(warning)';
    case 'completed':
      return '$(check)';
    case 'failed':
      return '$(error)';
    case 'interrupted':
    case 'cancelled':
      return '$(circle-slash)';
    default:
      return '$(circle-outline)';
  }
}

export class T3Controller implements vscode.Disposable {
  private readonly context: vscode.ExtensionContext;
  readonly mcp: McpClient;
  private readonly statusBar: vscode.StatusBarItem;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly stateListeners = new Set<() => void>();

  private connection: ConnectionStatus = {
    configured: false,
    authenticated: false,
    authMode: 'none',
    source: 'none',
    url: null,
    expired: false,
    hasRefreshToken: false,
    authError: null,
  };

  private projects = new Map<string, T3Project>();
  private threads: T3ThreadSummary[] = [];
  private capabilities: T3Capabilities | null = null;
  private prevStatuses = new Map<string, string>();
  private activeThreadId: string | null = null;
  private defaultModel: T3ModelSelection | null = null;
  private viewMode: 'messages' | 'activity' = 'messages';
  private attachments: ComposerAttachment[] = [];

  private lastEditorContext: SelectionContext | null = null;
  private lastVisibleEditor: vscode.TextEditor | undefined;

  private activeThreadDetail: T3ThreadReadResult | null = null;
  private optimisticMessage: { text: string; sentAt: number; prevCount: number } | null =
    null;
  private awaitingReply = false;
  private awaitingUntil = 0;
  private lastViewerError: string | null = null;

  private pollTimer: NodeJS.Timeout | undefined;
  private listRefreshInFlight = false;
  private viewerRefreshInFlight = false;
  private disposed = false;

  constructor(context: vscode.ExtensionContext, mcp: McpClient) {
    this.context = context;
    this.mcp = mcp;

    this.activeThreadId =
      context.globalState.get<string | null>(KEY_ACTIVE_THREAD) ?? null;
    this.defaultModel =
      context.globalState.get<T3ModelSelection | null>(KEY_DEFAULT_MODEL) ?? null;

    this.statusBar = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Right,
      100
    );
    this.statusBar.show();
    this.disposables.push(this.statusBar);

    this.trackEditor(vscode.window.activeTextEditor);
    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor((ed) => this.trackEditor(ed)),
      vscode.window.onDidChangeTextEditorSelection((ev) =>
        this.trackEditor(ev.textEditor)
      ),
      vscode.workspace.onDidChangeConfiguration((ev) => {
        if (
          ev.affectsConfiguration('t3Code.pollIntervalMs') ||
          ev.affectsConfiguration('t3Code.mcpUrl') ||
          ev.affectsConfiguration('t3Code.importNeovimAuth')
        ) {
          void this.initialize();
        }
      })
    );

    this.updateStatusBar();
  }

  private trackEditor(editor: vscode.TextEditor | undefined): void {
    const captured = captureFromTextEditor(editor);
    if (captured) {
      this.lastEditorContext = captured;
      this.lastVisibleEditor = editor;
    }
  }

  onDidChangeState(listener: () => void): vscode.Disposable {
    this.stateListeners.add(listener);
    return new vscode.Disposable(() => {
      this.stateListeners.delete(listener);
    });
  }

  private notifyStateChanged(): void {
    for (const listener of this.stateListeners) {
      try {
        listener();
      } catch {
        // Isolate view listener errors
      }
    }
  }

  async initialize(): Promise<void> {
    this.connection = await this.mcp.getStatus();
    this.updateStatusBar();
    this.notifyStateChanged();

    if (this.connection.configured && this.connection.authenticated) {
      await this.refreshThreads(true);
      this.startPollTimer();
      if (this.activeThreadId) {
        void this.refreshActiveThread(true);
      }
    } else {
      this.stopPollTimer();
    }
  }

  private startPollTimer(): void {
    this.stopPollTimer();
    const cfg = vscode.workspace.getConfiguration('t3Code');
    const rawInterval = cfg.get<number>('pollIntervalMs', 15000);
    const interval = Math.max(5000, Number.isFinite(rawInterval) ? rawInterval : 15000);
    this.pollTimer = setInterval(() => {
      if (!this.disposed && this.connection.configured && this.connection.authenticated) {
        void this.refreshThreads(true);
      }
    }, interval);
  }

  private stopPollTimer(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopPollTimer();
    for (const d of this.disposables) {
      d.dispose();
    }
    this.stateListeners.clear();
  }

  getActiveThreadId(): string | null {
    return this.activeThreadId;
  }

  getViewMode(): 'messages' | 'activity' {
    return this.viewMode;
  }

  isActiveThreadBusy(): boolean {
    if (this.awaitingReply) {
      return true;
    }
    const st = this.activeThreadDetail?.thread?.status;
    return Boolean(st && ACTIVE_STATUSES.has(st));
  }

  getChatViewState(): ChatViewStatePayload {
    const activeSummary = this.threads.find(
      (t) => t.threadId === this.activeThreadId
    );
    const thread =
      this.activeThreadDetail?.thread ?? activeSummary ?? null;
    const items: T3ThreadItem[] = this.activeThreadDetail?.items ?? [];
    const projObj: Record<string, T3Project> = {};
    for (const [k, v] of this.projects.entries()) {
      projObj[k] = v;
    }

    return {
      connection: this.connection,
      activeThreadId: this.activeThreadId,
      viewMode: this.viewMode,
      thread,
      items,
      earlierPosition: this.activeThreadDetail?.earlierPosition ?? null,
      recentThreads: this.sortThreadsForWorkspace(this.threads).slice(0, 8),
      projects: projObj,
      attachments: [...this.attachments],
      optimisticMessage: this.optimisticMessage
        ? {
            text: this.optimisticMessage.text,
            sentAt: this.optimisticMessage.sentAt,
          }
        : null,
      awaitingReply: this.awaitingReply,
      defaultModel: this.defaultModel,
      error: this.lastViewerError,
    };
  }

  private getWorkspacePaths(): string[] {
    return (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  }

  private sortThreadsForWorkspace(list: T3ThreadSummary[]): T3ThreadSummary[] {
    const wsProject = matchWorkspaceProject(
      this.getWorkspacePaths(),
      Array.from(this.projects.values())
    );
    if (!wsProject) {
      return [...list];
    }
    return [...list].sort((a, b) => {
      const aMatch = a.projectId === wsProject.id ? 1 : 0;
      const bMatch = b.projectId === wsProject.id ? 1 : 0;
      if (aMatch !== bMatch) {
        return bMatch - aMatch;
      }
      return 0;
    });
  }

  private projectNameFor(projectId?: string | null): string {
    if (!projectId) {
      return 'scratch';
    }
    const proj = this.projects.get(projectId);
    if (proj?.title) {
      return sanitizeInline(proj.title);
    }
    return projectId.slice(0, 8);
  }

  private findThreadTitle(threadId: string): string {
    const found = this.threads.find((t) => t.threadId === threadId);
    if (found?.title) {
      return sanitizeInline(found.title);
    }
    if (
      this.activeThreadDetail?.thread?.threadId === threadId &&
      this.activeThreadDetail.thread.title
    ) {
      return sanitizeInline(this.activeThreadDetail.thread.title);
    }
    return threadId.slice(0, 8);
  }

  private updateStatusBar(): void {
    if (!this.connection.configured || !this.connection.authenticated) {
      this.statusBar.text = '$(plug) T3 (conectar)';
      this.statusBar.tooltip = this.connection.authError
        ? `T3 Code: ${this.connection.authError}`
        : 'T3 Code: Haz clic para conectar con MCP';
      this.statusBar.command = 't3Code.setup';
      this.statusBar.backgroundColor = new vscode.ThemeColor(
        'statusBarItem.warningBackground'
      );
      return;
    }

    let running = 0;
    let waiting = 0;
    let failed = 0;
    for (const t of this.threads) {
      if (ACTIVE_STATUSES.has(t.status)) {
        running += 1;
      } else if (t.status === 'waiting') {
        waiting += 1;
      } else if (t.status === 'failed') {
        failed += 1;
      }
    }

    if (failed > 0) {
      this.statusBar.text = `$(error) T3: ${failed} fail`;
      this.statusBar.backgroundColor = new vscode.ThemeColor(
        'statusBarItem.errorBackground'
      );
    } else if (waiting > 0) {
      this.statusBar.text = `$(warning) T3: ${waiting} wait`;
      this.statusBar.backgroundColor = new vscode.ThemeColor(
        'statusBarItem.warningBackground'
      );
    } else if (running > 0) {
      this.statusBar.text = `$(sync~spin) T3: ${running} run`;
      this.statusBar.backgroundColor = undefined;
    } else {
      this.statusBar.text = '$(comment-discussion) T3';
      this.statusBar.backgroundColor = undefined;
    }

    this.statusBar.command = 't3Code.focusChat';
    this.statusBar.tooltip = [
      `T3 Code conectado (${this.connection.authMode}, origen: ${this.connection.source})`,
      `Hilos: ${this.threads.length} (${running} run · ${waiting} wait · ${failed} fail)`,
      'Clic para abrir el chat lateral',
    ].join('\n');
  }

  private handleTransitions(newThreads: T3ThreadSummary[]): void {
    for (const t of newThreads) {
      const prev = this.prevStatuses.get(t.threadId);
      if (prev && prev !== t.status && ACTIVE_STATUSES.has(prev)) {
        const title = truncateText(t.title || t.threadId, 48);
        if (t.status === 'completed') {
          void vscode.window
            .showInformationMessage(`T3 completado: ${title}`, 'Abrir chat')
            .then((choice) => {
              if (choice === 'Abrir chat') {
                void this.openThread(t.threadId, true);
              }
            });
        } else if (t.status === 'waiting') {
          void vscode.window
            .showWarningMessage(
              `T3 espera tu respuesta: ${title}`,
              'Abrir chat'
            )
            .then((choice) => {
              if (choice === 'Abrir chat') {
                void this.openThread(t.threadId, true);
              }
            });
        } else if (t.status === 'failed') {
          void vscode.window
            .showErrorMessage(`T3 falló: ${title}`, 'Abrir chat')
            .then((choice) => {
              if (choice === 'Abrir chat') {
                void this.openThread(t.threadId, true);
              }
            });
        }
      }
      this.prevStatuses.set(t.threadId, t.status);
    }
  }

  private async fetchProjects(): Promise<void> {
    try {
      const res = await this.mcp.callTool<{ projects?: T3Project[] }>(
        't3_project_list',
        { limit: 50 }
      );
      if (res && Array.isArray(res.projects)) {
        const map = new Map<string, T3Project>();
        for (const p of res.projects) {
          if (p.id) {
            map.set(p.id, p);
          }
        }
        this.projects = map;
      }
    } catch {
      // Keep cached projects on transient errors
    }
  }

  private async fetchCapabilities(force = false): Promise<T3Capabilities | null> {
    if (!force && this.capabilities) {
      return this.capabilities;
    }
    const res = await this.mcp.callTool<T3Capabilities>(
      'orchestrator_capabilities',
      {}
    );
    if (res && Array.isArray(res.providers)) {
      this.capabilities = res;
    }
    return this.capabilities;
  }

  async refreshThreads(silent = false): Promise<T3ThreadSummary[]> {
    if (this.listRefreshInFlight) {
      return this.threads;
    }
    this.listRefreshInFlight = true;
    try {
      if (this.projects.size === 0) {
        await this.fetchProjects();
      }
      const res = await this.mcp.callTool<{ threads?: T3ThreadSummary[] }>(
        't3_thread_list',
        { allProjects: true, limit: 35 }
      );
      this.connection = await this.mcp.getStatus();
      const threads = Array.isArray(res?.threads) ? res.threads : [];
      this.handleTransitions(threads);
      this.threads = threads;
      this.updateStatusBar();
      this.notifyStateChanged();
      if (!silent) {
        const running = threads.filter((t) => ACTIVE_STATUSES.has(t.status)).length;
        const waiting = threads.filter((t) => t.status === 'waiting').length;
        const failed = threads.filter((t) => t.status === 'failed').length;
        void vscode.window.showInformationMessage(
          `T3 actualizado: ${threads.length} chats (${running} run, ${waiting} wait, ${failed} fail)`
        );
      }
      return threads;
    } catch (err) {
      if (err instanceof McpAuthError) {
        this.connection = await this.mcp.getStatus();
        this.updateStatusBar();
        this.notifyStateChanged();
      }
      if (!silent) {
        void vscode.window.showErrorMessage(
          `Error actualizando T3: ${err instanceof Error ? err.message : String(err)}`
        );
      }
      return this.threads;
    } finally {
      this.listRefreshInFlight = false;
    }
  }

  private isOptimisticPresent(items: T3ThreadItem[]): boolean {
    if (!this.optimisticMessage) {
      return false;
    }
    if (items.length > this.optimisticMessage.prevCount) {
      for (let i = items.length - 1; i >= 0; i--) {
        if (
          items[i].type === 'user_message' &&
          items[i].text === this.optimisticMessage.text
        ) {
          return true;
        }
      }
    }
    return false;
  }

  async refreshActiveThread(silent = true): Promise<void> {
    const threadId = this.activeThreadId;
    if (!threadId || this.viewerRefreshInFlight) {
      return;
    }
    this.viewerRefreshInFlight = true;
    try {
      const data = await this.mcp.callTool<T3ThreadReadResult>(
        't3_thread_read',
        {
          threadId,
          view: this.viewMode,
          limit: 50,
          maxCharsPerItem: 20000,
        }
      );
      if (this.activeThreadId !== threadId) {
        return;
      }
      this.lastViewerError = null;
      this.activeThreadDetail = data;
      const items = Array.isArray(data?.items) ? data.items : [];
      if (this.optimisticMessage && this.isOptimisticPresent(items)) {
        this.optimisticMessage = null;
      }

      if (this.awaitingReply) {
        const status = data?.thread?.status;
        if (
          status === 'failed' ||
          status === 'waiting' ||
          Date.now() >= this.awaitingUntil
        ) {
          this.awaitingReply = false;
        } else if (status && !ACTIVE_STATUSES.has(status)) {
          const lastItem = items[items.length - 1];
          if (
            lastItem &&
            lastItem.type === 'assistant_message' &&
            !this.optimisticMessage
          ) {
            this.awaitingReply = false;
          }
        }
      }

      this.connection = await this.mcp.getStatus();
      this.updateStatusBar();
      this.notifyStateChanged();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastViewerError = msg;
      if (err instanceof McpAuthError) {
        this.connection = await this.mcp.getStatus();
        this.updateStatusBar();
      }
      this.notifyStateChanged();
      if (!silent) {
        void vscode.window.showErrorMessage(`Error cargando hilo T3: ${msg}`);
      }
    } finally {
      this.viewerRefreshInFlight = false;
    }
  }

  async focusChat(): Promise<void> {
    await vscode.commands.executeCommand('t3Code.chatView.focus');
    this.notifyStateChanged();
  }

  async openThread(threadId: string, focusSidebar = true): Promise<void> {
    if (!threadId) {
      return;
    }
    const switching = this.activeThreadId !== threadId;
    this.activeThreadId = threadId;
    await this.context.globalState.update(KEY_ACTIVE_THREAD, threadId);

    if (switching) {
      this.activeThreadDetail = null;
      this.optimisticMessage = null;
      this.awaitingReply = false;
      this.lastViewerError = null;
    }

    if (focusSidebar) {
      await this.focusChat();
    } else {
      this.notifyStateChanged();
    }

    await this.refreshActiveThread(true);
  }

  async toggleActivityView(): Promise<void> {
    this.viewMode = this.viewMode === 'messages' ? 'activity' : 'messages';
    this.notifyStateChanged();
    if (this.activeThreadId) {
      await this.refreshActiveThread(true);
    }
  }

  private async ensureConnectedOrPrompt(): Promise<boolean> {
    this.connection = await this.mcp.getStatus();
    if (this.connection.configured && this.connection.authenticated) {
      return true;
    }
    const action = await vscode.window.showWarningMessage(
      'T3 Code no está conectado aún. Configura la conexión para continuar.',
      'Conectar ahora'
    );
    if (action === 'Conectar ahora') {
      await this.setupWizard();
      this.connection = await this.mcp.getStatus();
      return this.connection.configured && this.connection.authenticated;
    }
    return false;
  }

  async dispatchMessage(
    threadId: string,
    message: string,
    opts?: { focusChat?: boolean }
  ): Promise<boolean> {
    if (!threadId || !message.trim()) {
      return false;
    }
    const prevCount =
      this.activeThreadId === threadId
        ? this.activeThreadDetail?.items?.length ?? 0
        : 0;
    const switching = this.activeThreadId !== threadId;
    this.activeThreadId = threadId;
    await this.context.globalState.update(KEY_ACTIVE_THREAD, threadId);

    if (switching) {
      this.activeThreadDetail = null;
    }
    this.optimisticMessage = {
      text: message,
      sentAt: Date.now(),
      prevCount,
    };
    this.awaitingReply = true;
    this.awaitingUntil = Date.now() + 180000;
    this.lastViewerError = null;

    if (opts?.focusChat !== false) {
      await this.focusChat();
    } else {
      this.notifyStateChanged();
    }

    try {
      await this.mcp.callTool('t3_thread_send', {
        threadId,
        message,
        mode: 'auto',
      });
      setTimeout(() => {
        if (!this.disposed && this.activeThreadId === threadId) {
          void this.refreshActiveThread(true);
          void this.refreshThreads(true);
        }
      }, 450);
      return true;
    } catch (err) {
      this.optimisticMessage = null;
      this.awaitingReply = false;
      this.notifyStateChanged();
      void vscode.window.showErrorMessage(
        `Error enviando mensaje a T3: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return false;
    }
  }

  private async pickTargetProject(): Promise<{
    projectId: string | null;
    useScratch: boolean;
  } | null> {
    if (this.projects.size === 0) {
      await this.fetchProjects();
    }
    const projectList = Array.from(this.projects.values());
    const matched = matchWorkspaceProject(this.getWorkspacePaths(), projectList);
    if (matched) {
      return { projectId: matched.id, useScratch: false };
    }
    if (projectList.length === 0) {
      return { projectId: null, useScratch: true };
    }

    type ProjItem = vscode.QuickPickItem & {
      projectId: string | null;
      useScratch: boolean;
    };
    const items: ProjItem[] = [
      {
        label: '$(file) Scratch (sin proyecto)',
        description: 'Carpeta temporal independiente',
        projectId: null,
        useScratch: true,
      },
      ...projectList.map((p) => ({
        label: `$(folder) ${sanitizeInline(p.title || p.id)}`,
        description: sanitizeInline(p.workspaceRoot || ''),
        projectId: p.id,
        useScratch: false,
      })),
    ];

    const picked = await vscode.window.showQuickPick(items, {
      title: 'Proyecto T3 para el nuevo hilo',
      placeHolder: 'Elige el proyecto donde abrir el hilo…',
      matchOnDescription: true,
    });
    if (!picked) {
      return null;
    }
    return { projectId: picked.projectId, useScratch: picked.useScratch };
  }

  private async launchThreadRequest(
    projectId: string | null,
    useScratch: boolean,
    title: string,
    message: string
  ): Promise<boolean> {
    const project = projectId ? this.projects.get(projectId) ?? null : null;
    let caps = this.capabilities;
    const preliminary = resolveModelSelection({
      defaultModel: this.defaultModel,
      project,
      threads: this.threads,
      capabilities: caps,
    });
    let modelSelection = preliminary;
    if (!modelSelection) {
      try {
        caps = await this.fetchCapabilities(false);
        modelSelection = resolveModelSelection({
          defaultModel: this.defaultModel,
          project,
          threads: this.threads,
          capabilities: caps,
        });
      } catch {
        // Let server use default if capabilities fail
      }
    }

    const args: Record<string, unknown> = { title, message };
    if (useScratch || !projectId) {
      args.scratch = true;
    } else {
      args.projectId = projectId;
    }
    if (modelSelection) {
      args.modelSelection = modelSelection;
    }

    try {
      const data = await this.mcp.callTool<{
        threadId?: string;
        thread?: { threadId?: string };
      }>('t3_thread_launch', args);
      const newId = data?.threadId || data?.thread?.threadId || null;
      if (newId) {
        this.activeThreadId = newId;
        await this.context.globalState.update(KEY_ACTIVE_THREAD, newId);
        this.activeThreadDetail = null;
        this.optimisticMessage = {
          text: message,
          sentAt: Date.now(),
          prevCount: 0,
        };
        this.awaitingReply = true;
        this.awaitingUntil = Date.now() + 180000;
        await this.focusChat();
        await this.refreshActiveThread(true);
        void this.refreshThreads(true);
        return true;
      }
      void vscode.window.showInformationMessage('Hilo creado en T3 Code.');
      void this.refreshThreads(true);
      return true;
    } catch (err) {
      void vscode.window.showErrorMessage(
        `Error creando hilo T3: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return false;
    }
  }

  async createNewThread(
    selectionCtx?: SelectionContext | null,
    autoTitle?: string,
    autoMessage?: string
  ): Promise<boolean> {
    if (!(await this.ensureConnectedOrPrompt())) {
      return false;
    }

    const target = await this.pickTargetProject();
    if (!target) {
      return false;
    }

    let finalTitle = autoTitle?.trim() ?? '';
    let finalMessage = autoMessage?.trim() ?? '';

    if (!finalTitle) {
      const defaultTitle = selectionCtx
        ? `Revisión ${selectionCtx.relativePath}`
        : '';
      const inputTitle = await vscode.window.showInputBox({
        title: 'Nuevo hilo T3 Code',
        prompt: 'Título del nuevo chat (opcional si adjuntas código)',
        value: defaultTitle,
        placeHolder: 'Ej: Refactor auth middleware',
      });
      if (inputTitle === undefined) {
        return false;
      }
      finalTitle =
        inputTitle.trim() ||
        (selectionCtx
          ? `Revisión ${selectionCtx.relativePath}`
          : 'Nuevo chat desde VS Code');
    }

    if (!finalMessage) {
      const promptMsg = selectionCtx
        ? 'Instrucción inicial (Enter = solo enviar código)'
        : 'Mensaje inicial para T3 Code';
      const inputMsg = await vscode.window.showInputBox({
        title: finalTitle,
        prompt: promptMsg,
        placeHolder: selectionCtx
          ? 'Ej: Explica y optimiza este bloque'
          : '¿En qué te ayuda T3 Code?',
      });
      if (inputMsg === undefined) {
        return false;
      }
      if (selectionCtx) {
        finalMessage = formatSelectionMessage(selectionCtx, inputMsg);
      } else {
        if (!inputMsg.trim()) {
          return false;
        }
        finalMessage = inputMsg.trim();
      }
    }

    return this.launchThreadRequest(
      target.projectId,
      target.useScratch,
      finalTitle,
      finalMessage
    );
  }

  async sendFromComposer(rawText: string): Promise<boolean> {
    if (!(await this.ensureConnectedOrPrompt())) {
      return false;
    }
    const text = rawText.trim();
    if (!text && this.attachments.length === 0) {
      return false;
    }

    const savedAttachments = [...this.attachments];
    const message =
      savedAttachments.length > 0
        ? formatMultipleAttachmentsMessage(savedAttachments, text)
        : text;

    this.attachments = [];
    this.notifyStateChanged();

    if (this.activeThreadId) {
      const ok = await this.dispatchMessage(this.activeThreadId, message, {
        focusChat: false,
      });
      if (!ok) {
        this.attachments = savedAttachments;
        this.notifyStateChanged();
      }
      return ok;
    }

    const firstLine = (text.split(/\r?\n/)[0] ?? '').trim();
    const autoTitle = firstLine
      ? truncateText(firstLine, 56)
      : savedAttachments[0]
      ? `Consulta ${savedAttachments[0].label}`
      : 'Nuevo chat desde VS Code';

    const ok = await this.createNewThread(undefined, autoTitle, message);
    if (!ok) {
      this.attachments = savedAttachments;
      this.notifyStateChanged();
    }
    return ok;
  }

  async attachCurrentSelection(): Promise<void> {
    const ctx = await captureEditorContext(this.lastEditorContext);
    if (!ctx) {
      void vscode.window.showWarningMessage(
        'Abre un archivo o selecciona código para adjuntarlo al compositor.'
      );
      return;
    }
    const label = formatSelectionLocation(ctx);
    const id = `${ctx.filepath}:${ctx.startLine}-${ctx.endLine}`;
    const exists = this.attachments.some((a) => a.id === id);
    if (!exists) {
      this.attachments.push({ id, label, context: ctx });
    }
    await this.focusChat();
    this.notifyStateChanged();
  }

  removeAttachment(id: string): void {
    this.attachments = this.attachments.filter((a) => a.id !== id);
    this.notifyStateChanged();
  }

  private async pickDestinationAndDispatch(
    titleLabel: string,
    autoNewTitle: string,
    message: string
  ): Promise<void> {
    await this.refreshThreads(true);
    const sorted = this.sortThreadsForWorkspace(this.threads);

    type DestItem = vscode.QuickPickItem & {
      entryKind: 'current' | 'new' | 'thread';
      threadId?: string;
    };
    const items: DestItem[] = [];

    if (this.activeThreadId) {
      items.push({
        entryKind: 'current',
        threadId: this.activeThreadId,
        label: `$(zap) Chat actual: ${truncateText(
          this.findThreadTitle(this.activeThreadId),
          46
        )}`,
        description: 'Continuar hilo abierto en la barra lateral',
      });
    }

    items.push({
      entryKind: 'new',
      label: `$(add) Nuevo hilo: ${truncateText(autoNewTitle, 50)}`,
      description: 'Crear conversación nueva con este contexto',
    });

    for (const t of sorted) {
      if (t.threadId === this.activeThreadId) {
        continue;
      }
      const proj = this.projectNameFor(t.projectId);
      const age = formatAge(t.updatedAt);
      const title = truncateText(t.title || t.threadId, 52);
      items.push({
        entryKind: 'thread',
        threadId: t.threadId,
        label: `${statusCodicon(t.status)} [${proj}] ${title}`,
        description: [t.status, age].filter(Boolean).join(' · '),
        detail: t.branch ? `rama: ${t.branch}` : undefined,
      });
    }

    const picked = await vscode.window.showQuickPick(items, {
      title: `${titleLabel} → destino T3`,
      placeHolder: 'Elige el chat destino o crea un hilo nuevo…',
      matchOnDescription: true,
    });
    if (!picked) {
      return;
    }

    if (picked.entryKind === 'new') {
      await this.createNewThread(undefined, autoNewTitle, message);
    } else if (picked.threadId) {
      await this.dispatchMessage(picked.threadId, message, { focusChat: true });
    }
  }

  async runQuickAction(
    presetActionId?: string,
    uri?: vscode.Uri,
    range?: vscode.Range
  ): Promise<void> {
    if (!(await this.ensureConnectedOrPrompt())) {
      return;
    }

    const ctx = await captureEditorContext(this.lastEditorContext, uri, range);
    if (!ctx) {
      void vscode.window.showWarningMessage(
        'Abre un archivo o selecciona código para ejecutar Acción rápida T3.'
      );
      return;
    }

    const allActions = getConfiguredQuickActions();
    let chosen: QuickActionDef | undefined;

    if (presetActionId && presetActionId !== '__MENU__') {
      chosen = allActions.find((a) => a.id === presetActionId);
    }

    if (!chosen) {
      const diagCount = ctx.diagnosticsText
        ? ctx.diagnosticsText.split('\n').length
        : 0;
      type ActionItem = vscode.QuickPickItem & { action: QuickActionDef };
      const items: ActionItem[] = allActions.map((act) => ({
        action: act,
        label: `$(${act.codicon}) ${act.label}`,
        description:
          act.id === 'diagnostics' && diagCount > 0
            ? `${diagCount} diagnóstico${diagCount === 1 ? '' : 's'}`
            : undefined,
      }));

      const picked = await vscode.window.showQuickPick(items, {
        title: `Acción rápida T3 (${formatSelectionLocation(ctx)})`,
        placeHolder: 'Elige una acción para enviar a T3 Code…',
      });
      if (!picked) {
        return;
      }
      chosen = picked.action;
    }

    let customInstruction: string | undefined;
    let effectiveLabel = chosen.label;
    if (chosen.custom) {
      const input = await vscode.window.showInputBox({
        title: `Acción personalizada (${formatSelectionLocation(ctx)})`,
        prompt: 'Instrucción para T3 sobre este código',
        placeHolder: 'Ej: Añade validación de errores y reintentos',
      });
      if (input === undefined || !input.trim()) {
        return;
      }
      customInstruction = input.trim();
      effectiveLabel = truncateText(customInstruction, 32);
    }

    const message = buildQuickActionMessage(chosen, ctx, customInstruction);
    const autoNewTitle = `${effectiveLabel} — ${ctx.relativePath}`;
    await this.pickDestinationAndDispatch(effectiveLabel, autoNewTitle, message);
  }

  async sendSelectionToChat(): Promise<void> {
    if (!(await this.ensureConnectedOrPrompt())) {
      return;
    }
    const ctx = await captureEditorContext(this.lastEditorContext);
    if (!ctx) {
      void vscode.window.showWarningMessage(
        'Abre un archivo o selecciona código para enviarlo a T3 Code.'
      );
      return;
    }
    const instr = await vscode.window.showInputBox({
      title: `Enviar a T3 (${formatSelectionLocation(ctx)})`,
      prompt: 'Instrucción para T3 (Enter = solo enviar código)',
      placeHolder: 'Ej: Revisa este fragmento',
    });
    if (instr === undefined) {
      return;
    }
    const message = formatSelectionMessage(ctx, instr);
    const autoNewTitle = `Código ${ctx.relativePath}`;
    await this.pickDestinationAndDispatch(
      'Enviar selección',
      autoNewTitle,
      message
    );
  }

  async pickThread(): Promise<void> {
    if (!(await this.ensureConnectedOrPrompt())) {
      return;
    }

    await this.refreshThreads(true);
    const sorted = this.sortThreadsForWorkspace(this.threads);

    type ThreadPickItem = vscode.QuickPickItem & {
      entryKind: 'new' | 'thread';
      threadId?: string;
    };

    const items: ThreadPickItem[] = [
      {
        entryKind: 'new',
        label: '$(add) + Nuevo hilo',
        description: 'Crear una nueva conversación en T3 Code',
      },
      ...sorted.map((t) => {
        const proj = this.projectNameFor(t.projectId);
        const age = formatAge(t.updatedAt);
        const activeStar = t.threadId === this.activeThreadId ? '★ ' : '';
        return {
          entryKind: 'thread' as const,
          threadId: t.threadId,
          label: `${statusCodicon(t.status)} ${activeStar}${truncateText(
            t.title || t.threadId,
            56
          )}`,
          description: [proj, t.model || '', age].filter(Boolean).join(' · '),
          detail: t.branch ? `rama: ${t.branch} · ${t.status}` : t.status,
        };
      }),
    ];

    const picked = await vscode.window.showQuickPick(items, {
      title: 'Hilos de T3 Code',
      placeHolder: 'Selecciona un chat o crea uno nuevo…',
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!picked) {
      return;
    }
    if (picked.entryKind === 'new') {
      await this.createNewThread();
    } else if (picked.threadId) {
      await this.openThread(picked.threadId, true);
    }
  }

  async pickModel(forCurrentThread = true): Promise<void> {
    if (!(await this.ensureConnectedOrPrompt())) {
      return;
    }

    let caps: T3Capabilities | null = null;
    try {
      caps = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Cargando modelos de T3 Code…',
        },
        () => this.fetchCapabilities(true)
      );
    } catch (err) {
      void vscode.window.showErrorMessage(
        `No se pudieron cargar los modelos: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return;
    }

    if (!caps || !Array.isArray(caps.providers)) {
      return;
    }

    const currentThreadModel = this.activeThreadDetail?.thread?.model;
    const currentDefault = this.defaultModel?.model;

    type ModelItem = vscode.QuickPickItem & {
      isAuto?: boolean;
      selection?: T3ModelSelection;
    };

    const items: ModelItem[] = [];
    if (!forCurrentThread || !this.activeThreadId) {
      items.push({
        isAuto: true,
        label: `${!currentDefault ? '$(check) ' : ''}Auto`,
        description: 'Usar modelo del proyecto o último chat',
      });
    }

    for (const p of caps.providers) {
      if (!isProviderEnabled(p)) {
        continue;
      }
      const pName = sanitizeInline(p.displayName || p.providerInstanceId);
      for (const m of p.models) {
        const isCurrent = forCurrentThread && this.activeThreadId
          ? currentThreadModel === m.id
          : currentDefault === m.id;
        const mLabel = sanitizeInline(m.label || m.id);
        items.push({
          label: `${isCurrent ? '$(check) ' : '$(sparkle) '}[${pName}] ${mLabel}`,
          description: m.label && m.label !== m.id ? m.id : p.providerInstanceId,
          selection: {
            provider: p.driverKind || p.providerInstanceId,
            instanceId: p.providerInstanceId,
            model: m.id,
          },
        });
      }
    }

    const picked = await vscode.window.showQuickPick(items, {
      title:
        forCurrentThread && this.activeThreadId
          ? 'Modelo para el hilo actual'
          : 'Modelo por defecto para nuevos hilos T3',
      placeHolder: 'Selecciona un modelo…',
      matchOnDescription: true,
    });
    if (!picked) {
      return;
    }

    if (picked.isAuto) {
      this.defaultModel = null;
      await this.context.globalState.update(KEY_DEFAULT_MODEL, null);
      this.notifyStateChanged();
      void vscode.window.showInformationMessage('Modelo por defecto T3: Auto');
      return;
    }

    if (!picked.selection) {
      return;
    }

    if (forCurrentThread && this.activeThreadId) {
      try {
        await this.mcp.callTool('t3_thread_configure', {
          threadId: this.activeThreadId,
          modelSelection: picked.selection,
        });
        await this.refreshActiveThread(true);
        const choice = await vscode.window.showInformationMessage(
          `Modelo cambiado a ${picked.selection.model}`,
          'Usar también por defecto'
        );
        if (choice === 'Usar también por defecto') {
          this.defaultModel = picked.selection;
          await this.context.globalState.update(
            KEY_DEFAULT_MODEL,
            picked.selection
          );
          this.notifyStateChanged();
        }
      } catch (err) {
        void vscode.window.showErrorMessage(
          `Error cambiando modelo: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
    } else {
      this.defaultModel = picked.selection;
      await this.context.globalState.update(
        KEY_DEFAULT_MODEL,
        picked.selection
      );
      this.notifyStateChanged();
      void vscode.window.showInformationMessage(
        `Modelo por defecto T3: ${picked.selection.model}`
      );
    }
  }

  async interruptActiveThread(): Promise<void> {
    if (!this.activeThreadId) {
      return;
    }
    try {
      await this.mcp.callTool('t3_thread_interrupt', {
        threadId: this.activeThreadId,
        reason: 'Detenido desde VS Code',
      });
      this.awaitingReply = false;
      this.optimisticMessage = null;
      await this.refreshActiveThread(true);
      void this.refreshThreads(true);
    } catch (err) {
      void vscode.window.showErrorMessage(
        `Error deteniendo hilo: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  async handlePendingRequests(threadId?: string): Promise<void> {
    const tid = threadId ?? this.activeThreadId;
    if (!tid) {
      return;
    }
    try {
      const listRes = await this.mcp.callTool<{
        requests?: Array<{ requestId?: string; id?: string }>;
        pendingRequests?: Array<{ requestId?: string; id?: string }>;
        items?: Array<{ requestId?: string; id?: string }>;
      }>('t3_pending_request', { action: 'list', threadId: tid });
      const items =
        listRes?.requests ??
        listRes?.pendingRequests ??
        listRes?.items ??
        (Array.isArray(listRes) ? listRes : []);
      if (!items || items.length === 0) {
        void vscode.window.showInformationMessage(
          'No hay peticiones pendientes en este hilo.'
        );
        return;
      }

      const reqId = items[0].requestId || items[0].id;
      if (!reqId) {
        void vscode.window.showWarningMessage(
          'Petición pendiente sin requestId; revisa el hilo en la app T3 Code.'
        );
        return;
      }

      const readRes = await this.mcp.callTool<{
        request?: Record<string, unknown>;
        questions?: Array<{
          id?: string;
          question?: string;
          header?: string;
          options?: Array<string | { label?: string; description?: string }>;
        }>;
        prompt?: string;
        title?: string;
      }>('t3_pending_request', {
        action: 'read',
        threadId: tid,
        requestId: reqId,
      });

      const reqObj = (readRes?.request as typeof readRes) ?? readRes ?? {};
      const questions = Array.isArray(reqObj.questions) ? reqObj.questions : [];
      const answers: Record<string, string> = {};

      if (questions.length > 0) {
        for (let idx = 0; idx < questions.length; idx++) {
          const q = questions[idx];
          const qtext = q.question || q.header || `Pregunta ${idx + 1}`;
          const key = q.id || qtext;
          if (Array.isArray(q.options) && q.options.length > 0) {
            const labels = q.options.map((opt) =>
              typeof opt === 'string'
                ? opt
                : opt.label || opt.description || String(opt)
            );
            const picked = await vscode.window.showQuickPick(labels, {
              title: 'T3 Code espera tu respuesta',
              placeHolder: qtext,
            });
            if (!picked) {
              return;
            }
            answers[key] = picked;
          } else {
            const val = await vscode.window.showInputBox({
              title: 'T3 Code espera tu respuesta',
              prompt: qtext,
            });
            if (val === undefined) {
              return;
            }
            answers[key] = val;
          }
        }
      } else {
        const promptText = sanitizeInline(
          String(reqObj.prompt ?? reqObj.title ?? JSON.stringify(reqObj))
        );
        const val = await vscode.window.showInputBox({
          title: 'T3 Code espera tu respuesta',
          prompt: promptText,
        });
        if (val === undefined) {
          return;
        }
        answers.response = val;
      }

      await this.mcp.callTool('t3_pending_request', {
        action: 'respond',
        threadId: tid,
        requestId: reqId,
        answers,
      });
      void vscode.window.showInformationMessage('Respuesta enviada a T3 Code.');
      await this.refreshActiveThread(true);
    } catch (err) {
      void vscode.window.showErrorMessage(
        `Error respondiendo petición pendiente: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  async openActiveThreadInBrowser(): Promise<void> {
    const summary = this.threads.find(
      (t) => t.threadId === this.activeThreadId
    );
    const link = this.activeThreadDetail?.thread?.link || summary?.link;
    if (!link) {
      void vscode.window.showWarningMessage(
        'No hay enlace web disponible para este hilo.'
      );
      return;
    }
    await vscode.env.openExternal(vscode.Uri.parse(link));
  }

  async openFileLocation(rawFile: string, line?: number): Promise<void> {
    let target = rawFile.trim();
    if (!target) {
      return;
    }
    if (target.startsWith('~/')) {
      target = path.join(os.homedir(), target.slice(2));
    }

    const candidates: string[] = [];
    if (path.isAbsolute(target) || /^[A-Za-z]:[\\/]/.test(target)) {
      candidates.push(target);
    } else {
      for (const folder of vscode.workspace.workspaceFolders ?? []) {
        candidates.push(path.join(folder.uri.fsPath, target));
      }
      if (this.activeThreadDetail?.thread?.projectId) {
        const proj = this.projects.get(this.activeThreadDetail.thread.projectId);
        if (proj?.workspaceRoot) {
          candidates.push(path.join(proj.workspaceRoot, target));
        }
      }
    }

    let resolvedUri: vscode.Uri | null = null;
    for (const c of candidates) {
      try {
        await fs.access(c);
        resolvedUri = vscode.Uri.file(c);
        break;
      } catch {
        // Try next candidate
      }
    }

    if (!resolvedUri && !path.isAbsolute(target)) {
      const matches = await vscode.workspace.findFiles(
        `**/${target.replace(/^\/+/, '')}`,
        '**/node_modules/**',
        1
      );
      if (matches.length > 0) {
        resolvedUri = matches[0];
      }
    }

    if (!resolvedUri) {
      void vscode.window.showWarningMessage(
        `No se encontró el archivo en disco: ${rawFile}`
      );
      return;
    }

    const doc = await vscode.workspace.openTextDocument(resolvedUri);
    const editor = await vscode.window.showTextDocument(doc, {
      viewColumn: vscode.ViewColumn.One,
      preserveFocus: false,
    });
    if (line && line > 0) {
      const zeroLine = Math.min(line - 1, Math.max(0, doc.lineCount - 1));
      const pos = new vscode.Position(zeroLine, 0);
      editor.selection = new vscode.Selection(pos, pos);
      editor.revealRange(
        new vscode.Range(pos, pos),
        vscode.TextEditorRevealType.InCenter
      );
    }
  }

  async insertCodeAtCursor(code: string): Promise<void> {
    const editor =
      vscode.window.activeTextEditor ??
      this.lastVisibleEditor ??
      vscode.window.visibleTextEditors[0];
    if (!editor || editor.document.isClosed) {
      await vscode.env.clipboard.writeText(code);
      void vscode.window.showInformationMessage(
        'No hay editor activo; código copiado al portapapeles.'
      );
      return;
    }
    const shown = await vscode.window.showTextDocument(editor.document, {
      viewColumn: editor.viewColumn ?? vscode.ViewColumn.One,
      preserveFocus: false,
    });
    await shown.edit((eb) => {
      eb.replace(shown.selection, code);
    });
  }

  async setupWizard(initialUrl?: string): Promise<void> {
    const curStatus = await this.mcp.getStatus();
    let url = initialUrl?.trim();
    if (!url) {
      const input = await vscode.window.showInputBox({
        title: 'Configurar T3 Code MCP',
        prompt:
          'Introduce tu MCP URL de T3 Code (Settings → Environments → Copy MCP URL)',
        value: curStatus.url ?? '',
        placeHolder: 'https://.../mcp',
      });
      if (!input || !input.trim()) {
        return;
      }
      url = input.trim();
    }

    await this.mcp.setUrl(url);
    const method = await vscode.window.showQuickPick(
      [
        {
          id: 'oauth',
          label: '$(account) Login con navegador (OAuth 2.1)',
          description: 'Recomendado · PKCE automático',
        },
        {
          id: 'token',
          label: '$(key) Pegar Bearer token manualmente',
          description: 'Para tokens estáticos de servidor local',
        },
      ],
      {
        title: `Autenticación para ${url}`,
        placeHolder: 'Elige cómo autenticar VS Code con T3 Code…',
      }
    );
    if (!method) {
      return;
    }
    if (method.id === 'oauth') {
      await this.login(url);
    } else {
      await this.setToken();
    }
  }

  async login(explicitUrl?: string): Promise<void> {
    const cur = await this.mcp.getStatus();
    let targetUrl = explicitUrl?.trim() || cur.url || '';
    if (!targetUrl) {
      const input = await vscode.window.showInputBox({
        title: 'T3 Code OAuth 2.1',
        prompt: 'Introduce la MCP URL de T3 Code (Settings → Environments → Copy MCP URL)',
        placeHolder: 'https://.../mcp',
      });
      if (!input || !input.trim()) {
        return;
      }
      targetUrl = input.trim();
    }

    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Conectando con T3 Code (OAuth 2.1)…',
          cancellable: true,
        },
        async (progress, token) => {
          const ac = new AbortController();
          token.onCancellationRequested(() => ac.abort());
          progress.report({
            message: 'Autoriza el acceso en tu navegador (URL copiada al portapapeles)',
          });
          await this.mcp.loginWithOAuth(targetUrl, {
            signal: ac.signal,
          });
        }
      );
      void vscode.window.showInformationMessage(
        'VS Code conectado con T3 Code correctamente.'
      );
      await this.initialize();
    } catch (err) {
      void vscode.window.showErrorMessage(
        `Error en login T3: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  async setToken(): Promise<void> {
    const tok = await vscode.window.showInputBox({
      title: 'Token Bearer de T3 Code MCP',
      prompt: 'Pega tu Bearer token (se guarda en el SecretStorage seguro de VS Code)',
      password: true,
    });
    if (!tok || !tok.trim()) {
      return;
    }
    await this.mcp.setStaticToken(tok);
    void vscode.window.showInformationMessage('Bearer token de T3 Code guardado.');
    await this.initialize();
  }

  async logout(): Promise<void> {
    await this.mcp.logout();
    this.threads = [];
    this.activeThreadDetail = null;
    this.optimisticMessage = null;
    this.awaitingReply = false;
    this.stopPollTimer();
    this.connection = await this.mcp.getStatus();
    this.updateStatusBar();
    this.notifyStateChanged();
    void vscode.window.showInformationMessage(
      'Sesión de T3 Code desconectada en VS Code.'
    );
  }

  async showStatus(): Promise<void> {
    this.connection = await this.mcp.getStatus();
    const running = this.threads.filter((t) => ACTIVE_STATUSES.has(t.status)).length;
    const waiting = this.threads.filter((t) => t.status === 'waiting').length;
    const failed = this.threads.filter((t) => t.status === 'failed').length;
    const msg = [
      `Estado: ${this.connection.authenticated ? 'Conectado' : 'Sin autenticar'} (${this.connection.authMode}, origen: ${this.connection.source})`,
      `URL: ${this.connection.url ?? 'no configurada'}`,
      `Hilos: ${this.threads.length} (${running} run, ${waiting} wait, ${failed} fail)`,
    ].join(' · ');
    void vscode.window.showInformationMessage(msg, 'Configurar').then((choice) => {
      if (choice === 'Configurar') {
        void this.setupWizard();
      }
    });
  }
}
