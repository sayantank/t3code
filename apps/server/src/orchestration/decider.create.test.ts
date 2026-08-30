import {
  CommandId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationReadModel,
} from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { decideOrchestrationCommand } from "./decider.ts";

const CREATED_AT = "2026-01-01T00:00:00.000Z";

const readModel: OrchestrationReadModel = {
  snapshotSequence: 1,
  projects: [
    {
      id: ProjectId.make("project-target"),
      title: "Target project",
      workspaceRoot: "/tmp/project-target",
      defaultModelSelection: null,
      scripts: [],
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      deletedAt: null,
    },
  ],
  threads: [],
  updatedAt: CREATED_AT,
};

const makeCommand = (threadId: string) => ({
  type: "thread.create" as const,
  commandId: CommandId.make(`cmd-${threadId}`),
  threadId: ThreadId.make(threadId),
  projectId: ProjectId.make("project-target"),
  title: "Spawned thread",
  modelSelection: {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
  },
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
  branch: null,
  worktreePath: null,
  createdAt: CREATED_AT,
});

it.layer(NodeServices.layer)("thread creation decider", (it) => {
  it.effect("copies sourceThreadId only when the command carries it", () =>
    Effect.gen(function* () {
      const sourceThreadId = ThreadId.make("thread-source-other-project");
      const withSourceResult = yield* decideOrchestrationCommand({
        command: {
          ...makeCommand("thread-with-source"),
          sourceThreadId,
        },
        readModel,
      });
      const withSource = Array.isArray(withSourceResult) ? withSourceResult[0] : withSourceResult;

      expect(withSource?.type).toBe("thread.created");
      if (withSource?.type === "thread.created") {
        expect(withSource.payload.sourceThreadId).toBe(sourceThreadId);
      }

      const withoutSourceResult = yield* decideOrchestrationCommand({
        command: makeCommand("thread-without-source"),
        readModel,
      });
      const withoutSource = Array.isArray(withoutSourceResult)
        ? withoutSourceResult[0]
        : withoutSourceResult;

      expect(withoutSource?.type).toBe("thread.created");
      if (withoutSource?.type === "thread.created") {
        expect(Object.prototype.hasOwnProperty.call(withoutSource.payload, "sourceThreadId")).toBe(
          false,
        );
      }
    }),
  );
});
