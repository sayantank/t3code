/**
 * Threads right-panel surface: the family of the active thread, meaning the
 * thread that started it and every thread started from it, however deep.
 *
 * The family is derived on the client from each thread's parent pointer over
 * the environment's live shells plus its archived ones, so an archived thread
 * still roots (or joins) its family, marked as archived and still openable. A
 * thread the snapshot no longer carries at all keeps its place as a tombstone
 * stub — a deleted thread is a placeholder that cannot open, but the threads
 * it started stay attached below it instead of leading a headless list. One
 * subscription covers the whole family: rows are memoized on their shell,
 * which keeps identity across snapshots, so an unrelated thread's activity
 * never repaints this list.
 *
 * Rows read like the sidebar's cards and share its status vocabulary
 * (sidebarStatusVisuals) and provider glyph, minus the per-row queries the
 * sidebar can afford and this panel cannot: no diffstat and no terminal state.
 */
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  buildThreadFamilyIndex,
  isThreadInFamily,
  listThreadFamily,
} from "@t3tools/client-runtime/state/thread-tree";
import type {
  EnvironmentId,
  OrchestrationThreadShell,
  OrchestrationThreadTombstone,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { CornerDownRight, ListTree } from "lucide-react";
import { memo, useCallback, useMemo } from "react";

import { cn } from "~/lib/utils";
import { ScrollArea } from "~/components/ui/scroll-area";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import { useArchivedThreadSnapshots } from "../lib/archivedThreadsState";
import { useClientSettings } from "../hooks/useSettings";
import { useNowMinute } from "../hooks/useNowMinute";
import { buildThreadRouteParams } from "../threadRoutes";
import { formatRelativeTimeLabel } from "../timestampFormat";
import {
  useEnvironmentThreadIndex,
  useEnvironmentThreadTombstones,
  useProject,
  useServerConfigs,
  useThreadFamilyIndex,
} from "../state/entities";
import {
  deriveProviderInstanceEntries,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../providerInstances";
import { ProviderInstanceIcon } from "./chat/ProviderInstanceIcon";
import { resolveSidebarThreadStatus, sidebarStatusVisuals } from "./Sidebar.logic";
import { ThreadWorktreeIndicator } from "./ThreadStatusIndicators";
import {
  mergeFamilyShells,
  resolveFamilyStubKind,
  resolveThreadFamilyRowStatus,
  summarizeThreadFamily,
  type ThreadFamilyRowStatus,
  type ThreadFamilyStubKind,
  type ThreadFamilySummary,
} from "./ThreadsPanel.logic";

const NO_ARCHIVED_SHELLS: ReadonlyArray<OrchestrationThreadShell> = [];
const EMPTY_PROVIDER_ENTRIES: ReadonlyMap<string, ProviderInstanceEntry> = new Map();

/** Favicon and title of the row's project. The family spans projects, so every
    row names its own; one useProject per row is the only per-row subscription. */
function ThreadFamilyProject({
  environmentId,
  projectId,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
}) {
  const project = useProject(scopeProjectRef(environmentId, projectId));
  if (!project) {
    return <span className="min-w-0 flex-1" />;
  }
  return (
    <>
      <ProjectFavicon
        environmentId={environmentId}
        cwd={project.workspaceRoot}
        faviconPath={project.faviconPath}
        className="size-4 shrink-0"
      />
      <span className="min-w-0 flex-1 truncate text-secondary-label text-xs">{project.title}</span>
    </>
  );
}

/** One thread in the family, shaped like a sidebar card: project on top with
    the status (or when it has nothing to say, the time), title, then branch,
    PR, and the provider glyph. Indentation carries depth. An archived thread is
    dimmed and says only "Archived": it has no live status, but it still opens.
    Everything renders from flat props, so a row repaints only when its own
    thread changes (the provider map is derived once by the panel and keeps its
    identity until the environment's provider config changes). */
const ThreadFamilyRow = memo(function ThreadFamilyRow({
  environmentId,
  shell,
  depth,
  timeLabel,
  isCurrent,
  providerEntryByInstanceId,
  onSelect,
}: {
  environmentId: EnvironmentId;
  shell: OrchestrationThreadShell;
  depth: number;
  timeLabel: string;
  isCurrent: boolean;
  providerEntryByInstanceId: ReadonlyMap<string, ProviderInstanceEntry>;
  onSelect: (threadId: ThreadId) => void;
}) {
  const isArchived = shell.archivedAt !== null;
  const statusVisuals = isArchived ? null : sidebarStatusVisuals(resolveSidebarThreadStatus(shell));
  const pullRequestNumber = shell.linkedPullRequest?.number ?? null;
  // The running session's instance wins over the thread's selection, same as
  // the sidebar: a thread can be resumed on another account. An instance the
  // environment no longer configures resolves to null and renders no glyph.
  const providerEntry =
    providerEntryByInstanceId.get(
      shell.session?.providerInstanceId ?? shell.modelSelection.instanceId,
    ) ?? null;
  const showInstanceBadge =
    providerEntry !== null &&
    shouldShowInstanceBadge(providerEntry, providerEntryByInstanceId.values());
  // The provider glyph alone earns the detail line: the sidebar card always
  // shows one, so a branchless thread keeps the same three-line shape here.
  const showDetails = shell.branch !== null || pullRequestNumber !== null || providerEntry !== null;
  // Dims the content, never the button, so the hover surface stays full strength.
  const dim = isArchived ? "opacity-60" : null;
  return (
    <button
      type="button"
      // The current thread stays focusable (disabling it would drop it out of
      // the tab order) and simply does nothing when activated.
      onClick={isCurrent ? undefined : () => onSelect(shell.id)}
      {...(isCurrent ? { "aria-current": true as const } : {})}
      style={{ paddingLeft: `${0.5 + Math.min(depth, 4) * 0.75}rem` }}
      className={cn(
        "flex w-full flex-col rounded-md py-1.5 pr-2 text-left",
        isCurrent ? "bg-accent/50" : "hover:bg-accent/40",
      )}
    >
      <span className={cn("flex h-5 w-full min-w-0 items-center gap-1.5", dim)}>
        {depth > 0 ? (
          <CornerDownRight aria-hidden className="size-3 shrink-0 text-muted-foreground/60" />
        ) : null}
        <ThreadFamilyProject environmentId={environmentId} projectId={shell.projectId} />
        {isArchived ? (
          <span className="shrink-0 text-muted-foreground text-xs">Archived</span>
        ) : statusVisuals !== null ? (
          <span className={cn("shrink-0 text-xs font-medium", statusVisuals.className)}>
            {statusVisuals.label}
          </span>
        ) : (
          <span className="shrink-0 text-secondary-label text-xs tabular-nums">{timeLabel}</span>
        )}
      </span>
      <span className={cn("mt-1 w-full truncate text-sm", isCurrent && "font-medium", dim)}>
        {shell.title}
      </span>
      {showDetails ? (
        <span
          className={cn(
            "mt-0.5 flex w-full min-w-0 items-center gap-1.5 font-mono text-[.7rem] text-secondary-label",
            dim,
          )}
        >
          <ThreadWorktreeIndicator thread={shell} />
          {shell.branch !== null ? (
            <span className="min-w-0 truncate whitespace-nowrap">{shell.branch}</span>
          ) : null}
          {pullRequestNumber !== null ? (
            <span className="shrink-0">#{pullRequestNumber}</span>
          ) : null}
          {providerEntry !== null ? (
            <span aria-hidden className="pointer-events-none ml-auto inline-flex shrink-0">
              <ProviderInstanceIcon
                driverKind={providerEntry.driverKind}
                displayName={providerEntry.displayName}
                accentColor={providerEntry.accentColor}
                showBadge={showInstanceBadge}
                // Glyph dims, badge stays saturated; matches the sidebar card.
                iconClassName="size-3.5 opacity-60"
                badgeClassName="right-[-0.1875rem] bottom-[-0.1875rem] h-3 min-w-3 px-0.5 text-[7px]"
              />
            </span>
          ) : null}
        </span>
      ) : null}
    </button>
  );
});

const STUB_LABEL: Record<ThreadFamilyStubKind, string> = {
  archived: "Archived",
  deleted: "Deleted",
  unavailable: "Unavailable",
};

/** A thread that is gone from the snapshot but still holds the family
    together. One line, because there is no live data to put under the title:
    the title and what happened to it. An archived stub still has a read path
    and opens like any other row; a deleted one is an inert placeholder. */
const ThreadFamilyStubRow = memo(function ThreadFamilyStubRow({
  threadId,
  title,
  depth,
  kind,
  onSelect,
}: {
  threadId: ThreadId;
  title: string;
  depth: number;
  kind: ThreadFamilyStubKind;
  onSelect: (threadId: ThreadId) => void;
}) {
  const content = (
    // Dims the content, never the row, matching the archived thread rows.
    <span className="flex h-5 w-full min-w-0 items-center gap-1.5 opacity-60">
      {depth > 0 ? (
        <CornerDownRight aria-hidden className="size-3 shrink-0 text-muted-foreground/60" />
      ) : null}
      <span className="min-w-0 flex-1 truncate text-sm">{title}</span>
      <span className="shrink-0 text-muted-foreground text-xs">{STUB_LABEL[kind]}</span>
    </span>
  );
  const style = { paddingLeft: `${0.5 + Math.min(depth, 4) * 0.75}rem` };

  if (kind !== "archived") {
    return (
      <div style={style} className="flex w-full rounded-md py-1.5 pr-2">
        {content}
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={() => onSelect(threadId)}
      style={style}
      className="flex w-full rounded-md py-1.5 pr-2 text-left hover:bg-accent/40"
    >
      {content}
    </button>
  );
});

/** Live counts first, then the archived tail; "All idle" stands in when the
    live threads have nothing to report. */
function familySummaryText(summary: ThreadFamilySummary, liveCount: number) {
  const parts = [
    summary.working > 0 ? `${summary.working} working` : null,
    summary.attention > 0 ? `${summary.attention} attention` : null,
    summary.settled > 0 ? `${summary.settled} settled` : null,
  ].filter((part): part is string => part !== null);
  if (parts.length === 0 && liveCount > 0) parts.push("All idle");
  if (summary.archived > 0) parts.push(`${summary.archived} archived`);
  return parts.length === 0 ? "All idle" : parts.join(" · ");
}

type ThreadFamilyRow =
  | {
      readonly kind: "thread";
      readonly threadId: ThreadId;
      readonly shell: OrchestrationThreadShell;
      readonly depth: number;
      readonly timeLabel: string;
      readonly status: ThreadFamilyRowStatus;
    }
  | {
      readonly kind: "stub";
      readonly threadId: ThreadId;
      readonly tombstone: OrchestrationThreadTombstone;
      readonly depth: number;
      readonly stubKind: ThreadFamilyStubKind;
    };

export function ThreadsPanel({
  environmentId,
  threadId,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
}) {
  const router = useRouter();
  const liveFamilyIndex = useThreadFamilyIndex(environmentId);
  const liveThreadsById = useEnvironmentThreadIndex(environmentId);
  const tombstones = useEnvironmentThreadTombstones(environmentId);
  const nowMinute = useNowMinute();
  const autoSettleAfterDays = useClientSettings((settings) => settings.sidebarAutoSettleAfterDays);
  const serverConfig = useServerConfigs().get(environmentId);
  const settlementSupported = serverConfig?.environment.capabilities.threadSettlement === true;
  // Instance ids are per-environment routing keys (a default id is just the
  // driver slug), so the lookup stays scoped to this panel's environment.
  // Derived once here rather than per row: rows take the map as a flat prop and
  // it keeps its identity until the environment's provider config changes.
  const providerEntryByInstanceId = useMemo(() => {
    const providers = serverConfig?.providers;
    if (providers === undefined) return EMPTY_PROVIDER_ENTRIES;
    return new Map(
      deriveProviderInstanceEntries(providers).map(
        (entry) => [entry.instanceId as string, entry] as const,
      ),
    );
  }, [serverConfig?.providers]);

  // Archived shells are not in the live snapshot, so the family needs them
  // fetched. Nothing waits on the fetch: until it lands the family renders
  // from live shells alone.
  const archiveEnvironmentIds = useMemo(() => [environmentId], [environmentId]);
  const {
    snapshots: archivedSnapshots,
    error: archiveError,
    isLoading: isLoadingArchive,
  } = useArchivedThreadSnapshots(archiveEnvironmentIds);
  const archivedShells =
    archivedSnapshots.find((entry) => entry.environmentId === environmentId)?.snapshot.threads ??
    NO_ARCHIVED_SHELLS;

  // The live index already carries the snapshot's tombstones as connectors;
  // rebuilding over the archived shells has to bring them along, minus the
  // ones the fetch resolved into full shells (buildThreadFamilyIndex drops a
  // connector whose id is a real member).
  const { familyIndex, threadsById } = useMemo(() => {
    if (archivedShells.length === 0) {
      return { familyIndex: liveFamilyIndex, threadsById: liveThreadsById };
    }
    const shells = mergeFamilyShells(liveThreadsById, archivedShells);
    return {
      familyIndex: buildThreadFamilyIndex(shells, [...tombstones.values()]),
      threadsById: new Map(shells.map((shell) => [shell.id, shell] as const)),
    };
  }, [archivedShells, liveFamilyIndex, liveThreadsById, tombstones]);

  const entries = useMemo(() => listThreadFamily(familyIndex, threadId), [familyIndex, threadId]);
  const inFamily = isThreadInFamily(familyIndex, threadId);

  // Row resolution per family entry: the live shell, else the archived
  // snapshot's fuller shell (branch and PR included), else the tombstone stub.
  // An entry with none of the three has not loaded yet and is skipped rather
  // than rendered blank; the list catches up on the next snapshot.
  const rows = useMemo(
    () =>
      entries.flatMap((entry): ReadonlyArray<ThreadFamilyRow> => {
        const shell = threadsById.get(entry.threadId);
        if (shell !== undefined) {
          return [
            {
              kind: "thread",
              threadId: shell.id,
              shell,
              depth: entry.depth,
              // Formatted here, not in the row: the minute tick lives on this
              // subscription, so rows keep taking a plain string prop.
              timeLabel: formatRelativeTimeLabel(shell.latestUserMessageAt ?? shell.updatedAt),
              status: resolveThreadFamilyRowStatus(shell, {
                now: `${nowMinute}:00.000Z`,
                autoSettleAfterDays: settlementSupported ? autoSettleAfterDays : null,
              }),
            },
          ];
        }
        const tombstone = tombstones.get(entry.threadId);
        if (tombstone === undefined) return [];
        return [
          {
            kind: "stub",
            threadId: tombstone.id,
            tombstone,
            depth: entry.depth,
            stubKind: resolveFamilyStubKind(tombstone, {
              isLoading: isLoadingArchive,
              hasError: archiveError !== null,
            }),
          },
        ];
      }),
    [
      archiveError,
      autoSettleAfterDays,
      entries,
      isLoadingArchive,
      nowMinute,
      settlementSupported,
      threadsById,
      tombstones,
    ],
  );

  // An archived stub is still a thread you can open, so it joins the archived
  // count. A deleted or unresolved placeholder is counted nowhere.
  const { summary, threadCount } = useMemo(() => {
    const statuses = rows.flatMap(
      (row): ReadonlyArray<ThreadFamilyRowStatus> =>
        row.kind === "thread"
          ? [row.status]
          : row.stubKind === "archived"
            ? ["archived" as const]
            : [],
    );
    return { summary: summarizeThreadFamily(statuses), threadCount: statuses.length };
  }, [rows]);
  const rootThreadId = entries[0]?.threadId;
  const rootParentMissing =
    rootThreadId !== undefined && familyIndex.missingParentById.has(rootThreadId);
  // Only for a parent pointer nothing can resolve: no shell in either
  // snapshot and no tombstone either (a server that predates tombstones, or a
  // row vacuumed out of history). Anything the tombstones cover renders as its
  // own row instead, which says the same thing in place.
  const missingParentNote = !rootParentMissing
    ? null
    : isLoadingArchive || archiveError !== null
      ? "Started by a thread that is archived or deleted."
      : "Started by a thread that has been deleted.";

  const selectThread = useCallback(
    (target: ThreadId) => {
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, target)),
      });
    },
    [environmentId, router],
  );

  if (!inFamily) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        <ListTree aria-hidden className="size-6 text-muted-foreground/60" />
        <p className="text-sm font-medium">Not in a thread family</p>
        <p className="max-w-56 text-xs text-muted-foreground">
          When an agent in this thread starts another thread, or this thread was started by one, the
          family shows here.
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col p-2">
          <div className="flex items-center gap-2 px-2 pb-1 text-[.65rem] font-medium uppercase tracking-wider text-muted-foreground">
            <span>Thread family</span>
            <span className="ml-auto font-mono normal-case text-muted-foreground/80">
              {threadCount} {threadCount === 1 ? "thread" : "threads"}
            </span>
          </div>
          {missingParentNote !== null ? (
            <p className="px-2 pb-1 text-xs text-muted-foreground">{missingParentNote}</p>
          ) : null}
          {rows.map((row) =>
            row.kind === "thread" ? (
              <ThreadFamilyRow
                key={row.threadId}
                environmentId={environmentId}
                shell={row.shell}
                depth={row.depth}
                timeLabel={row.timeLabel}
                isCurrent={row.threadId === threadId}
                providerEntryByInstanceId={providerEntryByInstanceId}
                onSelect={selectThread}
              />
            ) : (
              <ThreadFamilyStubRow
                key={row.threadId}
                threadId={row.threadId}
                title={row.tombstone.title}
                depth={row.depth}
                kind={row.stubKind}
                onSelect={selectThread}
              />
            ),
          )}
        </div>
      </ScrollArea>
      <footer className="flex items-center justify-between border-t border-border/60 px-3 py-1.5 font-mono text-[.7rem] text-muted-foreground">
        <span>{familySummaryText(summary, threadCount - summary.archived)}</span>
      </footer>
    </div>
  );
}
