import type { OrchestrationThreadShell } from "@t3tools/contracts";
import { ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  mergeFamilyShells,
  resolveFamilyStubKind,
  resolveThreadFamilyRowStatus,
  summarizeThreadFamily,
  type ThreadFamilyRowStatus,
} from "./ThreadsPanel.logic";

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

const options = { now: NOW, autoSettleAfterDays: null };

describe("resolveThreadFamilyRowStatus", () => {
  it("puts a pending approval ahead of a running session", () => {
    expect(
      resolveThreadFamilyRowStatus(
        shell({ hasPendingApprovals: true, session: { status: "running" } as never }),
        options,
      ),
    ).toBe("approval");
  });

  it("reports pending user input", () => {
    expect(resolveThreadFamilyRowStatus(shell({ hasPendingUserInput: true }), options)).toBe(
      "input",
    );
  });

  it("reports a live session and lingering background work as working", () => {
    expect(
      resolveThreadFamilyRowStatus(shell({ session: { status: "running" } as never }), options),
    ).toBe("working");
    expect(resolveThreadFamilyRowStatus(shell({ backgroundLiveness: "monitoring" }), options)).toBe(
      "working",
    );
  });

  it("reports a failed session", () => {
    expect(
      resolveThreadFamilyRowStatus(shell({ session: { status: "error" } as never }), options),
    ).toBe("failed");
  });

  it("reports an archived thread as inert, whatever it was doing", () => {
    expect(
      resolveThreadFamilyRowStatus(
        shell({ archivedAt: "2026-04-09T18:00:00.000Z", hasPendingApprovals: true }),
        options,
      ),
    ).toBe("archived");
  });

  it("splits a resting thread into settled and idle", () => {
    expect(
      resolveThreadFamilyRowStatus(
        shell({ settledOverride: "settled", settledAt: "2026-04-09T12:00:00.000Z" }),
        options,
      ),
    ).toBe("settled");
    expect(resolveThreadFamilyRowStatus(shell(), options)).toBe("idle");
  });
});

describe("summarizeThreadFamily", () => {
  it("counts everything that needs an answer as attention, and archived on its own", () => {
    const statuses: ReadonlyArray<ThreadFamilyRowStatus> = [
      "working",
      "working",
      "approval",
      "input",
      "failed",
      "settled",
      "idle",
      "archived",
    ];
    expect(summarizeThreadFamily(statuses)).toEqual({
      working: 2,
      attention: 3,
      settled: 1,
      archived: 1,
    });
  });

  it("counts nothing for an empty family", () => {
    expect(summarizeThreadFamily([])).toEqual({
      working: 0,
      attention: 0,
      settled: 0,
      archived: 0,
    });
  });
});

describe("resolveFamilyStubKind", () => {
  const settled = { isLoading: false, hasError: false };

  it("takes the reason from the stamp the server set", () => {
    expect(resolveFamilyStubKind({ archivedAt: NOW, deletedAt: null }, settled)).toBe("archived");
    expect(resolveFamilyStubKind({ archivedAt: null, deletedAt: NOW }, settled)).toBe("deleted");
  });

  it("reads an unstamped stub as deleted once the archive fetch has settled", () => {
    expect(resolveFamilyStubKind({ archivedAt: null, deletedAt: null }, settled)).toBe("deleted");
  });

  it("says so instead of guessing while the archive fetch is unavailable", () => {
    expect(
      resolveFamilyStubKind({ archivedAt: null, deletedAt: null }, { ...settled, isLoading: true }),
    ).toBe("unavailable");
    expect(
      resolveFamilyStubKind({ archivedAt: null, deletedAt: null }, { ...settled, hasError: true }),
    ).toBe("unavailable");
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
