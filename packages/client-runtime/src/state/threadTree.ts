import type { ThreadId } from "@t3tools/contracts";

/** Minimal shape needed to index a family; satisfied by both the shell and full thread models. */
export interface ThreadFamilyMember {
  readonly id: ThreadId;
  readonly sourceThreadId?: ThreadId | null | undefined;
  readonly createdAt: string;
}

export interface ThreadFamilyIndex {
  /** Loaded parent per child. Absent when the thread has no parent or its parent is not loaded. */
  readonly parentById: ReadonlyMap<ThreadId, ThreadId>;
  /** Loaded children per thread, ordered by createdAt ascending, then id. Absent when none. */
  readonly childrenById: ReadonlyMap<ThreadId, ReadonlyArray<ThreadId>>;
  /** Parent pointer per child that did not resolve (parent archived, deleted, or not loaded). */
  readonly missingParentById: ReadonlyMap<ThreadId, ThreadId>;
  /** Members supplied as connector stubs rather than live threads. */
  readonly connectorIds: ReadonlySet<ThreadId>;
}

const EMPTY_THREAD_ID_MAP: ReadonlyMap<ThreadId, ThreadId> = Object.freeze(new Map());
const EMPTY_THREAD_CHILDREN_MAP: ReadonlyMap<ThreadId, ReadonlyArray<ThreadId>> = Object.freeze(
  new Map(),
);
const EMPTY_THREAD_ID_SET: ReadonlySet<ThreadId> = Object.freeze(new Set<ThreadId>());

export const EMPTY_THREAD_FAMILY_INDEX: ThreadFamilyIndex = Object.freeze({
  parentById: EMPTY_THREAD_ID_MAP,
  childrenById: EMPTY_THREAD_CHILDREN_MAP,
  missingParentById: EMPTY_THREAD_ID_MAP,
  connectorIds: EMPTY_THREAD_ID_SET,
});

function findCycleMembers(
  threadsById: ReadonlyMap<ThreadId, ThreadFamilyMember>,
): ReadonlySet<ThreadId> {
  const stateById = new Map<ThreadId, "visiting" | "visited">();
  const cycleMembers = new Set<ThreadId>();

  for (const threadId of threadsById.keys()) {
    if (stateById.has(threadId)) continue;

    const path: ThreadId[] = [];
    let currentId: ThreadId | undefined = threadId;
    while (currentId !== undefined) {
      const state = stateById.get(currentId);
      if (state === "visited") break;
      if (state === "visiting") {
        const cycleStart = path.indexOf(currentId);
        for (let index = cycleStart; index < path.length; index += 1) {
          cycleMembers.add(path[index]!);
        }
        break;
      }

      stateById.set(currentId, "visiting");
      path.push(currentId);
      const sourceThreadId: ThreadId | undefined =
        threadsById.get(currentId)?.sourceThreadId ?? undefined;
      currentId =
        sourceThreadId !== undefined && threadsById.has(sourceThreadId)
          ? sourceThreadId
          : undefined;
    }

    for (const pathThreadId of path) {
      stateById.set(pathThreadId, "visited");
    }
  }

  return cycleMembers;
}

