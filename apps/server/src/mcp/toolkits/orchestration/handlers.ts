import {
  CommandId,
  GitCommandError,
  MessageId,
  StartThreadError,
  type StartThreadErrorReason,
  type StartThreadInput,
  type StartThreadResult,
  ThreadId,
  type RuntimeMode,
} from "@t3tools/contracts";
import {
  buildTemporaryWorktreeBranchName,
  deriveLocalBranchNameFromRemoteRef,
} from "@t3tools/shared/git";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import { truncate } from "@t3tools/shared/String";
import * as Cause from "effect/Cause";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as GitWorkflowService from "../../../git/GitWorkflowService.ts";
import * as ThreadBootstrap from "../../../orchestration/Services/ThreadBootstrapService.ts";
import * as ProjectionSnapshotQuery from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";
import * as ProviderRegistry from "../../../provider/Services/ProviderRegistry.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { describeEnabledProviderInstances, OrchestrationToolkit } from "./tools.ts";

const runtimeModeLevel = {
  "approval-required": 0,
  "auto-accept-edits": 1,
  auto: 2,
  "full-access": 3,
} satisfies Record<RuntimeMode, number>;

const isGitCommandError = Schema.is(GitCommandError);

const hasGitCommandFailure = (cause: unknown): boolean =>
  isGitCommandError(cause) ||
  (Cause.isCause(cause) &&
    cause.reasons.some((reason) => Cause.isFailReason(reason) && isGitCommandError(reason.error)));

const fail = (reason: StartThreadErrorReason, detail: string) =>
  new StartThreadError({ reason, message: `[${reason}] ${detail}` });

const clampRuntimeMode = (requested: RuntimeMode, caller: RuntimeMode): RuntimeMode =>
  runtimeModeLevel[requested] > runtimeModeLevel[caller] ? caller : requested;

