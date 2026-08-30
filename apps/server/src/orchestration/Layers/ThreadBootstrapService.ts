import {
  CommandId,
  EventId,
  OrchestrationDispatchCommandError,
  type OrchestrationCommand,
  type ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as GitWorkflowService from "../../git/GitWorkflowService.ts";
import * as ProjectSetupScriptRunner from "../../project/ProjectSetupScriptRunner.ts";
import * as VcsStatusBroadcaster from "../../vcs/VcsStatusBroadcaster.ts";
import { OrchestrationEngineService } from "../Services/OrchestrationEngine.ts";
import {
  ThreadBootstrapService,
  type ThreadBootstrapServiceShape,
} from "../Services/ThreadBootstrapService.ts";

const isOrchestrationDispatchCommandError = Schema.is(OrchestrationDispatchCommandError);
const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

function legacySetupFailureDescription(cause: unknown): string {
  if (
    typeof cause === "object" &&
    cause !== null &&
    "message" in cause &&
    typeof cause.message === "string"
  ) {
    return cause.message;
  }
  return String(cause);
}

function projectSetupScriptCompatibilityDetail(
  error: ProjectSetupScriptRunner.ProjectSetupScriptRunnerError,
): string {
  switch (error._tag) {
    case "ProjectSetupScriptOperationError":
      return legacySetupFailureDescription(error.cause);
    case "ProjectSetupScriptProjectNotFoundError":
      return "Project was not found for setup script execution.";
  }
}

function toDispatchCommandError(cause: unknown, fallbackMessage: string) {
  return isOrchestrationDispatchCommandError(cause)
    ? cause
    : new OrchestrationDispatchCommandError({
        message: cause instanceof Error ? cause.message : fallbackMessage,
        cause,
      });
}

function toBootstrapDispatchCommandCauseError(cause: Cause.Cause<unknown>) {
  const error = Cause.squash(cause);
  return isOrchestrationDispatchCommandError(error)
    ? error
    : new OrchestrationDispatchCommandError({
        message: error instanceof Error ? error.message : "Failed to bootstrap thread turn start.",
        cause,
      });
}

const make = Effect.gen(function* () {
  const crypto = yield* Crypto.Crypto;
  const orchestrationEngine = yield* OrchestrationEngineService;
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const projectSetupScriptRunner = yield* ProjectSetupScriptRunner.ProjectSetupScriptRunner;
  const vcsStatusBroadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;

  const randomUUID = crypto.randomUUIDv4.pipe(
    Effect.mapError((cause) =>
      toDispatchCommandError(cause, "Failed to generate orchestration command identifier."),
    ),
  );
  const serverEventId = randomUUID.pipe(Effect.map(EventId.make));
  const serverCommandId = (tag: string) =>
    randomUUID.pipe(Effect.map((uuid) => CommandId.make(`server:${tag}:${uuid}`)));
  const refreshGitStatus = (cwd: string) =>
    vcsStatusBroadcaster
      .refreshStatus(cwd)
      .pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach, Effect.asVoid);

  const bootstrapTurnStart: ThreadBootstrapServiceShape["bootstrapTurnStart"] = Effect.fn(
    "ThreadBootstrapService.bootstrapTurnStart",
  )(function* (input) {
    const { command, origin } = input;
    const bootstrap = command.bootstrap;
    const { bootstrap: _bootstrap, ...finalTurnStartCommand } = command;
    let createdThread = false;
    const targetProjectId = bootstrap?.createThread?.projectId;
    const targetProjectCwd = bootstrap?.prepareWorktree?.projectCwd;
    let targetWorktreePath = bootstrap?.createThread?.worktreePath ?? null;
    const dispatch = (subcommand: OrchestrationCommand) =>
      orchestrationEngine.dispatch(subcommand, origin === undefined ? undefined : { origin });

    const appendSetupScriptActivity = (activityInput: {
      readonly threadId: ThreadId;
      readonly kind: "setup-script.requested" | "setup-script.started" | "setup-script.failed";
      readonly summary: string;
      readonly createdAt: string;
      readonly payload: Record<string, unknown>;
      readonly tone: "info" | "error";
    }) =>
      Effect.all({
        commandId: serverCommandId("setup-script-activity"),
        activityId: serverEventId,
      }).pipe(
        Effect.flatMap(({ commandId, activityId }) =>
          dispatch({
            type: "thread.activity.append",
            commandId,
            threadId: activityInput.threadId,
            activity: {
              id: activityId,
              tone: activityInput.tone,
              kind: activityInput.kind,
              summary: activityInput.summary,
              payload: activityInput.payload,
              turnId: null,
              createdAt: activityInput.createdAt,
            },
            createdAt: activityInput.createdAt,
          }),
        ),
      );

    const cleanupCreatedThread = () =>
      createdThread
        ? serverCommandId("bootstrap-thread-delete").pipe(
            Effect.flatMap((commandId) =>
              dispatch({
                type: "thread.delete",
                commandId,
                threadId: command.threadId,
              }),
            ),
            Effect.as(true),
          )
        : Effect.succeed(false);

    const recordSetupScriptLaunchFailure = (failureInput: {
      readonly error: ProjectSetupScriptRunner.ProjectSetupScriptRunnerError;
      readonly requestedAt: string;
      readonly worktreePath: string;
    }) => {
      const detail = projectSetupScriptCompatibilityDetail(failureInput.error);
      return appendSetupScriptActivity({
        threadId: command.threadId,
        kind: "setup-script.failed",
        summary: "Setup script failed to start",
        createdAt: failureInput.requestedAt,
        payload: {
          detail,
          worktreePath: failureInput.worktreePath,
        },
        tone: "error",
      }).pipe(
        Effect.ignoreCause({ log: false }),
        Effect.flatMap(() =>
          Effect.logWarning("bootstrap turn start failed to launch setup script", {
            threadId: command.threadId,
            worktreePath: failureInput.worktreePath,
            detail,
          }),
        ),
      );
    };

    const recordSetupScriptStarted = (startedInput: {
      readonly requestedAt: string;
      readonly worktreePath: string;
      readonly scriptId: string;
      readonly scriptName: string;
      readonly terminalId: string;
    }) =>
      Effect.gen(function* () {
        const startedAt = yield* nowIso;
        const payload = {
          scriptId: startedInput.scriptId,
          scriptName: startedInput.scriptName,
          terminalId: startedInput.terminalId,
          worktreePath: startedInput.worktreePath,
        };
        yield* Effect.all([
          appendSetupScriptActivity({
            threadId: command.threadId,
            kind: "setup-script.requested",
            summary: "Starting setup script",
            createdAt: startedInput.requestedAt,
            payload,
            tone: "info",
          }),
          appendSetupScriptActivity({
            threadId: command.threadId,
            kind: "setup-script.started",
            summary: "Setup script started",
            createdAt: startedAt,
            payload,
            tone: "info",
          }),
        ]).pipe(
          Effect.asVoid,
          Effect.catch((error) =>
            Effect.logWarning(
              "bootstrap turn start launched setup script but failed to record setup activity",
              {
                threadId: command.threadId,
                worktreePath: startedInput.worktreePath,
                scriptId: startedInput.scriptId,
                terminalId: startedInput.terminalId,
                detail: error.message,
              },
            ),
          ),
        );
      });

    const runSetupProgram = () =>
      Effect.gen(function* () {
        if (!bootstrap?.runSetupScript || !targetWorktreePath) {
          return;
        }
        const worktreePath = targetWorktreePath;
        const requestedAt = yield* nowIso;
        yield* projectSetupScriptRunner
          .runForThread({
            threadId: command.threadId,
            ...(targetProjectId ? { projectId: targetProjectId } : {}),
            ...(targetProjectCwd ? { projectCwd: targetProjectCwd } : {}),
            worktreePath,
          })
          .pipe(
            Effect.matchEffect({
              onFailure: (error) =>
                recordSetupScriptLaunchFailure({
                  error,
                  requestedAt,
                  worktreePath,
                }),
              onSuccess: (setupResult) => {
                if (setupResult.status !== "started") {
                  return Effect.void;
                }
                return recordSetupScriptStarted({
                  requestedAt,
                  worktreePath,
                  scriptId: setupResult.scriptId,
                  scriptName: setupResult.scriptName,
                  terminalId: setupResult.terminalId,
                });
              },
            }),
          );
      });

    const bootstrapProgram = Effect.gen(function* () {
      if (bootstrap?.createThread) {
        yield* dispatch({
          type: "thread.create",
          commandId: yield* serverCommandId("bootstrap-thread-create"),
          threadId: command.threadId,
          projectId: bootstrap.createThread.projectId,
          ...(bootstrap.createThread.sourceThreadId !== undefined
            ? { sourceThreadId: bootstrap.createThread.sourceThreadId }
            : {}),
          title: bootstrap.createThread.title,
          modelSelection: bootstrap.createThread.modelSelection,
          runtimeMode: bootstrap.createThread.runtimeMode,
          interactionMode: bootstrap.createThread.interactionMode,
          branch: bootstrap.createThread.branch,
          worktreePath: bootstrap.createThread.worktreePath,
          createdAt: bootstrap.createThread.createdAt,
        });
        createdThread = true;
      }

      if (bootstrap?.prepareWorktree) {
        let worktreeBaseRef = bootstrap.prepareWorktree.baseBranch;
        // "Start from origin" is a stored default. Repositories without an origin
        // use the local base branch instead of failing on `git fetch origin`.
        const startFromOrigin =
          bootstrap.prepareWorktree.startFromOrigin === true &&
          (yield* gitWorkflow.remoteExists({
            cwd: bootstrap.prepareWorktree.projectCwd,
            remoteName: "origin",
          }));
        if (startFromOrigin) {
          yield* gitWorkflow.fetchRemote({
            cwd: bootstrap.prepareWorktree.projectCwd,
            remoteName: "origin",
          });
          const resolvedRemoteBase = yield* gitWorkflow.resolveRemoteTrackingCommit({
            cwd: bootstrap.prepareWorktree.projectCwd,
            refName: bootstrap.prepareWorktree.baseBranch,
            fallbackRemoteName: "origin",
          });
          worktreeBaseRef = resolvedRemoteBase.commitSha;
        }
        const worktree = yield* gitWorkflow.createWorktree({
          cwd: bootstrap.prepareWorktree.projectCwd,
          refName: worktreeBaseRef,
          newRefName: bootstrap.prepareWorktree.branch,
          baseRefName: bootstrap.prepareWorktree.baseBranch,
          path: null,
        });
        targetWorktreePath = worktree.worktree.path;
        yield* dispatch({
          type: "thread.meta.update",
          commandId: yield* serverCommandId("bootstrap-thread-meta-update"),
          threadId: command.threadId,
          branch: worktree.worktree.refName,
          worktreePath: targetWorktreePath,
        });
        yield* refreshGitStatus(targetWorktreePath);
      }

      yield* runSetupProgram();

      return yield* dispatch(finalTurnStartCommand);
    });

    return yield* bootstrapProgram.pipe(
      Effect.catchCause((cause) => {
        const dispatchError = toBootstrapDispatchCommandCauseError(cause);
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.fail(dispatchError);
        }
        return Effect.uninterruptible(cleanupCreatedThread()).pipe(
          Effect.matchCauseEffect({
            onFailure: (cleanupCause) =>
              Effect.logWarning("bootstrap thread cleanup failed", {
                threadId: command.threadId,
                detail: Cause.pretty(cleanupCause),
              }).pipe(Effect.flatMap(() => Effect.fail(dispatchError))),
            onSuccess: (threadDeleted) =>
              Effect.fail(
                threadDeleted
                  ? new OrchestrationDispatchCommandError({
                      message: dispatchError.message,
                      ...(dispatchError.cause !== undefined ? { cause: dispatchError.cause } : {}),
                      bootstrapThreadDisposition: "deleted",
                    })
                  : dispatchError,
              ),
          }),
        );
      }),
    );
  });

  return {
    bootstrapTurnStart,
  } satisfies ThreadBootstrapServiceShape;
});

export const ThreadBootstrapServiceLive = Layer.effect(ThreadBootstrapService, make);
