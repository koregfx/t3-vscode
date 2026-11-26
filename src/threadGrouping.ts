import { ACTIVE_STATUSES } from './mcpProtocol';
import type { GroupedThreads, T3ThreadSummary, ThreadBucket } from './types';

export function classifyThreadBucket(thread: T3ThreadSummary): ThreadBucket {
  if (thread.settled === true) return 'settled';
  if (ACTIVE_STATUSES.has(thread.status) || thread.status === 'waiting' || thread.blockedOnThreadWait === true) return 'working';
  return 'completed';
}

function timestamp(thread: T3ThreadSummary): number {
  const value = Date.parse(thread.updatedAt || '');
  return Number.isNaN(value) ? 0 : value;
}

export function groupThreadsByBucket(threads: T3ThreadSummary[], workspaceProjectId?: string | null): GroupedThreads {
  const unique = new Map<string, T3ThreadSummary>();
  for (const thread of threads) {
    const previous = unique.get(thread.threadId);
    if (!previous || timestamp(thread) > timestamp(previous)) unique.set(thread.threadId, thread);
  }
  const grouped: GroupedThreads = { working: [], completed: [], settled: [] };
  for (const thread of unique.values()) grouped[classifyThreadBucket(thread)].push(thread);
  for (const key of ['working', 'completed', 'settled'] as const) {
    const bucket = grouped[key];
    bucket.sort((a, b) => {
      const aLocal = !!workspaceProjectId && a.projectId === workspaceProjectId;
      const bLocal = !!workspaceProjectId && b.projectId === workspaceProjectId;
      return Number(bLocal) - Number(aLocal) || timestamp(b) - timestamp(a);
    });
  }
  return grouped;
}
