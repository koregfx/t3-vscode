import * as path from 'path';
import type {
  T3Capabilities,
  T3CapabilityProvider,
  T3ModelSelection,
  T3Project,
  T3ThreadSummary,
} from './types';

export const ACTIVE_STATUSES = new Set<string>([
  'running',
  'starting',
  'preparing',
  'queued',
]);

export function parseSseJsonRpc(
  rawText: string,
  targetId?: number | string
): Record<string, unknown> | null {
  const blocks = rawText.split(/\r?\n\r?\n/);
  const candidates: Record<string, unknown>[] = [];

  for (const block of blocks) {
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('data:')) {
        let val = line.slice(5);
        if (val.startsWith(' ')) {
          val = val.slice(1);
        }
        dataLines.push(val);
      }
    }
    if (dataLines.length === 0) {
      continue;
    }
    const joined = dataLines.join('\n').trim();
    if (!joined || joined === '[DONE]') {
      continue;
    }
    try {
      const parsed = JSON.parse(joined) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        candidates.push(obj);
        if (targetId !== undefined && obj.id === targetId) {
          return obj;
        }
      }
    } catch {
      // Ignore malformed SSE event chunks
    }
  }

  for (let i = candidates.length - 1; i >= 0; i--) {
    const obj = candidates[i];
    if ('result' in obj || 'error' in obj) {
      return obj;
    }
  }
  return candidates.length > 0 ? candidates[candidates.length - 1] : null;
}

export function parseMcpHttpBody(
  rawText: string,
  contentType: string,
  targetId?: number | string
): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return null;
  }
  const lowerCt = contentType.toLowerCase();
  if (
    lowerCt.includes('text/event-stream') ||
    trimmed.startsWith('event:') ||
    trimmed.startsWith('data:')
  ) {
    return parseSseJsonRpc(rawText, targetId);
  }
  try {
    const obj = JSON.parse(trimmed) as unknown;
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      return obj as Record<string, unknown>;
    }
    if (Array.isArray(obj)) {
      for (const item of obj) {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const rec = item as Record<string, unknown>;
          if (
            (targetId !== undefined && rec.id === targetId) ||
            'result' in rec ||
            'error' in rec
          ) {
            return rec;
          }
        }
      }
    }
  } catch {
    return parseSseJsonRpc(rawText, targetId);
  }
  return null;
}

export function extractToolOutput(result: Record<string, unknown>): unknown {
  if (result.structuredContent !== undefined && result.structuredContent !== null) {
    return result.structuredContent;
  }

  const content = result.content;
  if (Array.isArray(content)) {
    const texts: string[] = [];
    for (const item of content) {
      if (
        item &&
        typeof item === 'object' &&
        (item as Record<string, unknown>).type === 'text'
      ) {
        texts.push(String((item as Record<string, unknown>).text ?? ''));
      }
    }
    if (texts.length === 1) {
      try {
        return JSON.parse(texts[0]);
      } catch {
        return texts[0];
      }
    }
    if (texts.length > 1) {
      const joined = texts.join('\n');
      try {
        return JSON.parse(joined);
      } catch {
        return joined;
      }
    }
    return content;
  }

  return result;
}

export function extractErrorText(result: Record<string, unknown>): string {
  const content = result.content;
  if (Array.isArray(content)) {
    const texts: string[] = [];
    for (const item of content) {
      if (
        item &&
        typeof item === 'object' &&
        (item as Record<string, unknown>).type === 'text'
      ) {
        texts.push(String((item as Record<string, unknown>).text ?? ''));
      }
    }
    if (texts.length > 0) {
      return texts.join('\n');
    }
  }
  return JSON.stringify(result);
}

export function isSessionError(
  status: number,
  parsed: Record<string, unknown> | null
): boolean {
  if (status === 404) {
    return true;
  }
  if (parsed && parsed.error && typeof parsed.error === 'object') {
    const msg = String((parsed.error as Record<string, unknown>).message ?? '').toLowerCase();
    if (msg.includes('session')) {
      return true;
    }
  }
  return false;
}

