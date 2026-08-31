/**
 * Pure helpers for the Threads panel: how the family's shells are merged, and
 * the one line the footer prints. Row labels come from the sidebar's status
 * vocabulary directly, so nothing here duplicates it.
 */
import type {
  OrchestrationThreadShell,
  OrchestrationThreadTombstone,
  ThreadId,
} from "@t3tools/contracts";

import type { SidebarThreadStatus } from "./Sidebar.logic";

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
 * What a tombstone row says. The server stamps the reason it removed the
 * thread; a stub the client retained on its own (an older server, or removals
 * the snapshot coalesced) carries neither stamp and says both rather than
 * guessing, since guessing read a remote archive as a delete.
 */
export type ThreadFamilyStubKind = "archived" | "deleted" | "unknown";

export type ThreadFamilyRowSource =
  | { readonly kind: "thread"; readonly shell: OrchestrationThreadShell }
  | {
      readonly kind: "stub";
      readonly tombstone: OrchestrationThreadTombstone;
      readonly stubKind: ThreadFamilyStubKind;
    };

/**
 * Which of the two sources a family entry renders from. A stamped delete wins
 * over any shell: the archived fetch is a point-in-time snapshot, so a thread
 * archived and then deleted elsewhere is still in it, and a stale row that
 * opens is worse than a placeholder. An entry with neither source has not
 * loaded yet and renders nothing.
 */
export function resolveFamilyRowSource(
  shell: OrchestrationThreadShell | undefined,
  tombstone: OrchestrationThreadTombstone | undefined,
): ThreadFamilyRowSource | null {
  if (tombstone !== undefined && tombstone.deletedAt !== null) {
    return { kind: "stub", tombstone, stubKind: "deleted" };
  }
  if (shell !== undefined) return { kind: "thread", shell };
  if (tombstone === undefined) return null;
  return {
    kind: "stub",
    tombstone,
    stubKind: tombstone.archivedAt !== null ? "archived" : "unknown",
  };
}

/**
 * The footer's one line. Live work splits two ways only: running, and waiting
 * on the user (an approval, an answer, or a failure to look at). Resting
 * threads are counted nowhere, so a quiet family reads "All idle" rather than
 * a row of zeroes. Archived threads never count as live work.
 */
export function familyFooterText(
  statuses: ReadonlyArray<SidebarThreadStatus>,
  archivedCount: number,
): string {
  let working = 0;
  let attention = 0;
  for (const status of statuses) {
    if (status === "working" || status === "monitoring") working += 1;
    else if (status === "approval" || status === "input" || status === "failed") attention += 1;
  }
  const parts: string[] = [];
  if (working > 0) parts.push(`${working} working`);
  if (attention > 0) parts.push(`${attention} need attention`);
  if (parts.length === 0 && statuses.length > 0) parts.push("All idle");
  if (archivedCount > 0) parts.push(`${archivedCount} archived`);
  return parts.length === 0 ? "All idle" : parts.join(" · ");
}
