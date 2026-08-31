import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationReadModel,
} from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { decideOrchestrationCommand } from "./decider.ts";

const NOW = "2026-01-01T00:00:00.000Z";
const THREAD_ID = ThreadId.make("thread-1");

function makeReadModel(archivedAt: string | null): OrchestrationReadModel {
  return {
    snapshotSequence: 0,
    projects: [],
    threads: [
      {
        id: THREAD_ID,
        projectId: ProjectId.make("project-1"),
        title: "Thread",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        latestTurn: null,
        createdAt: NOW,
        updatedAt: NOW,
        archivedAt,
        settledOverride: null,
        settledAt: null,
        snoozedUntil: null,
        snoozedAt: null,
        pinnedAt: null,
        pinOrderKey: null,
        deletedAt: null,
        messages: [],
        proposedPlans: [],
        activities: [],
        checkpoints: [],
        session: null,
      },
    ],
    updatedAt: NOW,
  };
}

const makeTurnStartCommand = () => ({
  type: "thread.turn.start" as const,
  commandId: CommandId.make("cmd-turn-start"),
  threadId: THREAD_ID,
  message: {
    messageId: MessageId.make("message-1"),
    role: "user" as const,
    text: "Continue",
    attachments: [],
  },
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
  createdAt: NOW,
});

const makeCheckpointRevertCommand = () => ({
  type: "thread.checkpoint.revert" as const,
  commandId: CommandId.make("cmd-checkpoint-revert"),
  threadId: THREAD_ID,
  turnCount: 0,
  createdAt: NOW,
});

it.layer(NodeServices.layer)("archived thread decider", (it) => {
  it.effect("rejects turn start on an archived thread with a typed invariant error", () =>
    Effect.gen(function* () {
      const error = yield* decideOrchestrationCommand({
        command: makeTurnStartCommand(),
        readModel: makeReadModel(NOW),
      }).pipe(Effect.flip);

      expect(error._tag).toBe("OrchestrationCommandInvariantError");
      if (error._tag !== "OrchestrationCommandInvariantError") {
        return;
      }
      expect(error.commandType).toBe("thread.turn.start");
      expect(error.detail).toBe(
        "Thread 'thread-1' is already archived and cannot handle command 'thread.turn.start'.",
      );
      expect(error.message).toBe(
        "Orchestration command invariant failed (thread.turn.start): Thread 'thread-1' is already archived and cannot handle command 'thread.turn.start'.",
      );
    }),
  );

  it.effect("accepts turn start on an unarchived thread", () =>
    Effect.gen(function* () {
      const result = yield* decideOrchestrationCommand({
        command: makeTurnStartCommand(),
        readModel: makeReadModel(null),
      });
      const events = Array.isArray(result) ? result : [result];

      expect(events.map((event) => event.type)).toEqual([
        "thread.message-sent",
        "thread.turn-start-requested",
      ]);
    }),
  );

  it.effect("rejects checkpoint revert on an archived thread", () =>
    Effect.gen(function* () {
      const error = yield* decideOrchestrationCommand({
        command: makeCheckpointRevertCommand(),
        readModel: makeReadModel(NOW),
      }).pipe(Effect.flip);

      expect(error._tag).toBe("OrchestrationCommandInvariantError");
      if (error._tag !== "OrchestrationCommandInvariantError") return;
      expect(error.commandType).toBe("thread.checkpoint.revert");
      expect(error.detail).toBe(
        "Thread 'thread-1' is already archived and cannot handle command 'thread.checkpoint.revert'.",
      );
    }),
  );

  it.effect("accepts checkpoint revert on an unarchived thread", () =>
    Effect.gen(function* () {
      const result = yield* decideOrchestrationCommand({
        command: makeCheckpointRevertCommand(),
        readModel: makeReadModel(null),
      });
      const events = Array.isArray(result) ? result : [result];

      expect(events.map((event) => event.type)).toEqual(["thread.checkpoint-revert-requested"]);
    }),
  );

  it.effect("accepts turn interrupt and unarchive on an archived thread", () =>
    Effect.gen(function* () {
      const readModel = makeReadModel(NOW);
      const interrupt = yield* decideOrchestrationCommand({
        command: {
          type: "thread.turn.interrupt",
          commandId: CommandId.make("cmd-turn-interrupt"),
          threadId: THREAD_ID,
          createdAt: NOW,
        },
        readModel,
      });
      const unarchive = yield* decideOrchestrationCommand({
        command: {
          type: "thread.unarchive",
          commandId: CommandId.make("cmd-unarchive"),
          threadId: THREAD_ID,
        },
        readModel,
      });
      const interruptEvents = Array.isArray(interrupt) ? interrupt : [interrupt];
      const unarchiveEvents = Array.isArray(unarchive) ? unarchive : [unarchive];

      expect(interruptEvents.map((event) => event.type)).toEqual([
        "thread.turn-interrupt-requested",
      ]);
      expect(unarchiveEvents.map((event) => event.type)).toEqual(["thread.unarchived"]);
    }),
  );
});
