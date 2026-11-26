import * as vscode from 'vscode';
import { partitionModelsByFavorites } from './favorites';
import type { ResolvedModelEntry } from './favorites';
import type { T3Capabilities, T3FavoriteModel, T3ModelSelection } from './types';

interface ModelItem extends vscode.QuickPickItem {
  entry?: ResolvedModelEntry;
  isAuto?: boolean;
}

export function showFavoriteModelPicker(opts: {
  title: string;
  capabilities: T3Capabilities;
  favorites: T3FavoriteModel[];
  currentModelId?: string | null;
  currentInstanceId?: string | null;
  includeAutoOption?: boolean;
  onToggleFavorite: (target: T3FavoriteModel) => Promise<T3FavoriteModel[]>;
  onSyncFromT3: () => Promise<T3FavoriteModel[]>;
}): Promise<{ isAuto?: boolean; selection?: T3ModelSelection } | undefined> {
  return new Promise(resolve => {
    const qp = vscode.window.createQuickPick<ModelItem>();
    const subscriptions: vscode.Disposable[] = [];
    let favorites = opts.favorites;
    let closed = false;
    qp.title = opts.title;
    qp.matchOnDescription = true;
    qp.buttons = [{ iconPath: new vscode.ThemeIcon('sync'), tooltip: 'Sincronizar favoritos desde T3 Code' }];
    const rebuild = () => {
      const filter = qp.value;
      const groups = partitionModelsByFavorites(opts.capabilities, favorites);
      const item = (entry: ResolvedModelEntry): ModelItem => ({
        label: `${entry.modelId === opts.currentModelId && (!opts.currentInstanceId || entry.instanceId === opts.currentInstanceId) ? '$(check) ' : ''}${entry.modelLabel}`,
        description: entry.providerDisplayName,
        detail: entry.modelId,
        entry,
        buttons: [{ iconPath: new vscode.ThemeIcon(entry.isFavorite ? 'star-full' : 'star-empty'),
          tooltip: entry.isFavorite ? 'Quitar de favoritos' : 'Añadir a favoritos' }],
      });
      qp.items = [
        ...(opts.includeAutoOption ? [{ label: '$(wand) Automático', isAuto: true }] : []),
        { label: 'Favoritos', kind: vscode.QuickPickItemKind.Separator },
        ...groups.favorites.map(item),
        { label: 'Todos los modelos', kind: vscode.QuickPickItemKind.Separator },
        ...groups.others.map(item),
      ];
      qp.value = filter;
    };
    const update = async (operation: () => Promise<T3FavoriteModel[]>) => {
      if (qp.busy || closed) return;
      qp.busy = true;
      try {
        favorites = await operation();
        if (!closed) rebuild();
      } catch (error) {
        if (!closed) void vscode.window.showErrorMessage(String(error));
      } finally {
        if (!closed) qp.busy = false;
      }
    };
    subscriptions.push(qp.onDidTriggerItemButton(event => {
      const entry = event.item.entry;
      if (entry) {
        const existing = favorites.find(f => f.model.trim() === entry.modelId.trim() &&
          [entry.instanceId, entry.provider].some(p => p.trim().toLowerCase() === f.provider.trim().toLowerCase()));
        void update(() => opts.onToggleFavorite(existing || { provider: entry.instanceId, model: entry.modelId }));
      }
    }));
    subscriptions.push(qp.onDidTriggerButton(() => { void update(opts.onSyncFromT3); }));
    subscriptions.push(qp.onDidAccept(() => {
      const item = qp.selectedItems[0];
      if (item?.isAuto) resolve({ isAuto: true });
      else if (item?.entry) {
        const entry = item.entry;
        resolve({ selection: { provider: entry.provider, instanceId: entry.instanceId, model: entry.modelId } });
      } else return;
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
