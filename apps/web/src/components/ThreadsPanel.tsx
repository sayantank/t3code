/**
 * Threads right-panel surface: the family of the active thread, meaning the
 * thread that started it and every thread started from it, however deep.
 *
 * The family is derived on the client from each thread's parent pointer over
 * the environment's live shells plus its archived ones, so an archived thread
 * still roots (or joins) its family, marked as archived and openable wherever
 * the server can serve archived detail. A thread the snapshot no longer
 * carries at all keeps its place as a tombstone stub. A deleted thread is a
 * placeholder that cannot open, but the threads it started stay attached below
 * it instead of leading a headless list. One subscription covers the whole
 * family: rows are memoized on their shell, which keeps identity across
 * snapshots, so an unrelated thread's activity never repaints this list.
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
  threadFamilyIndexEqual,
  type ThreadFamilyIndex,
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
import { memo, useCallback, useMemo, useRef } from "react";

import { cn } from "~/lib/utils";
import { ScrollArea } from "~/components/ui/scroll-area";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import { useArchivedThreadSnapshots } from "../lib/archivedThreadsState";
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
import {
  resolveSidebarThreadStatus,
  sidebarStatusVisuals,
  type SidebarThreadStatus,
} from "./Sidebar.logic";
import { ThreadWorktreeIndicator } from "./ThreadStatusIndicators";
import {
  familyFooterText,
  mergeFamilyShells,
  resolveFamilyRowSource,
  type ThreadFamilyStubKind,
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
    dimmed and says only "Archived": it has no live status, and it opens only
    where the server can serve archived detail. Everything renders from flat
    props, so a row repaints only when its own thread changes (the provider map
    is derived once by the panel and keeps its identity until the environment's
    provider config changes). */
const ThreadFamilyRow = memo(function ThreadFamilyRow({
  environmentId,
  shell,
  depth,
  timeLabel,
  isCurrent,
  canOpenArchived,
  providerEntryByInstanceId,
  onSelect,
}: {
  environmentId: EnvironmentId;
  shell: OrchestrationThreadShell;
  depth: number;
  timeLabel: string;
  isCurrent: boolean;
  canOpenArchived: boolean;
  providerEntryByInstanceId: ReadonlyMap<string, ProviderInstanceEntry>;
  onSelect: (threadId: ThreadId) => void;
}) {
  const isArchived = shell.archivedAt !== null;
  const isInert = isArchived && !canOpenArchived;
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
  const content = (
    <>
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
    </>
  );
  const style = { paddingLeft: `${0.5 + Math.min(depth, 4) * 0.75}rem` };

  if (isInert) {
    return (
      <div style={style} className="flex w-full flex-col rounded-md py-1.5 pr-2 text-left">
        {content}
      </div>
    );
  }
  return (
    <button
      type="button"
      // The current thread stays focusable (disabling it would drop it out of
      // the tab order) and simply does nothing when activated.
      onClick={isCurrent ? undefined : () => onSelect(shell.id)}
      {...(isCurrent ? { "aria-current": true as const } : {})}
      style={style}
      className={cn(
        "flex w-full flex-col rounded-md py-1.5 pr-2 text-left",
        isCurrent ? "bg-accent/50" : "hover:bg-accent/40",
      )}
    >
      {content}
    </button>
  );
});

const STUB_LABEL: Record<ThreadFamilyStubKind, string> = {
  archived: "Archived",
  deleted: "Deleted",
  unknown: "Archived or deleted",
};

/** A thread that is gone from the snapshot but still holds the family
    together. One line, because there is no live data to put under the title:
    the title and what happened to it. An archived stub opens where the server
    can serve archived detail; anything else is an inert placeholder. */
