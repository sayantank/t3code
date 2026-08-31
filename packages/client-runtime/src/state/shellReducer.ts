import * as Arr from "effect/Array";
import type {
  OrchestrationShellSnapshot,
  OrchestrationShellStreamEvent,
  ThreadId,
} from "@t3tools/contracts";

function referencesThread(
  threads: OrchestrationShellSnapshot["threads"],
  tombstones: NonNullable<OrchestrationShellSnapshot["referencedTombstones"]>,
  threadId: ThreadId,
): boolean {
  const nodesById = new Map(
    [...tombstones, ...threads].map((thread) => [thread.id, thread] as const),
  );

  for (const thread of threads) {
    const visited = new Set([thread.id]);
    let sourceThreadId = thread.sourceThreadId;
    while (sourceThreadId !== null && sourceThreadId !== undefined) {
      if (sourceThreadId === threadId) return true;
      if (visited.has(sourceThreadId)) break;
      visited.add(sourceThreadId);
      sourceThreadId = nodesById.get(sourceThreadId)?.sourceThreadId;
    }
  }

  return false;
}

/**
 * Reduce a single shell stream event into an existing snapshot, returning a new
 * snapshot with the event's changes applied. This is a pure reducer that both
 * web and mobile can use to keep their local shell snapshot in sync.
 *
 * Returns the original snapshot reference unchanged if the event is not
 * recognized (forward-compatible).
 */
export function applyShellStreamEvent(
  snapshot: OrchestrationShellSnapshot,
  event: OrchestrationShellStreamEvent,
): OrchestrationShellSnapshot {
  if (event.sequence <= snapshot.snapshotSequence) return snapshot;

  switch (event.kind) {
    case "project-upserted": {
      const projects = snapshot.projects.some((p) => p.id === event.project.id)
        ? Arr.map(snapshot.projects, (p) => (p.id === event.project.id ? event.project : p))
        : Arr.append(snapshot.projects, event.project);
      return { ...snapshot, projects, snapshotSequence: event.sequence };
    }
    case "project-removed":
      return {
        ...snapshot,
        projects: Arr.filter(snapshot.projects, (p) => p.id !== event.projectId),
        snapshotSequence: event.sequence,
      };
    case "thread-upserted": {
      const threads = snapshot.threads.some((t) => t.id === event.thread.id)
        ? Arr.map(snapshot.threads, (t) => (t.id === event.thread.id ? event.thread : t))
        : Arr.append(snapshot.threads, event.thread);
      return {
        ...snapshot,
        threads,
        ...(snapshot.referencedTombstones === undefined
          ? {}
          : {
              referencedTombstones: snapshot.referencedTombstones.filter(
                (tombstone) => tombstone.id !== event.thread.id,
              ),
            }),
        snapshotSequence: event.sequence,
      };
    }
    case "thread-removed": {
      const removed = snapshot.threads.find((thread) => thread.id === event.threadId);
      const threads = Arr.filter(snapshot.threads, (thread) => thread.id !== event.threadId);
      const existingTombstones = snapshot.referencedTombstones ?? [];
      const existingTombstone = existingTombstones.find(
        (tombstone) => tombstone.id === event.threadId,
      );
      const source = removed ?? existingTombstone;
      const isReferenced = referencesThread(threads, existingTombstones, event.threadId);
      const removedAt = removed?.updatedAt ?? snapshot.updatedAt;
      const retained =
        source === undefined || !isReferenced
          ? []
          : [
              {
                id: source.id,
                projectId: source.projectId,
                sourceThreadId: source.sourceThreadId ?? null,
                title: source.title,
                createdAt: source.createdAt,
                archivedAt: event.reason === "archived" ? removedAt : null,
                deletedAt: event.reason === "deleted" ? removedAt : null,
              },
            ];
      const referencedTombstones = [
        ...existingTombstones.filter((tombstone) => tombstone.id !== event.threadId),
        ...retained,
      ];
      return {
        ...snapshot,
        threads,
        ...(snapshot.referencedTombstones === undefined && referencedTombstones.length === 0
          ? {}
          : { referencedTombstones }),
        snapshotSequence: event.sequence,
      };
    }
    default:
      return snapshot;
  }
}
