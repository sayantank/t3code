import { ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildThreadFamilyIndex,
  EMPTY_THREAD_FAMILY_INDEX,
  isThreadInFamily,
  listThreadFamily,
  threadFamilyIndexEqual,
  type ThreadFamilyMember,
} from "./threadTree.ts";

function thread(
  id: string,
  sourceThreadId?: string | null,
  createdAt = "2026-08-01T00:00:00.000Z",
): ThreadFamilyMember {
  return {
    id: ThreadId.make(id),
    sourceThreadId: sourceThreadId == null ? sourceThreadId : ThreadId.make(sourceThreadId),
    createdAt,
  };
}

describe("buildThreadFamilyIndex", () => {
  it("returns the shared empty index for empty input and threads without parent pointers", () => {
    expect(buildThreadFamilyIndex([])).toBe(EMPTY_THREAD_FAMILY_INDEX);
    expect(buildThreadFamilyIndex([thread("a"), thread("b", null)])).toBe(
      EMPTY_THREAD_FAMILY_INDEX,
    );
    expect(Object.isFrozen(EMPTY_THREAD_FAMILY_INDEX)).toBe(true);
  });

  it("orders loaded children by creation time and then id", () => {
    const byCreation = buildThreadFamilyIndex([
      thread("parent"),
      thread("later", "parent", "2026-08-02T00:00:00.000Z"),
      thread("earlier", "parent", "2026-08-01T00:00:00.000Z"),
    ]);
    expect(byCreation.childrenById.get(ThreadId.make("parent"))).toEqual(["earlier", "later"]);

    const byId = buildThreadFamilyIndex([
      thread("parent"),
      thread("b", "parent"),
      thread("a", "parent"),
    ]);
    expect(byId.childrenById.get(ThreadId.make("parent"))).toEqual(["a", "b"]);
  });

  it("lists a depth-two family in preorder from every member", () => {
    const index = buildThreadFamilyIndex([
      thread("root"),
      thread("middle", "root"),
      thread("leaf", "middle"),
    ]);
    const expected = [
      { threadId: "root", depth: 0 },
      { threadId: "middle", depth: 1 },
      { threadId: "leaf", depth: 2 },
    ];

    for (const threadId of ["root", "middle", "leaf"]) {
      expect(listThreadFamily(index, ThreadId.make(threadId))).toEqual(expected);
    }
  });

  it("keeps an unresolved parent pointer while treating its child as a root", () => {
    const childId = ThreadId.make("child");
    const missingId = ThreadId.make("missing");
    const index = buildThreadFamilyIndex([thread("child", "missing")]);

    expect(index.missingParentById.get(childId)).toBe(missingId);
    expect(listThreadFamily(index, childId)).toEqual([{ threadId: childId, depth: 0 }]);
    expect(isThreadInFamily(index, childId)).toBe(true);
  });

  it("connects live descendants through a connector", () => {
    const rootId = ThreadId.make("root");
    const middleId = ThreadId.make("middle");
    const leafId = ThreadId.make("leaf");
    const index = buildThreadFamilyIndex(
      [thread("root"), thread("leaf", "middle")],
      [thread("middle", "root")],
    );

    expect(listThreadFamily(index, leafId)).toEqual([
      { threadId: rootId, depth: 0 },
      { threadId: middleId, depth: 1 },
      { threadId: leafId, depth: 2 },
    ]);
    expect(index.connectorIds).toEqual(new Set([middleId]));
    expect(index.missingParentById.size).toBe(0);
    expect(isThreadInFamily(index, middleId)).toBe(false);
    expect(isThreadInFamily(index, leafId)).toBe(true);
  });

  it("keeps a connector's missing grandparent pointer", () => {
    const connectorId = ThreadId.make("connector");
    const missingId = ThreadId.make("missing");
    const childId = ThreadId.make("child");
    const index = buildThreadFamilyIndex(
      [thread("child", "connector")],
      [thread("connector", "missing")],
    );

    expect(index.parentById.get(childId)).toBe(connectorId);
    expect(index.missingParentById.get(connectorId)).toBe(missingId);
    expect(listThreadFamily(index, childId)).toEqual([
      { threadId: connectorId, depth: 0 },
      { threadId: childId, depth: 1 },
    ]);
  });

  it("treats a connector duplicate as live", () => {
    const duplicateId = ThreadId.make("duplicate");
    const index = buildThreadFamilyIndex(
      [thread("duplicate"), thread("child", "duplicate")],
      [thread("duplicate", "missing")],
    );

    expect(index.connectorIds.has(duplicateId)).toBe(false);
    expect(index.missingParentById.has(duplicateId)).toBe(false);
  });

  it("drops every link in a two-node cycle and a self-pointer", () => {
    const a = ThreadId.make("a");
    const b = ThreadId.make("b");
    const cycle = buildThreadFamilyIndex([thread("a", "b"), thread("b", "a")]);

    expect(cycle.parentById.size).toBe(0);
    expect(cycle.childrenById.size).toBe(0);
    expect(cycle.missingParentById.size).toBe(0);
    expect(listThreadFamily(cycle, a)).toEqual([{ threadId: a, depth: 0 }]);
    expect(listThreadFamily(cycle, b)).toEqual([{ threadId: b, depth: 0 }]);

    const self = buildThreadFamilyIndex([thread("self", "self")]);
    const selfId = ThreadId.make("self");
    expect(self.parentById.size).toBe(0);
    expect(self.childrenById.size).toBe(0);
    expect(self.missingParentById.size).toBe(0);
    expect(listThreadFamily(self, selfId)).toEqual([{ threadId: selfId, depth: 0 }]);

    const malformedCycle = {
      parentById: new Map([
        [a, b],
        [b, a],
      ]),
      childrenById: new Map(),
      missingParentById: new Map(),
      connectorIds: new Set<ThreadId>(),
    };
    expect(listThreadFamily(malformedCycle, a)).toEqual([{ threadId: a, depth: 0 }]);
  });
});

