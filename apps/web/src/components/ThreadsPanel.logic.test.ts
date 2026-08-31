import type { OrchestrationThreadShell, OrchestrationThreadTombstone } from "@t3tools/contracts";
import { ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { familyFooterText, mergeFamilyShells, resolveFamilyRowSource } from "./ThreadsPanel.logic";

const NOW = "2026-04-10T00:00:00.000Z";

function shell(overrides: Partial<OrchestrationThreadShell> = {}): OrchestrationThreadShell {
  return {
    id: ThreadId.make("thread-1"),
    projectId: ProjectId.make("project-1"),
    title: "Child thread",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "main",
    worktreePath: null,
    latestTurn: null,
    session: null,
    createdAt: "2026-04-09T00:00:00.000Z",
    updatedAt: "2026-04-09T00:00:00.000Z",
    archivedAt: null,
    settledAt: null,
    settledOverride: null,
    latestUserMessageAt: "2026-04-09T00:00:00.000Z",
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...overrides,
  } as OrchestrationThreadShell;
}

function tombstone(
  overrides: Partial<OrchestrationThreadTombstone> = {},
): OrchestrationThreadTombstone {
  return {
    id: ThreadId.make("thread-1"),
    projectId: ProjectId.make("project-1"),
    sourceThreadId: null,
    title: "Gone thread",
    createdAt: "2026-04-09T00:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    ...overrides,
  } as OrchestrationThreadTombstone;
}

describe("resolveFamilyRowSource", () => {
  it("renders the shell when nothing removed the thread", () => {
    const live = shell();
    expect(resolveFamilyRowSource(live, undefined)).toEqual({ kind: "thread", shell: live });
  });

  it("takes the stub label from the stamp the server set", () => {
    expect(resolveFamilyRowSource(undefined, tombstone({ archivedAt: NOW }))).toMatchObject({
      kind: "stub",
      stubKind: "archived",
    });
    expect(resolveFamilyRowSource(undefined, tombstone({ deletedAt: NOW }))).toMatchObject({
      kind: "stub",
      stubKind: "deleted",
    });
  });

  it("says both instead of guessing when the stub carries no reason", () => {
    expect(resolveFamilyRowSource(undefined, tombstone())).toMatchObject({ stubKind: "unknown" });
  });

  it("puts a stamped delete ahead of a stale archived shell", () => {
    const stale = shell({ archivedAt: "2026-04-09T18:00:00.000Z" });
    expect(resolveFamilyRowSource(stale, tombstone({ deletedAt: NOW }))).toMatchObject({
      kind: "stub",
      stubKind: "deleted",
    });
  });

  it("renders nothing for an entry that has not loaded", () => {
    expect(resolveFamilyRowSource(undefined, undefined)).toBe(null);
  });
});

describe("familyFooterText", () => {
  it("counts monitoring as working and everything the user must answer as attention", () => {
    expect(
      familyFooterText(["working", "monitoring", "approval", "input", "failed", "ready"], 0),
    ).toBe("2 working · 3 need attention");
  });

  it("omits the parts that are zero", () => {
    expect(familyFooterText(["working", "ready"], 0)).toBe("1 working");
    expect(familyFooterText(["approval"], 0)).toBe("1 need attention");
  });

  it("adds archived threads after the live counts", () => {
    expect(familyFooterText(["working"], 2)).toBe("1 working · 2 archived");
  });

  it("falls back to all idle when the live threads have nothing to report", () => {
    expect(familyFooterText(["ready", "ready"], 0)).toBe("All idle");
    expect(familyFooterText(["ready"], 1)).toBe("All idle · 1 archived");
    expect(familyFooterText([], 0)).toBe("All idle");
  });

  it("does not claim idle when the family is archived through and through", () => {
    expect(familyFooterText([], 3)).toBe("3 archived");
  });
});

describe("mergeFamilyShells", () => {
  it("adds archived shells the live snapshot does not have", () => {
    const live = shell({ id: ThreadId.make("live-1") });
    const archived = shell({ id: ThreadId.make("archived-1"), archivedAt: NOW });
    expect(mergeFamilyShells(new Map([[live.id, live]]), [archived])).toEqual([live, archived]);
  });

  it("keeps the live shell when a thread is in both", () => {
    const live = shell({ id: ThreadId.make("thread-1"), title: "Unarchived again" });
    const stale = shell({ id: ThreadId.make("thread-1"), title: "Stale", archivedAt: NOW });
    expect(mergeFamilyShells(new Map([[live.id, live]]), [stale])).toEqual([live]);
  });
});