const ThreadFamilyStubRow = memo(function ThreadFamilyStubRow({
  threadId,
  title,
  depth,
  kind,
  canOpenArchived,
  onSelect,
}: {
  threadId: ThreadId;
  title: string;
  depth: number;
  kind: ThreadFamilyStubKind;
  canOpenArchived: boolean;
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

  if (kind !== "archived" || !canOpenArchived) {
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

type ThreadFamilyRow =
  | {
      readonly kind: "thread";
      readonly threadId: ThreadId;
      readonly shell: OrchestrationThreadShell;
      readonly depth: number;
      readonly timeLabel: string;
      readonly status: SidebarThreadStatus;
    }
  | {
      readonly kind: "stub";
      readonly threadId: ThreadId;
      readonly tombstone: OrchestrationThreadTombstone;
      readonly depth: number;
      readonly stubKind: ThreadFamilyStubKind;
    };

interface MergedFamily {
  readonly familyIndex: ThreadFamilyIndex;
  readonly threadsById: ReadonlyMap<ThreadId, OrchestrationThreadShell>;
}

/** Reference equality per entry: shells are immutable, so an unchanged
    snapshot yields the same objects and the merged map can keep its identity. */
function sameShellIndex(
  previous: ReadonlyMap<ThreadId, OrchestrationThreadShell>,
  next: ReadonlyMap<ThreadId, OrchestrationThreadShell>,
): boolean {
  if (previous.size !== next.size) return false;
  for (const [threadId, shell] of previous) {
    if (next.get(threadId) !== shell) return false;
  }
  return true;
}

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
  // Only the resting rows print a time, and they print it relative, so the
  // panel re-renders once a minute to keep those labels honest.
  const nowMinute = useNowMinute();
  const serverConfig = useServerConfigs().get(environmentId);
  // Opening an archived thread needs a server that can serve its detail. Older
  // servers drop archived threads from the snapshot and have no read path, so
  // their archived rows render the same and simply do not navigate.
  const canOpenArchived = serverConfig?.environment.capabilities.archivedThreadDetail === true;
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
  const { snapshots: archivedSnapshots } = useArchivedThreadSnapshots(archiveEnvironmentIds);
  const archivedShells =
    archivedSnapshots.find((entry) => entry.environmentId === environmentId)?.snapshot.threads ??
    NO_ARCHIVED_SHELLS;

  // The live index already carries the snapshot's tombstones as connectors;
  // rebuilding over the archived shells has to bring them along, minus the
  // ones the fetch resolved into full shells (buildThreadFamilyIndex drops a
  // connector whose id is a real member).
  //
  // The live index changes identity on every shell event, so the rebuild is
  // held to what actually changed: an unchanged family shape reuses the last
  // index (and, when the shells are the same objects too, the last map), which
  // keeps the family listing and the row memos from churning on activity in
  // unrelated threads.
  const mergedRef = useRef<MergedFamily | null>(null);
  const { familyIndex, threadsById } = useMemo((): MergedFamily => {
    if (archivedShells.length === 0) {
      return { familyIndex: liveFamilyIndex, threadsById: liveThreadsById };
    }
    const shells = mergeFamilyShells(liveThreadsById, archivedShells);
    const nextIndex = buildThreadFamilyIndex(shells, [...tombstones.values()]);
    const nextThreadsById = new Map(shells.map((shell) => [shell.id, shell] as const));
    const previous = mergedRef.current;
    const merged: MergedFamily =
      previous === null
        ? { familyIndex: nextIndex, threadsById: nextThreadsById }
        : {
            familyIndex: threadFamilyIndexEqual(previous.familyIndex, nextIndex)
              ? previous.familyIndex
              : nextIndex,
            threadsById: sameShellIndex(previous.threadsById, nextThreadsById)
              ? previous.threadsById
              : nextThreadsById,
          };
    mergedRef.current = merged;
    return merged;
  }, [archivedShells, liveFamilyIndex, liveThreadsById, tombstones]);

  const entries = useMemo(() => listThreadFamily(familyIndex, threadId), [familyIndex, threadId]);
  const inFamily = isThreadInFamily(familyIndex, threadId);

  // One row per family entry, rendered from the live shell, the archived
  // snapshot's fuller shell (branch and PR included), or the tombstone stub,
  // whichever resolveFamilyRowSource picks. An entry that resolves to nothing
  // has not loaded yet and is skipped rather than rendered blank; the list
  // catches up on the next snapshot.
  const rows = useMemo(
    () =>
      entries.flatMap((entry): ReadonlyArray<ThreadFamilyRow> => {
        const source = resolveFamilyRowSource(
          threadsById.get(entry.threadId),
          tombstones.get(entry.threadId),
        );
        if (source === null) return [];
        if (source.kind === "stub") {
          return [
            {
              kind: "stub",
              threadId: entry.threadId,
              tombstone: source.tombstone,
              depth: entry.depth,
              stubKind: source.stubKind,
            },
          ];
        }
        const shell = source.shell;
        return [
          {
            kind: "thread",
            threadId: shell.id,
            shell,
            depth: entry.depth,
            // Formatted here, not in the row: the minute tick lives on this
            // subscription, so rows keep taking a plain string prop.
            timeLabel: formatRelativeTimeLabel(shell.latestUserMessageAt ?? shell.updatedAt),
            status: resolveSidebarThreadStatus(shell),
          },
        ];
      }),
    // nowMinute is not read here: it is the minute tick that re-derives the
    // relative time labels above, which are otherwise a pure function of an
    // unchanged shell.
    [entries, nowMinute, threadsById, tombstones],
  );

  // An archived stub is still a thread, so it joins the archived count. A
  // deleted or unattributed placeholder is counted nowhere.
  const { footerText, threadCount } = useMemo(() => {
    const liveStatuses: SidebarThreadStatus[] = [];
    let archivedCount = 0;
    for (const row of rows) {
      if (row.kind === "thread") {
        if (row.shell.archivedAt !== null) archivedCount += 1;
        else liveStatuses.push(row.status);
      } else if (row.stubKind === "archived") {
        archivedCount += 1;
      }
    }
    return {
      footerText: familyFooterText(liveStatuses, archivedCount),
      threadCount: liveStatuses.length + archivedCount,
    };
  }, [rows]);
  const rootThreadId = entries[0]?.threadId;
  const rootParentMissing =
    rootThreadId !== undefined && familyIndex.missingParentById.has(rootThreadId);
  // Only for a parent pointer nothing can resolve: no shell in either
  // snapshot and no tombstone either (a server that predates tombstones, or a
  // row vacuumed out of history). With nothing left that names the reason, the
  // note says both rather than guessing one. Anything the tombstones cover
  // renders as its own row instead, which says the same thing in place.
  const missingParentNote = rootParentMissing
    ? "Started by a thread that is archived or deleted."
    : null;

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
                canOpenArchived={canOpenArchived}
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
                canOpenArchived={canOpenArchived}
                onSelect={selectThread}
              />
            ),
          )}
        </div>
      </ScrollArea>
      <footer className="flex items-center justify-between border-t border-border/60 px-3 py-1.5 font-mono text-[.7rem] text-muted-foreground">
        <span>{footerText}</span>
      </footer>
    </div>
  );
}
