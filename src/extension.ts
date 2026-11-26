import * as vscode from 'vscode';
import { T3ChatViewProvider } from './chatViewProvider';
import {
  T3_GIT_HEAD_SCHEME,
  T3GitHeadContentProvider,
} from './gitDiffProvider';
import { type CredentialStore, McpClient } from './mcpClient';
import { T3CodeActionProvider } from './quickActions';
import { T3Controller } from './t3Controller';

const KEY_DISCONNECTED_OVERRIDE = 't3Code.disconnectedOverride';

function createVsCodeCredentialStore(
  context: vscode.ExtensionContext
): CredentialStore {
  return {
    async getSecret(key: string) {
      return context.secrets.get(key);
    },
    async setSecret(key: string, value: string) {
      await context.secrets.store(key, value);
    },
    async deleteSecret(key: string) {
      await context.secrets.delete(key);
    },
    getMcpUrlSetting() {
      return vscode.workspace
        .getConfiguration('t3Code')
        .get<string>('mcpUrl', '');
    },
    async setMcpUrlSetting(url: string) {
      await vscode.workspace
        .getConfiguration('t3Code')
        .update('mcpUrl', url, vscode.ConfigurationTarget.Global);
    },
    shouldImportNeovimAuth() {
      return vscode.workspace
        .getConfiguration('t3Code')
        .get<boolean>('importNeovimAuth', true);
    },
    getDisconnectedOverride() {
      return context.globalState.get<boolean>(
        KEY_DISCONNECTED_OVERRIDE,
        false
      );
    },
    async setDisconnectedOverride(val: boolean) {
      await context.globalState.update(KEY_DISCONNECTED_OVERRIDE, val);
    },
    async openExternalUrl(url: string) {
      return vscode.env.openExternal(vscode.Uri.parse(url));
    },
    async copyToClipboard(text: string) {
      await vscode.env.clipboard.writeText(text);
    },
  };
}

let activeController: T3Controller | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const store = createVsCodeCredentialStore(context);
  const mcp = new McpClient(store);
  const controller = new T3Controller(context, mcp);
  activeController = controller;

  const chatProvider = new T3ChatViewProvider(controller);

  context.subscriptions.push(
    controller,
    chatProvider,
    controller.onDidSetComposerText((text) => chatProvider.setComposerText(text)),
    vscode.workspace.registerTextDocumentContentProvider(
      T3_GIT_HEAD_SCHEME,
      new T3GitHeadContentProvider()
    ),
    vscode.window.registerWebviewViewProvider(
      T3ChatViewProvider.viewType,
      chatProvider,
      { webviewOptions: { retainContextWhenHidden: true } }
    ),
    vscode.languages.registerCodeActionsProvider(
      '*',
      new T3CodeActionProvider(),
      {
        providedCodeActionKinds: T3CodeActionProvider.providedCodeActionKinds,
      }
    ),
    vscode.commands.registerCommand('t3Code.quickAction', () =>
      controller.runQuickAction()
    ),
    vscode.commands.registerCommand(
      't3Code.runSpecificQuickAction',
      (actionId?: string, uri?: vscode.Uri, range?: vscode.Range) =>
        controller.runQuickAction(actionId, uri, range)
    ),
    vscode.commands.registerCommand('t3Code.focusChat', async () => {
      await controller.focusChat();
      chatProvider.focusComposer();
    }),
    vscode.commands.registerCommand('t3Code.pickThread', () =>
      controller.pickThread()
    ),
    vscode.commands.registerCommand('t3Code.newThread', () =>
      controller.createNewThread()
    ),
    vscode.commands.registerCommand('t3Code.sendSelection', () =>
      controller.sendSelectionToChat()
    ),
    vscode.commands.registerCommand('t3Code.attachSelection', async () => {
      await controller.attachCurrentSelection();
      chatProvider.focusComposer();
    }),
    vscode.commands.registerCommand('t3Code.pickModel', () =>
      controller.pickModel(true)
    ),
    vscode.commands.registerCommand('t3Code.toggleActivityView', () =>
      controller.toggleActivityView()
    ),
    vscode.commands.registerCommand('t3Code.refresh', async () => {
      await controller.refreshThreads(false);
      if (controller.getActiveThreadId()) {
        await controller.refreshActiveThread(true);
      }
    }),
    vscode.commands.registerCommand('t3Code.interruptThread', () =>
      controller.interruptActiveThread()
    ),
    vscode.commands.registerCommand('t3Code.openInBrowser', () =>
      controller.openActiveThreadInBrowser()
    ),
    vscode.commands.registerCommand('t3Code.setup', () =>
      controller.setupWizard()
    ),
    vscode.commands.registerCommand('t3Code.login', () => controller.login()),
    vscode.commands.registerCommand('t3Code.setToken', () =>
      controller.setToken()
    ),
    vscode.commands.registerCommand('t3Code.logout', () =>
      controller.logout()
    ),
    vscode.commands.registerCommand('t3Code.status', () =>
      controller.showStatus()
    ),
    vscode.commands.registerCommand('t3Code.runPromptButton', () =>
      controller.pickAndRunPromptButton()
    ),
    vscode.commands.registerCommand('t3Code.managePromptButtons', () =>
      controller.managePromptButtons()
    )
  );

  void controller.initialize();
}

export function deactivate(): void {
  activeController?.dispose();
  activeController = undefined;
}