const startThread = Effect.fn("OrchestrationToolkit.startThread")(function* (
  input: StartThreadInput,
): Effect.fn.Return<
  StartThreadResult,
  StartThreadError,
  | McpInvocationContext.McpInvocationContext
  | ThreadBootstrap.ThreadBootstrapService
  | ProjectionSnapshotQuery.ProjectionSnapshotQuery
  | ProviderRegistry.ProviderRegistry
  | ServerSettings.ServerSettingsService
  | GitWorkflowService.GitWorkflowService
  | Crypto.Crypto
> {
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const invocation = yield* McpInvocationContext.requireMcpCapability("orchestrate").pipe(
    Effect.catch(() =>
      fail(
        "capability-unavailable",
        'This session was not granted the orchestrate capability. Turn on Settings > Integrations > "Agent thread orchestration" and start a new session; the setting only applies to sessions started after it changes.',
      ),
    ),
  );
  const snapshotQuery = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
  const snapshot = yield* snapshotQuery
    .getShellSnapshot()
    .pipe(
      Effect.mapError((error) =>
        fail("bootstrap-failed", `Could not read T3's thread state: ${error.message}`),
      ),
    );
  const callerThread = snapshot.threads.find((thread) => thread.id === invocation.threadId);
  if (!callerThread) {
    return yield* fail(
      "caller-thread-not-found",
      `The calling thread '${invocation.threadId}' was not found in this T3 environment.`,
    );
  }

  const requestedProject = input.project;
  const targetProject =
    requestedProject === undefined
      ? snapshot.projects.find((project) => project.id === callerThread.projectId)
      : (snapshot.projects.find((project) => project.id === requestedProject) ??
        snapshot.projects.find(
          (project) =>
            normalizeProjectPathForComparison(project.workspaceRoot) ===
            normalizeProjectPathForComparison(requestedProject),
        ));
  if (!targetProject) {
    return yield* fail(
      "project-not-found",
      `No active registered T3 project matches '${requestedProject ?? callerThread.projectId}'. start_thread never registers new projects.`,
    );
  }

  if (input.providerInstanceId !== undefined && input.model === undefined) {
    return yield* fail(
      "model-required",
      `model is required when providerInstanceId '${input.providerInstanceId}' is supplied.`,
    );
  }
  if (input.providerInstanceId === undefined && input.model !== undefined) {
    return yield* fail(
      "model-required",
      `providerInstanceId is required when model '${input.model}' is supplied.`,
    );
  }

  const providers = yield* providerRegistry.getProviders;
  let modelSelection = targetProject.defaultModelSelection ?? callerThread.modelSelection;
  if (input.providerInstanceId !== undefined && input.model !== undefined) {
    const provider = providers.find(
      (candidate) =>
        candidate.instanceId === input.providerInstanceId && candidate.enabled === true,
    );
    if (!provider) {
      return yield* fail(
        "provider-instance-invalid",
        `Provider instance '${input.providerInstanceId}' is not enabled. Enabled provider instances and models: ${describeEnabledProviderInstances(providers)}.`,
      );
    }
    modelSelection = {
      instanceId: input.providerInstanceId,
      model: input.model,
    };
  }

  const runtimeMode = clampRuntimeMode(
    input.runtimeMode ?? callerThread.runtimeMode,
    callerThread.runtimeMode,
  );
  const interactionMode = input.interactionMode ?? callerThread.interactionMode;
  const title = input.title ?? truncate(input.prompt);
  // The seed equals the placeholder so the first-turn auto-title may replace it.
  // An agent-supplied title therefore stays.
  const titleSeed = title;
  const workspace = input.workspace ?? { mode: "worktree" as const };
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const crypto = yield* Crypto.Crypto;
  const serverSettings = yield* ServerSettings.ServerSettingsService;

  let prepareWorktree:
    | {
        readonly projectCwd: string;
        readonly baseBranch: string;
        readonly branch: string;
        readonly startFromOrigin?: boolean | undefined;
      }
    | undefined;
  if (workspace.mode === "worktree") {
    const refs = yield* gitWorkflow
      .listRefs({
        cwd: targetProject.workspaceRoot,
        includeMatchingRemoteRefs: true,
        refresh: true,
        limit: 5,
      })
      .pipe(
        Effect.mapError((error) =>
          fail(
            "workspace-unavailable",
            `Could not inspect Git refs for '${targetProject.workspaceRoot}': ${error.message}. Use workspace: { mode: "project" } to run in the project root.`,
          ),
        ),
      );
    if (!refs.isRepo) {
      return yield* fail(
        "workspace-unavailable",
        `'${targetProject.workspaceRoot}' is not a Git repository. Use workspace: { mode: "project" } to run in the project root.`,
      );
    }
    const remoteDefault = refs.refs.find((ref) => ref.isDefault && ref.isRemote === true);
    const current = refs.refs.find((ref) => ref.current);
    const baseBranch =
      workspace.baseBranch ??
      (remoteDefault ? deriveLocalBranchNameFromRemoteRef(remoteDefault.name) : current?.name);
    if (!baseBranch) {
      return yield* fail(
        "workspace-unavailable",
        `No remote default or checked-out branch could be resolved for '${targetProject.workspaceRoot}'. Use workspace: { mode: "project" } or supply workspace.baseBranch.`,
      );
    }
    let branch = workspace.branch;
    if (branch === undefined) {
      const randomUuid = yield* crypto.randomUUIDv4.pipe(
        Effect.mapError((error) =>
          fail("bootstrap-failed", `Could not generate a worktree branch name: ${error.message}`),
        ),
      );
      branch = buildTemporaryWorktreeBranchName(() => randomUuid);
    }
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError((error) =>
        fail("bootstrap-failed", `Could not read the T3 server settings: ${error.message}`),
      ),
    );
    prepareWorktree = {
      projectCwd: targetProject.workspaceRoot,
      baseBranch,
      branch,
      ...(settings.newWorktreesStartFromOrigin ? { startFromOrigin: true } : {}),
    };
  }

  const createdAt = DateTime.formatIso(yield* DateTime.now);
  const ids = yield* Effect.all({
    command: crypto.randomUUIDv4.pipe(
      Effect.map((uuid) => CommandId.make(`server:mcp-start-thread:${uuid}`)),
    ),
    thread: crypto.randomUUIDv4.pipe(Effect.map(ThreadId.make)),
    message: crypto.randomUUIDv4.pipe(Effect.map(MessageId.make)),
  }).pipe(
    Effect.mapError((error) =>
      fail("bootstrap-failed", `Could not generate child thread identifiers: ${error.message}`),
    ),
  );
  const command = {
    type: "thread.turn.start" as const,
    commandId: ids.command,
    threadId: ids.thread,
    message: {
      messageId: ids.message,
      role: "user" as const,
      text: input.prompt,
      attachments: [],
    },
    modelSelection,
    runtimeMode,
    interactionMode,
    titleSeed,
    bootstrap: {
      createThread: {
        projectId: targetProject.id,
        title,
        modelSelection,
        runtimeMode,
        interactionMode,
        branch: null,
        worktreePath: null,
        createdAt,
        sourceThreadId: invocation.threadId,
      },
      // Same as the web client: always ask; the runner no-ops when the
      // project has no worktree-create script.
      ...(prepareWorktree ? { prepareWorktree, runSetupScript: true } : {}),
    },
    createdAt,
  };
  const bootstrap = yield* ThreadBootstrap.ThreadBootstrapService;
  yield* Effect.uninterruptible(bootstrap.bootstrapTurnStart({ command })).pipe(
    Effect.mapError((error) => {
      const worktreeFailure =
        prepareWorktree !== undefined &&
        "cause" in error &&
        error.cause !== undefined &&
        hasGitCommandFailure(error.cause);
      const deleted =
        "bootstrapThreadDisposition" in error && error.bootstrapThreadDisposition === "deleted";
      const cleanup = deleted ? " T3 deleted the partially created child thread." : "";
      return worktreeFailure
        ? fail(
            "workspace-unavailable",
            `Could not create the child worktree: ${error.message}.${cleanup}`,
          )
        : fail("bootstrap-failed", `Could not start the child thread: ${error.message}.${cleanup}`);
    }),
  );

  const createdThread = yield* snapshotQuery
    .getThreadShellById(ids.thread, { includeArchived: false })
    .pipe(
      Effect.mapError((error) =>
        fail(
          "bootstrap-failed",
          `The child turn started, but its thread could not be read: ${error.message}`,
        ),
      ),
    );
  if (Option.isNone(createdThread)) {
    return yield* fail(
      "bootstrap-failed",
      `The child turn was persisted, but thread '${ids.thread}' was missing from the read model.`,
    );
  }
  const child = createdThread.value;

  return {
    environmentId: invocation.environmentId,
    projectId: targetProject.id,
    threadId: child.id,
    branch: child.branch,
    worktreePath: child.worktreePath,
    route: `/${invocation.environmentId}/${child.id}`,
    status: "started",
  };
});

const handlers = {
  start_thread: startThread,
} satisfies Parameters<typeof OrchestrationToolkit.toLayer>[0];

export const OrchestrationToolkitHandlersLive = OrchestrationToolkit.toLayer(handlers);
