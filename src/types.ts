export type ThreadStatus =
  | 'running'
  | 'starting'
  | 'preparing'
  | 'queued'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'idle'
  | 'interrupted'
  | 'cancelled'
  | 'rolled_back'
  | string;

export interface T3ModelSelection {
  model: string;
  instanceId?: string;
  provider?: string;
  options?: Record<string, unknown>;
}

export interface T3ThreadSummary {
  threadId: string;
  projectId?: string | null;
  title?: string | null;
  link?: string | null;
  status: ThreadStatus;
  providerInstanceId?: string | null;
  model?: string | null;
  branch?: string | null;
  worktreePath?: string | null;
  blockedOnThreadWait?: boolean;
  updatedAt?: string | null;
  createdAt?: string | null;
  pinned?: boolean;
  settled?: boolean;
  itemCount?: number;
  pendingRequestCount?: number;
}

export interface T3ThreadItem {
  position: number;
  itemId: string;
  runId?: string | null;
  type:
    | 'user_message'
    | 'assistant_message'
    | 'reasoning'
    | 'command_execution'
    | 'file_change'
    | 'checkpoint'
    | string;
  status?: string | null;
  title?: string | null;
  text?: string | null;
  textTruncated?: boolean;
  nextTextOffset?: number | null;
  updatedAt?: string | null;
}

export interface T3ThreadReadResult {
  thread: T3ThreadSummary;
  items: T3ThreadItem[];
  earlierPosition?: number | null;
  nextPosition?: number | null;
}

export interface T3Project {
  id: string;
  title?: string | null;
  workspaceRoot?: string | null;
  defaultModelSelection?: T3ModelSelection | null;
}

export interface T3CapabilityModelOption {
  id: string;
  values?: string[];
  default?: string;
}

export interface T3CapabilityModel {
  id: string;
  label?: string;
  options?: T3CapabilityModelOption[];
}

export interface T3CapabilityProvider {
  providerInstanceId: string;
  driverKind?: string;
  displayName?: string;
  constraints?: string[];
  models: T3CapabilityModel[];
}

export interface T3Capabilities {
  providers: T3CapabilityProvider[];
}

export interface QuickActionDef {
  id: string;
  codicon: string;
  label: string;
  prompt?: string;
  custom?: boolean;
}

export interface SelectionContext {
  filepath: string;
  relativePath: string;
  startLine: number;
  endLine: number;
  languageId: string;
  text: string;
  diagnosticsText?: string;
}

export interface ComposerAttachment {
  id: string;
  label: string;
  context: SelectionContext;
}

export interface ConnectionStatus {
  configured: boolean;
  authenticated: boolean;
  authMode: 'oauth' | 'token' | 'env' | 'none';
  source: 'vscode' | 'nvim' | 'env' | 'none';
  url: string | null;
  expired: boolean;
  hasRefreshToken: boolean;
  authError: string | null;
}

export interface T3ChangedFile {
  path: string;
  kind: 'modified' | 'added' | 'created' | 'deleted' | 'renamed' | string;
  additions?: number;
  deletions?: number;
  diff?: string;
  diffTruncated?: boolean;
}

export interface T3FavoriteModel {
  provider: string;
  model: string;
}

export type ThreadBucket = 'working' | 'completed' | 'settled';

export interface GroupedThreads {
  working: T3ThreadSummary[];
  completed: T3ThreadSummary[];
  settled: T3ThreadSummary[];
}

export type ChatViewMode = 'messages' | 'activity' | 'threads';

export type PromptButtonMode = 'new_thread' | 'current_thread' | 'composer';

export interface T3PromptButton {
  id: string;
  label: string;
  prompt: string;
  icon?: string;
  mode?: PromptButtonMode;
  includeSelection?: boolean;
  askInput?: boolean;
  inputPrompt?: string;
  title?: string;
}

export interface ChatViewStatePayload {
  connection: ConnectionStatus;
  activeThreadId: string | null;
  viewMode: ChatViewMode;
  thread: T3ThreadSummary | null;
  items: T3ThreadItem[];
  earlierPosition: number | null;
  recentThreads: T3ThreadSummary[];
  groupedThreads: GroupedThreads;
  projects: Record<string, T3Project>;
  attachments: ComposerAttachment[];
  runChanges: Record<string, T3ChangedFile[]>;
  threadChangedFiles: T3ChangedFile[];
  favoriteModels: T3FavoriteModel[];
  promptButtons: T3PromptButton[];
  optimisticMessage: { text: string; sentAt: number } | null;
  awaitingReply: boolean;
  defaultModel: T3ModelSelection | null;
  error: string | null;
}

export type WebviewToExtMessage =
  | { type: 'ready' }
  | { type: 'send'; text: string }
  | { type: 'pickThread' }
  | { type: 'selectThread'; threadId: string }
  | { type: 'newThread' }
  | { type: 'attachSelection' }
  | { type: 'removeAttachment'; id: string }
  | { type: 'quickAction' }
  | { type: 'runPromptButton'; id: string }
  | { type: 'managePromptButtons' }
  | { type: 'pickModel' }
  | { type: 'toggleView' }
  | { type: 'setViewMode'; mode: ChatViewMode }
  | { type: 'toggleSettle'; threadId: string; settled: boolean }
  | { type: 'refresh' }
  | { type: 'interrupt' }
  | { type: 'handlePending' }
  | { type: 'openInBrowser' }
  | { type: 'setup' }
  | { type: 'login' }
  | { type: 'setToken' }
  | { type: 'openFile'; file: string; line?: number }
  | { type: 'openDiff'; file: string; kind?: string }
  | { type: 'openUrl'; url: string }
  | { type: 'copyCode'; code: string }
  | { type: 'insertCode'; code: string };

export type ExtToWebviewMessage =
  | { type: 'state'; payload: ChatViewStatePayload }
  | { type: 'focusComposer' }
  | { type: 'clearComposer' }
  | { type: 'setComposerText'; text: string }
  | { type: 'toast'; level: 'info' | 'warn' | 'error'; message: string };
