/**
 * The Threads footer's one-line read on the family. Rows label themselves from
 * the sidebar's status vocabulary; the footer needs a coarser split, so this
 * reuses that vocabulary and folds in the sidebar's settled partition to tell
 * parked work apart from work that merely has nothing to say.
 */
import { effectiveSettled } from "@t3tools/client-runtime/state/thread-settled";
import type {
  OrchestrationThreadShell,
  OrchestrationThreadTombstone,
  ThreadId,
} from "@t3tools/contracts";

import { resolveSidebarThreadStatus } from "./Sidebar.logic";

export type ThreadFamilyRowStatus =
  | "working"
  | "approval"
  | "input"
  | "failed"
  | "settled"
  | "idle"
  | "archived";

/**
 * The shells the panel indexes its family over: every live shell in the
 * environment plus the archived ones the panel fetched, so an archived parent
 * still roots its family. A thread that is in both wins as its live self,
 * since the archived snapshot is a point-in-time fetch and the live shell is
 * the current truth (a thread unarchived after the fetch, say).
 */
export function mergeFamilyShells(
  live: ReadonlyMap<ThreadId, OrchestrationThreadShell>,
  archived: ReadonlyArray<OrchestrationThreadShell>,
): ReadonlyArray<OrchestrationThreadShell> {
  const merged = [...live.values()];
  for (const shell of archived) {
    if (!live.has(shell.id)) merged.push(shell);
  }
  return merged;
}

/**
 * Same precedence as the sidebar (blockers first, failure over stale
 * liveness), with a resting thread split into settled and idle. An archived
 * thread is inert and says only that. Change requests are deliberately not
 * consulted: the panel does not hold change request snapshots for threads in
 * other projects.
 */
export function resolveThreadFamilyRowStatus(
  shell: OrchestrationThreadShell,
  options: { readonly now: string; readonly autoSettleAfterDays: number | null },
): ThreadFamilyRowStatus {
  if (shell.archivedAt !== null) return "archived";
  const status = resolveSidebarThreadStatus(shell);
  switch (status) {
    case "approval":
      return "approval";
    case "input":
      return "input";
    case "working":
    case "monitoring":
      return "working";
    case "failed":
      return "failed";
    case "ready":
      return effectiveSettled(shell, {
        now: options.now,
        autoSettleAfterDays: options.autoSettleAfterDays,
      })
        ? "settled"
        : "idle";
  }
}

/**
 * What a tombstone row says, and whether it opens. "archived" still has a read
 * path, so its row navigates; "deleted" and "unavailable" are placeholders.
 */
export type ThreadFamilyStubKind = "archived" | "deleted" | "unavailable";

/**
 * The server stamps exactly one of the two lifecycle timestamps. A stub the
 * client retained itself (a referenced thread left the live snapshot while
 * connected) stamps neither, so the reason falls back to the archived fetch
 * the panel already runs: the row would have resolved to a full archived shell
 * if the fetch knew it, so a settled fetch means deleted. Until the fetch
 * settles, or if it failed, we cannot tell the two apart and say so.
 */
export function resolveFamilyStubKind(
  tombstone: Pick<OrchestrationThreadTombstone, "archivedAt" | "deletedAt">,
  archive: { readonly isLoading: boolean; readonly hasError: boolean },
): ThreadFamilyStubKind {
  if (tombstone.deletedAt !== null) return "deleted";
  if (tombstone.archivedAt !== null) return "archived";
  return archive.isLoading || archive.hasError ? "unavailable" : "deleted";
}

export interface ThreadFamilySummary {
  readonly working: number;
  readonly attention: number;
  readonly settled: number;
  readonly archived: number;
}

/**
 * Footer counts. Anything the user has to answer counts as attention;
 * archived threads are counted on their own, never as live work.
 */
export function summarizeThreadFamily(
  statuses: ReadonlyArray<ThreadFamilyRowStatus>,
): ThreadFamilySummary {
  let working = 0;
  let attention = 0;
  let settled = 0;
  let archived = 0;
  for (const status of statuses) {
    if (status === "working") working += 1;
    else if (status === "approval" || status === "input" || status === "failed") attention += 1;
    else if (status === "settled") settled += 1;
    else if (status === "archived") archived += 1;
  }
  return { working, attention, settled, archived };
}
