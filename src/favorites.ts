import { readFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { isProviderEnabled } from './mcpProtocol';
import type { T3Capabilities, T3FavoriteModel } from './types';

export function favoriteKey(provider: string, model: string): string {
  return `${provider.trim().toLowerCase()}::${model.trim()}`;
}

export function isFavoriteModel(favorites: T3FavoriteModel[], provider: string, model: string): boolean {
  return favorites.some(f => provider.trim()
    ? favoriteKey(f.provider, f.model) === favoriteKey(provider, model)
    : f.model.trim() === model.trim());
}

function dedupe(entries: T3FavoriteModel[]): T3FavoriteModel[] {
  const seen = new Set<string>();
  return entries.filter(entry => {
    const key = favoriteKey(entry.provider, entry.model);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function loadT3CodeFavorites(userdataDir?: string): Promise<T3FavoriteModel[]> {
  try {
    const dir = userdataDir || process.env.T3_USERDATA_DIR || path.join(os.homedir(), '.t3', 'userdata');
    const settings = JSON.parse(await readFile(path.join(dir, 'settings.json'), 'utf8'));
    if (!Array.isArray(settings?.favorites)) return [];
    return dedupe(settings.favorites.filter((entry: unknown): entry is T3FavoriteModel => {
      if (!entry || typeof entry !== 'object') return false;
      const { provider, model } = entry as T3FavoriteModel;
      return typeof provider === 'string' && !!provider.trim() && typeof model === 'string' && !!model.trim();
    }).map((entry: T3FavoriteModel) => ({ provider: entry.provider.trim(), model: entry.model.trim() })));
  } catch {
    return [];
  }
}

export function mergeFavorites(saved: T3FavoriteModel[], removedKeys: string[], t3Seed: T3FavoriteModel[]): T3FavoriteModel[] {
  const removed = new Set(removedKeys);
  return dedupe([...saved, ...t3Seed.filter(f => !removed.has(favoriteKey(f.provider, f.model)))]);
}

export function toggleFavorite(current: T3FavoriteModel[], removedKeys: string[], target: T3FavoriteModel): { favorites: T3FavoriteModel[]; removedKeys: string[]; isFavorite: boolean } {
  const key = favoriteKey(target.provider, target.model);
  const exists = current.some(f => favoriteKey(f.provider, f.model) === key);
  const removed = new Set(removedKeys);
  if (exists) removed.add(key);
  else removed.delete(key);
  return {
    favorites: exists ? dedupe(current.filter(f => favoriteKey(f.provider, f.model) !== key)) : dedupe([...current, target]),
    removedKeys: [...removed],
    isFavorite: !exists,
  };
}

export interface ResolvedModelEntry {
  provider: string;
  instanceId: string;
  providerDisplayName: string;
  modelId: string;
  modelLabel: string;
  isFavorite: boolean;
}

export function partitionModelsByFavorites(capabilities: T3Capabilities, favorites: T3FavoriteModel[]): { favorites: ResolvedModelEntry[]; others: ResolvedModelEntry[] } {
  const all: ResolvedModelEntry[] = [];
  for (const provider of capabilities.providers) {
    if (!isProviderEnabled(provider)) continue;
    for (const model of provider.models) {
      all.push({ provider: provider.driverKind || provider.providerInstanceId, instanceId: provider.providerInstanceId,
        providerDisplayName: provider.displayName || provider.driverKind || provider.providerInstanceId,
        modelId: model.id, modelLabel: model.label || model.id, isFavorite: false });
    }
  }
  const picked = new Set<ResolvedModelEntry>();
  const result: ResolvedModelEntry[] = [];
  for (const favorite of favorites) {
    for (const entry of all) {
      if (!picked.has(entry) && entry.modelId.trim() === favorite.model.trim() &&
        [entry.instanceId, entry.provider].some(p => p.trim().toLowerCase() === favorite.provider.trim().toLowerCase())) {
        entry.isFavorite = true;
        picked.add(entry);
        result.push(entry);
      }
    }
  }
  return { favorites: result, others: all.filter(entry => !picked.has(entry)) };
}