export function buildThreadFamilyIndex(
  threads: ReadonlyArray<ThreadFamilyMember>,
  connectors: ReadonlyArray<ThreadFamilyMember> = [],
): ThreadFamilyIndex {
  if (threads.length === 0 && connectors.length === 0) return EMPTY_THREAD_FAMILY_INDEX;

  const liveIds = new Set(threads.map((thread) => thread.id));
  const connectorIds = new Set<ThreadId>();
  const threadsById = new Map<ThreadId, ThreadFamilyMember>();
  for (const connector of connectors) {
    if (!liveIds.has(connector.id)) {
      connectorIds.add(connector.id);
      threadsById.set(connector.id, connector);
    }
  }
  for (const thread of threads) {
    threadsById.set(thread.id, thread);
  }

  let hasParentPointer = false;
  for (const thread of threadsById.values()) {
    if (thread.sourceThreadId != null) {
      hasParentPointer = true;
      break;
    }
  }
  if (!hasParentPointer) {
    return connectorIds.size === 0
      ? EMPTY_THREAD_FAMILY_INDEX
      : {
          parentById: EMPTY_THREAD_ID_MAP,
          childrenById: EMPTY_THREAD_CHILDREN_MAP,
          missingParentById: EMPTY_THREAD_ID_MAP,
          connectorIds,
        };
  }

  const cycleMembers = findCycleMembers(threadsById);
  const parentById = new Map<ThreadId, ThreadId>();
  const childrenById = new Map<ThreadId, ThreadId[]>();
  const missingParentById = new Map<ThreadId, ThreadId>();

  for (const thread of threadsById.values()) {
    const sourceThreadId = thread.sourceThreadId;
    if (sourceThreadId == null || cycleMembers.has(thread.id)) continue;

    if (!threadsById.has(sourceThreadId)) {
      missingParentById.set(thread.id, sourceThreadId);
      continue;
    }

    parentById.set(thread.id, sourceThreadId);
    const siblings = childrenById.get(sourceThreadId);
    if (siblings === undefined) {
      childrenById.set(sourceThreadId, [thread.id]);
    } else {
      siblings.push(thread.id);
    }
  }

  for (const children of childrenById.values()) {
    children.sort((leftId, rightId) => {
      const left = threadsById.get(leftId)!;
      const right = threadsById.get(rightId)!;
      return left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);
    });
  }

  return { parentById, childrenById, missingParentById, connectorIds };
}

function scalarMapEqual(
  a: ReadonlyMap<ThreadId, ThreadId>,
  b: ReadonlyMap<ThreadId, ThreadId>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) {
    if (b.get(key) !== value) return false;
  }
  return true;
}

function scalarSetEqual(a: ReadonlySet<ThreadId>, b: ReadonlySet<ThreadId>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) {
    if (!b.has(value)) return false;
  }
  return true;
}

export function threadFamilyIndexEqual(a: ThreadFamilyIndex, b: ThreadFamilyIndex): boolean {
  if (a === b) return true;
  if (
    !scalarMapEqual(a.parentById, b.parentById) ||
    !scalarMapEqual(a.missingParentById, b.missingParentById) ||
    !scalarSetEqual(a.connectorIds, b.connectorIds) ||
    a.childrenById.size !== b.childrenById.size
  ) {
    return false;
  }

  for (const [threadId, children] of a.childrenById) {
    const otherChildren = b.childrenById.get(threadId);
    if (otherChildren === undefined || otherChildren.length !== children.length) return false;
    for (let index = 0; index < children.length; index += 1) {
      if (children[index] !== otherChildren[index]) return false;
    }
  }
  return true;
}

export function resolveThreadFamilyRoot(index: ThreadFamilyIndex, threadId: ThreadId): ThreadId {
  const visited = new Set<ThreadId>();
  let currentId = threadId;
  while (!visited.has(currentId)) {
    visited.add(currentId);
    const parentId = index.parentById.get(currentId);
    if (parentId === undefined) return currentId;
    currentId = parentId;
  }
  return currentId;
}

export function isThreadInFamily(index: ThreadFamilyIndex, threadId: ThreadId): boolean {
  if (index.connectorIds.has(threadId)) return false;
  return (
    index.parentById.has(threadId) ||
    index.missingParentById.has(threadId) ||
    index.childrenById.has(threadId)
  );
}

export interface ThreadFamilyEntry {
  readonly threadId: ThreadId;
  readonly depth: number;
}

export function listThreadFamily(
  index: ThreadFamilyIndex,
  threadId: ThreadId,
): ReadonlyArray<ThreadFamilyEntry> {
  const rootId = resolveThreadFamilyRoot(index, threadId);
  const entries: ThreadFamilyEntry[] = [];
  const visited = new Set<ThreadId>();
  const stack: ThreadFamilyEntry[] = [{ threadId: rootId, depth: 0 }];

  while (stack.length > 0) {
    const entry = stack.pop()!;
    if (visited.has(entry.threadId)) continue;
    visited.add(entry.threadId);
    entries.push(entry);

    const children = index.childrenById.get(entry.threadId);
    if (children === undefined) continue;
    for (let childIndex = children.length - 1; childIndex >= 0; childIndex -= 1) {
      stack.push({ threadId: children[childIndex]!, depth: entry.depth + 1 });
    }
  }

  return entries;
}