describe("threadFamilyIndexEqual", () => {
  it("compares parent links, child membership, and child order", () => {
    const original = buildThreadFamilyIndex([
      thread("root"),
      thread("a", "root", "2026-08-01T00:00:00.000Z"),
      thread("b", "root", "2026-08-02T00:00:00.000Z"),
    ]);
    const rebuilt = buildThreadFamilyIndex([
      thread("root"),
      thread("a", "root", "2026-08-01T00:00:00.000Z"),
      thread("b", "root", "2026-08-02T00:00:00.000Z"),
    ]);
    const childAdded = buildThreadFamilyIndex([
      thread("root"),
      thread("a", "root", "2026-08-01T00:00:00.000Z"),
      thread("b", "root", "2026-08-02T00:00:00.000Z"),
      thread("c", "root", "2026-08-03T00:00:00.000Z"),
    ]);
    const orderChanged = buildThreadFamilyIndex([
      thread("root"),
      thread("a", "root", "2026-08-03T00:00:00.000Z"),
      thread("b", "root", "2026-08-02T00:00:00.000Z"),
    ]);

    expect(threadFamilyIndexEqual(original, rebuilt)).toBe(true);
    expect(threadFamilyIndexEqual(original, childAdded)).toBe(false);
    expect(threadFamilyIndexEqual(original, orderChanged)).toBe(false);
  });

  it("detects connector membership changes", () => {
    const live = [thread("root"), thread("leaf", "middle")];
    const withConnector = buildThreadFamilyIndex(live, [thread("middle", "root")]);
    const withoutConnector = buildThreadFamilyIndex(live);

    expect(threadFamilyIndexEqual(withConnector, withoutConnector)).toBe(false);
    expect(
      threadFamilyIndexEqual(
        withConnector,
        buildThreadFamilyIndex(live, [thread("middle", "root")]),
      ),
    ).toBe(true);
  });
});

describe("isThreadInFamily", () => {
  it("returns false for an unrelated thread", () => {
    const index = buildThreadFamilyIndex([thread("root"), thread("child", "root")]);

    expect(isThreadInFamily(index, ThreadId.make("unrelated"))).toBe(false);
  });
});
