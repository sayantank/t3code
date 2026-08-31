import { describe, expect, it } from "vite-plus/test";

import { ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import type { OrchestrationShellSnapshot, OrchestrationShellStreamEvent } from "@t3tools/contracts";

import { applyShellStreamEvent } from "./shellReducer.ts";

const baseSnapshot: OrchestrationShellSnapshot = {
  snapshotSequence: 0,
  projects: [],
  threads: [],
  updatedAt: "2026-04-01T00:00:00.000Z",
};

const stubProject = {
  id: ProjectId.make("project-1"),
  title: "Test Project",
  workspaceRoot: "/workspace/test",
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-04-01T00:00:00.000Z",
  updatedAt: "2026-04-01T00:00:00.000Z",
} as const;

const stubThread = {
  id: ThreadId.make("thread-1"),
  projectId: ProjectId.make("project-1"),
  title: "Test Thread",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
  branch: null,
  worktreePath: null,
  latestTurn: null,
  createdAt: "2026-04-01T00:00:00.000Z",
  updatedAt: "2026-04-01T00:00:00.000Z",
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  latestUserMessageAt: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  hasActionableProposedPlan: false,
  session: null,
} as const;

describe("applyShellStreamEvent", () => {
  it("ignores stale project upserts without mutating the snapshot", () => {
    const snapshotWithProject: OrchestrationShellSnapshot = {
      ...baseSnapshot,
      snapshotSequence: 4,
      projects: [stubProject],
    };

    for (const sequence of [3, 4]) {
      const next = applyShellStreamEvent(snapshotWithProject, {
        kind: "project-upserted",
        sequence,
        project: { ...stubProject, title: "Stale Title" },
      });

      expect(next).toBe(snapshotWithProject);
      expect(next.snapshotSequence).toBe(4);
      expect(next.projects[0]?.title).toBe("Test Project");
    }
  });

  describe("project-upserted", () => {
    it("adds a new project", () => {
      const event: OrchestrationShellStreamEvent = {
        kind: "project-upserted",
        sequence: 1,
        project: stubProject,
      };

      const next = applyShellStreamEvent(baseSnapshot, event);

      expect(next.projects).toHaveLength(1);
      expect(next.projects[0]?.id).toBe("project-1");
      expect(next.snapshotSequence).toBe(1);
    });

    it("updates an existing project", () => {
      const snapshotWithProject: OrchestrationShellSnapshot = {
        ...baseSnapshot,
        projects: [stubProject],
      };

      const updatedProject = { ...stubProject, title: "Updated Title" };
      const event: OrchestrationShellStreamEvent = {
        kind: "project-upserted",
        sequence: 2,
        project: updatedProject,
      };

      const next = applyShellStreamEvent(snapshotWithProject, event);

      expect(next.projects).toHaveLength(1);
      expect(next.projects[0]?.title).toBe("Updated Title");
      expect(next.snapshotSequence).toBe(2);
    });
  });

  describe("project-removed", () => {
    it("removes a project by id", () => {
      const snapshotWithProject: OrchestrationShellSnapshot = {
        ...baseSnapshot,
        projects: [stubProject],
      };

      const event: OrchestrationShellStreamEvent = {
        kind: "project-removed",
        sequence: 3,
        projectId: ProjectId.make("project-1"),
      };

      const next = applyShellStreamEvent(snapshotWithProject, event);

      expect(next.projects).toHaveLength(0);
      expect(next.snapshotSequence).toBe(3);
    });
  });

  describe("thread-upserted", () => {
    it("adds a new thread", () => {
      const event: OrchestrationShellStreamEvent = {
        kind: "thread-upserted",
        sequence: 4,
        thread: stubThread,
      };

      const next = applyShellStreamEvent(baseSnapshot, event);

      expect(next.threads).toHaveLength(1);
      expect(next.threads[0]?.id).toBe("thread-1");
      expect(next.snapshotSequence).toBe(4);
    });

    it("updates an existing thread", () => {
      const snapshotWithThread: OrchestrationShellSnapshot = {
        ...baseSnapshot,
        threads: [stubThread],
      };

      const updatedThread = { ...stubThread, title: "Updated Thread" };
      const event: OrchestrationShellStreamEvent = {
        kind: "thread-upserted",
        sequence: 5,
        thread: updatedThread,
      };

      const next = applyShellStreamEvent(snapshotWithThread, event);

      expect(next.threads).toHaveLength(1);
      expect(next.threads[0]?.title).toBe("Updated Thread");
    });

    it("drops a retained tombstone when its live thread returns", () => {
      const snapshotWithTombstone: OrchestrationShellSnapshot = {
        ...baseSnapshot,
        referencedTombstones: [
          {
            id: stubThread.id,
            projectId: stubThread.projectId,
            sourceThreadId: null,
            title: stubThread.title,
            createdAt: stubThread.createdAt,
            archivedAt: null,
            deletedAt: null,
          },
        ],
      };

      const next = applyShellStreamEvent(snapshotWithTombstone, {
        kind: "thread-upserted",
        sequence: 5,
        thread: stubThread,
      });

      expect(next.referencedTombstones).toEqual([]);
    });
  });

  describe("thread-removed", () => {
    it("removes a thread by id", () => {
      const snapshotWithThread: OrchestrationShellSnapshot = {
        ...baseSnapshot,
        threads: [stubThread],
      };

      const event: OrchestrationShellStreamEvent = {
        kind: "thread-removed",
        sequence: 6,
        threadId: ThreadId.make("thread-1"),
      };

      const next = applyShellStreamEvent(snapshotWithThread, event);

      expect(next.threads).toHaveLength(0);
      expect(next.snapshotSequence).toBe(6);
    });

    it("retains a referenced parent as a tombstone", () => {
      const child = {
        ...stubThread,
        id: ThreadId.make("thread-2"),
        sourceThreadId: stubThread.id,
        title: "Child Thread",
      };
      const snapshotWithFamily: OrchestrationShellSnapshot = {
        ...baseSnapshot,
        threads: [stubThread, child],
      };

      const next = applyShellStreamEvent(snapshotWithFamily, {
        kind: "thread-removed",
        sequence: 6,
        threadId: stubThread.id,
      });

      expect(next.threads).toEqual([child]);
      expect(next.referencedTombstones).toEqual([
        {
          id: stubThread.id,
          projectId: stubThread.projectId,
          sourceThreadId: null,
          title: stubThread.title,
          createdAt: stubThread.createdAt,
          archivedAt: null,
          deletedAt: null,
        },
      ]);
    });

    it("retains a parent reached transitively through a tombstone", () => {
      const root = { ...stubThread, id: ThreadId.make("thread-a"), title: "Root" };
      const removedParent = {
        ...stubThread,
        id: ThreadId.make("thread-b"),
        sourceThreadId: root.id,
        title: "Removed Parent",
      };
      const connector = {
        id: ThreadId.make("thread-c"),
        projectId: stubThread.projectId,
        sourceThreadId: removedParent.id,
        title: "Connector",
        createdAt: stubThread.createdAt,
        archivedAt: stubThread.updatedAt,
        deletedAt: null,
      };
      const leaf = {
        ...stubThread,
        id: ThreadId.make("thread-d"),
        sourceThreadId: connector.id,
        title: "Leaf",
      };
      const snapshot: OrchestrationShellSnapshot = {
        ...baseSnapshot,
        threads: [root, removedParent, leaf],
        referencedTombstones: [connector],
      };

      const next = applyShellStreamEvent(snapshot, {
        kind: "thread-removed",
        sequence: 6,
        threadId: removedParent.id,
        reason: "archived",
      });

      expect(next.threads).toEqual([root, leaf]);
      expect(next.referencedTombstones?.map((tombstone) => tombstone.id)).toEqual([
        connector.id,
        removedParent.id,
      ]);
      expect(next.referencedTombstones?.[1]).toEqual({
        id: removedParent.id,
        projectId: removedParent.projectId,
        sourceThreadId: root.id,
        title: removedParent.title,
        createdAt: removedParent.createdAt,
        archivedAt: removedParent.updatedAt,
        deletedAt: null,
      });
    });

    it("updates an archived tombstone when the thread is later deleted", () => {
      const parentId = ThreadId.make("thread-parent");
      const archivedAt = "2026-03-01T00:00:00.000Z";
      const deletedAt = "2026-04-01T00:00:00.000Z";
      const child = { ...stubThread, sourceThreadId: parentId };
      const snapshot: OrchestrationShellSnapshot = {
        ...baseSnapshot,
        updatedAt: deletedAt,
        threads: [child],
        referencedTombstones: [
          {
            id: parentId,
            projectId: stubThread.projectId,
            sourceThreadId: null,
            title: "Archived Parent",
            createdAt: stubThread.createdAt,
            archivedAt,
            deletedAt: null,
          },
        ],
      };

      const next = applyShellStreamEvent(snapshot, {
        kind: "thread-removed",
        sequence: 6,
        threadId: parentId,
        reason: "deleted",
      });

      expect(next.referencedTombstones).toEqual([
        {
          id: parentId,
          projectId: stubThread.projectId,
          sourceThreadId: null,
          title: "Archived Parent",
          createdAt: stubThread.createdAt,
          archivedAt: null,
          deletedAt,
        },
      ]);
    });

    it("stamps a reasoned removal from the removed shell", () => {
      const child = { ...stubThread, id: ThreadId.make("thread-2"), sourceThreadId: stubThread.id };
      const next = applyShellStreamEvent(
        { ...baseSnapshot, threads: [stubThread, child] },
        {
          kind: "thread-removed",
          sequence: 6,
          threadId: stubThread.id,
          reason: "archived",
        },
      );

      expect(next.referencedTombstones?.[0]?.archivedAt).toBe(stubThread.updatedAt);
      expect(next.referencedTombstones?.[0]?.deletedAt).toBeNull();
    });

    it("does not retain an unreferenced thread", () => {
      const next = applyShellStreamEvent(
        { ...baseSnapshot, threads: [stubThread] },
        {
          kind: "thread-removed",
          sequence: 6,
          threadId: stubThread.id,
        },
      );

      expect(next.referencedTombstones).toBeUndefined();
    });
  });

  it("returns original snapshot for unrecognized event kinds", () => {
    const unknownEvent = { kind: "unknown-future-event", sequence: 99 } as any;
    const next = applyShellStreamEvent(baseSnapshot, unknownEvent);
    expect(next).toBe(baseSnapshot);
  });
});