export function parseWwwAuthenticateResourceMetadata(
  headerValue: string | null
): string | null {
  if (!headerValue) {
    return null;
  }
  const quoted = /resource_metadata\s*=\s*"([^"]+)"/i.exec(headerValue);
  if (quoted && quoted[1]) {
    return quoted[1];
  }
  const unquoted = /resource_metadata\s*=\s*([^\s,]+)/i.exec(headerValue);
  return unquoted && unquoted[1] ? unquoted[1] : null;
}

function normalizeFsPath(p: string): string {
  const normalized = path.posix.normalize(p.replace(/\\/g, '/'));
  return normalized.length > 1 && normalized.endsWith('/')
    ? normalized.slice(0, -1)
    : normalized;
}

export function matchWorkspaceProject(
  workspacePaths: string[],
  projects: T3Project[]
): T3Project | null {
  if (workspacePaths.length === 0 || projects.length === 0) {
    return null;
  }

  let best: T3Project | null = null;
  let bestLen = -1;

  for (const wsRaw of workspacePaths) {
    if (!wsRaw) {
      continue;
    }
    const ws = normalizeFsPath(wsRaw);
    for (const proj of projects) {
      const rootRaw = proj.workspaceRoot;
      if (!rootRaw) {
        continue;
      }
      const root = normalizeFsPath(rootRaw);
      const matches =
        ws === root ||
        ws.startsWith(root + '/') ||
        root.startsWith(ws + '/');
      if (matches && root.length > bestLen) {
        best = proj;
        bestLen = root.length;
      }
    }
  }

  return best;
}

export function cleanModelSelection(
  sel: Partial<T3ModelSelection> | null | undefined
): T3ModelSelection | null {
  if (!sel || typeof sel.model !== 'string' || !sel.model.trim()) {
    return null;
  }
  const out: T3ModelSelection = { model: sel.model.trim() };
  if (typeof sel.instanceId === 'string' && sel.instanceId.trim()) {
    out.instanceId = sel.instanceId.trim();
  }
  if (typeof sel.provider === 'string' && sel.provider.trim()) {
    out.provider = sel.provider.trim();
  } else if (out.instanceId) {
    out.provider = out.instanceId;
  }
  if (sel.options && typeof sel.options === 'object') {
    out.options = sel.options;
  }
  return out;
}

export function isProviderEnabled(provider: T3CapabilityProvider): boolean {
  if (!provider || !Array.isArray(provider.models) || provider.models.length === 0) {
    return false;
  }
  if (Array.isArray(provider.constraints)) {
    for (const c of provider.constraints) {
      if (typeof c === 'string' && c.toLowerCase().includes('disabled')) {
        return false;
      }
    }
  }
  return true;
}

export function resolveModelSelection(opts: {
  defaultModel?: T3ModelSelection | null;
  project?: T3Project | null;
  threads: T3ThreadSummary[];
  capabilities?: T3Capabilities | null;
}): T3ModelSelection | null {
  const explicit = cleanModelSelection(opts.defaultModel);
  if (explicit) {
    return explicit;
  }

  const projDefault = cleanModelSelection(opts.project?.defaultModelSelection);
  if (projDefault) {
    return projDefault;
  }

  let fallbackThread: T3ThreadSummary | null = null;
  for (const t of opts.threads) {
    if (
      typeof t.model === 'string' &&
      t.model &&
      typeof t.providerInstanceId === 'string' &&
      t.providerInstanceId
    ) {
      if (opts.project && t.projectId === opts.project.id) {
        return {
          model: t.model,
          instanceId: t.providerInstanceId,
          provider: t.providerInstanceId,
        };
      }
      if (!fallbackThread) {
        fallbackThread = t;
      }
    }
  }

  if (fallbackThread && fallbackThread.model && fallbackThread.providerInstanceId) {
    return {
      model: fallbackThread.model,
      instanceId: fallbackThread.providerInstanceId,
      provider: fallbackThread.providerInstanceId,
    };
  }

  const providers = opts.capabilities?.providers ?? [];
  for (const p of providers) {
    if (isProviderEnabled(p)) {
      const m = p.models[0];
      if (m && m.id) {
        return {
          provider: p.driverKind || p.providerInstanceId,
          instanceId: p.providerInstanceId,
          model: m.id,
        };
      }
    }
  }

  return null;
}
