import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EnvironmentId,
  GitCommandError,
  type OrchestrationCommand,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  StartThreadResult,
  ThreadId,
  type ServerProvider,
  type VcsCreateWorktreeInput,
  type VcsListRefsInput,
  type VcsListRefsResult,
} from "@t3tools/contracts";
import { truncate } from "@t3tools/shared/String";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { McpSchema, McpServer } from "effect/unstable/ai";

import * as ServerConfig from "../../../config.ts";
import * as GitWorkflowService from "../../../git/GitWorkflowService.ts";
import { ThreadBootstrapServiceLive } from "../../../orchestration/Layers/ThreadBootstrapService.ts";
import { OrchestrationEngineLive } from "../../../orchestration/Layers/OrchestrationEngine.ts";
import { OrchestrationProjectionPipelineLive } from "../../../orchestration/Layers/ProjectionPipeline.ts";
import { OrchestrationProjectionSnapshotQueryLive } from "../../../orchestration/Layers/ProjectionSnapshotQuery.ts";
import * as ThreadBackgroundLiveness from "../../../orchestration/ThreadBackgroundLiveness.ts";
import * as ThreadPlanProgress from "../../../orchestration/ThreadPlanProgress.ts";
import { OrchestrationEngineService } from "../../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ThreadBootstrapService } from "../../../orchestration/Services/ThreadBootstrapService.ts";
import { OrchestrationCommandReceiptRepositoryLive } from "../../../persistence/Layers/OrchestrationCommandReceipts.ts";
import { OrchestrationEventStoreLive } from "../../../persistence/Layers/OrchestrationEventStore.ts";
import { SqlitePersistenceMemory } from "../../../persistence/Layers/Sqlite.ts";
import * as ProjectSetupScriptRunner from "../../../project/ProjectSetupScriptRunner.ts";
import * as RepositoryIdentityResolver from "../../../project/RepositoryIdentityResolver.ts";
import * as ProviderRegistry from "../../../provider/Services/ProviderRegistry.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as VcsStatusBroadcaster from "../../../vcs/VcsStatusBroadcaster.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const environmentId = EnvironmentId.make("environment-start-thread-test");
const projectAId = ProjectId.make("project-start-thread-a");
const projectBId = ProjectId.make("project-start-thread-b");
const callerThreadId = ThreadId.make("thread-start-thread-caller");
const projectAPath = "/tmp/start-thread-project-a";
const projectBPath = "/tmp/start-thread-project-b";
const createdWorktreePath = "/tmp/start-thread-created-worktree";
const codexInstanceId = ProviderInstanceId.make("codex-main");
const claudeInstanceId = ProviderInstanceId.make("claude-team");
const disabledInstanceId = ProviderInstanceId.make("cursor-disabled");

const providers: ReadonlyArray<ServerProvider> = [
  {
    instanceId: codexInstanceId,
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex main",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-08-30T00:00:00.000Z",
    models: [
      {
        slug: "gpt-5-codex",
        name: "GPT-5 Codex",
        isCustom: false,
        isDefault: true,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  },
  {
    instanceId: claudeInstanceId,
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude team",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-08-30T00:00:00.000Z",
    models: [
      {
        slug: "claude-opus-4-6",
        name: "Claude Opus 4.6",
        isCustom: false,
        isDefault: true,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  },
  {
    instanceId: disabledInstanceId,
    driver: ProviderDriverKind.make("cursor"),
    displayName: "Cursor disabled",
    enabled: false,
    installed: true,
    version: null,
    status: "disabled",
    auth: { status: "authenticated" },
    checkedAt: "2026-08-30T00:00:00.000Z",
    models: [
      {
        slug: "cursor-model",
        name: "Cursor model",
        isCustom: false,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  },
];

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "start-thread-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

interface TestCalls {
  readonly createWorktree: Array<VcsCreateWorktreeInput>;
  readonly runSetupScript: Array<ProjectSetupScriptRunner.ProjectSetupScriptRunnerInput>;
  readonly listRefs?: Array<VcsListRefsInput>;
  readonly turnStartCommands?: Array<
    Extract<OrchestrationCommand, { readonly type: "thread.turn.start" }>
  >;
}

function refsResult(refs: VcsListRefsResult["refs"]): VcsListRefsResult {
  return {
    refs,
    isRepo: true,
    hasPrimaryRemote: refs.some((ref) => ref.isRemote),
    nextCursor: null,
    totalCount: refs.length,
  };
}

const defaultRefs = refsResult([
  {
    name: "main",
    isRemote: false,
    current: true,
    isDefault: true,
    worktreePath: projectAPath,
  },
  {
    name: "origin/main",
    isRemote: true,
    remoteName: "origin",
    current: false,
    isDefault: true,
    worktreePath: null,
  },
]);

function makeTestLayer(
  calls: TestCalls,
  options?: {
    readonly failCreateWorktree?: boolean;
    readonly listRefsResult?: VcsListRefsResult;
  },
) {
  const serverConfigLayer = ServerConfig.ServerConfig.layerTest(process.cwd(), {
    prefix: "t3-start-thread-tool-test-",
  });
  const orchestrationLayer = Layer.mergeAll(
    OrchestrationEngineLive.pipe(
      Layer.provide(OrchestrationProjectionSnapshotQueryLive),
      Layer.provide(OrchestrationProjectionPipelineLive),
    ),
    OrchestrationProjectionSnapshotQueryLive,
  ).pipe(
    Layer.provide(ThreadBackgroundLiveness.layer),
    Layer.provide(ThreadPlanProgress.layer),
    Layer.provide(OrchestrationEventStoreLive),
    Layer.provide(OrchestrationCommandReceiptRepositoryLive),
    Layer.provide(RepositoryIdentityResolver.layer),
    Layer.provide(SqlitePersistenceMemory),
    Layer.provideMerge(serverConfigLayer),
    Layer.provideMerge(NodeServices.layer),
  );
  const gitLayer = Layer.mock(GitWorkflowService.GitWorkflowService)({
    listRefs: (input) =>
      Effect.sync(() => calls.listRefs?.push(input)).pipe(
        Effect.as(options?.listRefsResult ?? defaultRefs),
      ),
    remoteExists: () => Effect.succeed(false),
    createWorktree: (input) =>
      Effect.sync(() => calls.createWorktree.push(input)).pipe(
        Effect.andThen(
          options?.failCreateWorktree
            ? Effect.fail(
                new GitCommandError({
                  operation: "createWorktree",
                  command: "git worktree add",
                  cwd: input.cwd,
                  detail: "fake worktree failure",
                }),
              )
            : Effect.succeed({
                worktree: {
                  refName: input.newRefName ?? input.refName,
                  path: createdWorktreePath,
                },
              }),
        ),
      ),
  });
  const setupRunnerLayer = Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({
    runForThread: (input) =>
      Effect.sync(() => calls.runSetupScript.push(input)).pipe(
        Effect.as({
          status: "started" as const,
          scriptId: "setup",
          scriptName: "Setup",
          terminalId: "setup-setup",
          cwd: input.worktreePath,
        }),
      ),
  });
  const vcsStatusLayer = Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({
    refreshStatus: () =>
      Effect.succeed({
        isRepo: true,
        hasPrimaryRemote: true,
        isDefaultRef: false,
        refName: "t3code/test-child",
        hasWorkingTreeChanges: false,
        workingTree: { files: [], insertions: 0, deletions: 0 },
        hasUpstream: false,
        aheadCount: 0,
        behindCount: 0,
        aheadOfDefaultCount: 0,
        pr: null,
      }),
  });
  const providerRegistryLayer = Layer.mock(ProviderRegistry.ProviderRegistry)({
    getProviders: Effect.succeed(providers),
    streamChanges: Stream.empty,
  });
  const dependencies = Layer.mergeAll(
    orchestrationLayer,
    gitLayer,
    setupRunnerLayer,
    vcsStatusLayer,
    providerRegistryLayer,
    ServerSettings.ServerSettingsService.layerTest({
      newWorktreesStartFromOrigin: false,
    }),
    NodeServices.layer,
  );
  const liveBootstrapLayer = ThreadBootstrapServiceLive.pipe(Layer.provide(dependencies));
  const bootstrapLayer = Layer.effect(
    ThreadBootstrapService,
    Effect.gen(function* () {
      const liveBootstrap = yield* ThreadBootstrapService;
      return ThreadBootstrapService.of({
        bootstrapTurnStart: (input) =>
          Effect.sync(() => calls.turnStartCommands?.push(input.command)).pipe(
            Effect.andThen(liveBootstrap.bootstrapTurnStart(input)),
          ),
      });
    }),
  ).pipe(Layer.provide(liveBootstrapLayer));
  const handlerDependencies = Layer.mergeAll(dependencies, bootstrapLayer);

  return McpHttpServer.OrchestrationToolkitRegistrationLive.pipe(
    Layer.provideMerge(McpServer.McpServer.layer),
    Layer.provideMerge(handlerDependencies),
  );
}

const seed = Effect.gen(function* () {
  const engine = yield* OrchestrationEngineService;
  const createdAt = "2026-08-30T00:00:00.000Z";
  yield* engine.dispatch({
    type: "project.create",
    commandId: CommandId.make("seed-project-a"),
    projectId: projectAId,
    title: "Project A",
    workspaceRoot: projectAPath,
    defaultModelSelection: {
      instanceId: codexInstanceId,
      model: "gpt-5-codex",
    },
    createdAt,
  });
  yield* engine.dispatch({
    type: "project.create",
    commandId: CommandId.make("seed-project-b"),
    projectId: projectBId,
    title: "Project B",
    workspaceRoot: projectBPath,
    defaultModelSelection: {
      instanceId: claudeInstanceId,
      model: "claude-opus-4-6",
    },
    createdAt,
  });
  yield* engine.dispatch({
    type: "project.meta.update",
    commandId: CommandId.make("seed-project-b-setup"),
    projectId: projectBId,
    scripts: [
      {
        id: "setup",
        name: "Setup",
        command: "vp i",
        icon: "configure",
        runOnWorktreeCreate: true,
      },
    ],
  });
  yield* engine.dispatch({
    type: "thread.create",
    commandId: CommandId.make("seed-caller-thread"),
    threadId: callerThreadId,
    projectId: projectAId,
    title: "Caller",
    modelSelection: {
      instanceId: codexInstanceId,
      model: "gpt-5-codex",
    },
    runtimeMode: "approval-required",
    interactionMode: "plan",
    branch: null,
    worktreePath: null,
    createdAt,
  });
});

function invocation(capabilities: ReadonlySet<McpInvocationContext.McpCapability>) {
  return {
    environmentId,
    threadId: callerThreadId,
    providerSessionId: "provider-session-start-thread-test",
    providerInstanceId: codexInstanceId,
    capabilities,
    issuedAt: 1,
  };
}

const callStartThread = (
  arguments_: Record<string, unknown>,
  capabilities: ReadonlySet<McpInvocationContext.McpCapability> = new Set(["orchestrate"]),
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server
      .callTool({ name: "start_thread", arguments: arguments_ })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, invocation(capabilities)),
        Effect.provideService(McpSchema.McpServerClient, mcpClient),
      );
  });

const decodeStartThreadResult = Schema.decodeUnknownEffect(StartThreadResult);

function errorText(result: McpSchema.CallToolResult): string {
  const content = result.content[0];
  if (content?.type !== "text") {
    throw new Error("Expected a text MCP tool result");
  }
  return content.text;
}

describe("start_thread MCP tool", () => {
  it.effect("starts a first turn in another project's worktree", () => {
    const calls: TestCalls = { createWorktree: [], runSetupScript: [] };
    return Effect.gen(function* () {
      yield* seed;
      const prompt = "  Keep this message exactly as written.  \n";
      const result = yield* callStartThread({
        prompt,
        project: projectBId,
        workspace: { mode: "worktree", branch: "t3code/test-child" },
      });
      const decoded = yield* decodeStartThreadResult(result.structuredContent);
      const snapshotQuery = yield* ProjectionSnapshotQuery;
      const snapshot = yield* snapshotQuery.getSnapshot();
      const child = snapshot.threads.find((thread) => thread.id === decoded.threadId);

      expect(result.isError).toBe(false);
      expect(child?.projectId).toBe(projectBId);
      expect(child?.sourceThreadId).toBe(callerThreadId);
      expect(child?.branch).toBe("t3code/test-child");
      expect(child?.worktreePath).toBe(createdWorktreePath);
      expect(child?.messages[0]?.text).toBe(prompt);
      expect(calls.runSetupScript[0]?.worktreePath).toBe(createdWorktreePath);
      expect(decoded.route).toBe(`/${environmentId}/${decoded.threadId}`);
      expect(decoded.status).toBe("started");
    }).pipe(Effect.provide(makeTestLayer(calls)));
  });

  it.effect("uses the placeholder title as the first turn title seed", () => {
    const calls: TestCalls = {
      createWorktree: [],
      runSetupScript: [],
      turnStartCommands: [],
    };
    return Effect.gen(function* () {
      yield* seed;
      const prompt =
        "  Investigate why the orchestration read model loads every message before starting a child thread.  ";
      const expectedTitle = truncate(prompt);
      const generatedResult = yield* callStartThread({
        prompt,
        workspace: { mode: "project" },
      });
      const generated = yield* decodeStartThreadResult(generatedResult.structuredContent);
      const explicitResult = yield* callStartThread({
        prompt: "Keep the supplied title",
        title: "Agent-selected title",
        workspace: { mode: "project" },
      });
      const explicit = yield* decodeStartThreadResult(explicitResult.structuredContent);
      const snapshotQuery = yield* ProjectionSnapshotQuery;
      const snapshot = yield* snapshotQuery.getShellSnapshot();

      expect(snapshot.threads.find((thread) => thread.id === generated.threadId)?.title).toBe(
        expectedTitle,
      );
      expect(calls.turnStartCommands?.[0]?.titleSeed).toBe(expectedTitle);
      expect(snapshot.threads.find((thread) => thread.id === explicit.threadId)?.title).toBe(
        "Agent-selected title",
      );
      expect(calls.turnStartCommands?.[1]?.titleSeed).toBe("Agent-selected title");
    }).pipe(Effect.provide(makeTestLayer(calls)));
  });

  it.effect("uses the remote default's local name as the worktree base", () => {
    const calls: TestCalls = { createWorktree: [], runSetupScript: [], listRefs: [] };
    const listRefsResult = refsResult([
      {
        name: "feature",
        isRemote: false,
        current: true,
        isDefault: false,
        worktreePath: projectAPath,
      },
      {
        name: "origin/main",
        isRemote: true,
        remoteName: "origin",
        current: false,
        isDefault: true,
        worktreePath: null,
      },
    ]);
    return Effect.gen(function* () {
      yield* seed;
      const result = yield* callStartThread({
        prompt: "Use the remote default",
        workspace: { mode: "worktree", branch: "t3code/remote-default" },
      });
      const decoded = yield* decodeStartThreadResult(result.structuredContent);
      const snapshotQuery = yield* ProjectionSnapshotQuery;
      const snapshot = yield* snapshotQuery.getShellSnapshot();

      expect(calls.listRefs?.[0]).toMatchObject({ refresh: true, limit: 5 });
      expect(calls.createWorktree[0]?.baseRefName).toBe("main");
      expect(snapshot.threads.find((thread) => thread.id === decoded.threadId)?.branch).toBe(
        "t3code/remote-default",
      );
    }).pipe(Effect.provide(makeTestLayer(calls, { listRefsResult })));
  });

  it.effect("falls back to the current branch when no remote default exists", () => {
    const calls: TestCalls = { createWorktree: [], runSetupScript: [] };
    const listRefsResult = refsResult([
      {
        name: "feature",
        isRemote: false,
        current: true,
        isDefault: false,
        worktreePath: projectAPath,
      },
    ]);
    return Effect.gen(function* () {
      yield* seed;
      const result = yield* callStartThread({
        prompt: "Use the current branch",
        workspace: { mode: "worktree", branch: "t3code/current-branch" },
      });
      const decoded = yield* decodeStartThreadResult(result.structuredContent);
      const snapshotQuery = yield* ProjectionSnapshotQuery;
      const snapshot = yield* snapshotQuery.getShellSnapshot();

      expect(calls.createWorktree[0]?.baseRefName).toBe("feature");
      expect(snapshot.threads.find((thread) => thread.id === decoded.threadId)?.branch).toBe(
        "t3code/current-branch",
      );
    }).pipe(Effect.provide(makeTestLayer(calls, { listRefsResult })));
  });

  it.effect("prefers an explicit worktree base branch", () => {
    const calls: TestCalls = { createWorktree: [], runSetupScript: [] };
    const listRefsResult = refsResult([
      {
        name: "feature",
        isRemote: false,
        current: true,
        isDefault: false,
        worktreePath: projectAPath,
      },
      {
        name: "origin/main",
        isRemote: true,
        remoteName: "origin",
        current: false,
        isDefault: true,
        worktreePath: null,
      },
    ]);
    return Effect.gen(function* () {
      yield* seed;
      const result = yield* callStartThread({
        prompt: "Use the requested base",
        workspace: {
          mode: "worktree",
          baseBranch: "release",
          branch: "t3code/explicit-base",
        },
      });
      const decoded = yield* decodeStartThreadResult(result.structuredContent);
      const snapshotQuery = yield* ProjectionSnapshotQuery;
      const snapshot = yield* snapshotQuery.getShellSnapshot();

      expect(calls.createWorktree[0]?.baseRefName).toBe("release");
      expect(snapshot.threads.find((thread) => thread.id === decoded.threadId)?.branch).toBe(
        "t3code/explicit-base",
      );
    }).pipe(Effect.provide(makeTestLayer(calls, { listRefsResult })));
  });

  it.effect("resolves target, caller, and explicit model selections in order", () => {
    const calls: TestCalls = { createWorktree: [], runSetupScript: [] };
    return Effect.gen(function* () {
      yield* seed;
      const targetDefaultResult = yield* callStartThread({
        prompt: "Use project B's default",
        project: projectBId,
        workspace: { mode: "project" },
      });
      const targetDefault = yield* decodeStartThreadResult(targetDefaultResult.structuredContent);

      const engine = yield* OrchestrationEngineService;
      yield* engine.dispatch({
        type: "project.meta.update",
        commandId: CommandId.make("clear-project-b-default"),
        projectId: projectBId,
        defaultModelSelection: null,
      });
      const callerFallbackResult = yield* callStartThread({
        prompt: "Use the caller's model",
        project: projectBId,
        workspace: { mode: "project" },
      });
      const callerFallback = yield* decodeStartThreadResult(callerFallbackResult.structuredContent);
      const explicitResult = yield* callStartThread({
        prompt: "Use an explicit model",
        project: projectBId,
        providerInstanceId: claudeInstanceId,
        model: "claude-explicit-model",
        workspace: { mode: "project" },
      });
      const explicit = yield* decodeStartThreadResult(explicitResult.structuredContent);
      const snapshotQuery = yield* ProjectionSnapshotQuery;
      const snapshot = yield* snapshotQuery.getShellSnapshot();

      expect(
        snapshot.threads.find((thread) => thread.id === targetDefault.threadId)?.modelSelection,
      ).toEqual({ instanceId: claudeInstanceId, model: "claude-opus-4-6" });
      expect(
        snapshot.threads.find((thread) => thread.id === callerFallback.threadId)?.modelSelection,
      ).toEqual({ instanceId: codexInstanceId, model: "gpt-5-codex" });
      expect(
        snapshot.threads.find((thread) => thread.id === explicit.threadId)?.modelSelection,
      ).toEqual({ instanceId: claudeInstanceId, model: "claude-explicit-model" });
    }).pipe(Effect.provide(makeTestLayer(calls)));
  });

  it.effect("overrides or inherits the caller's interaction mode", () => {
    const calls: TestCalls = { createWorktree: [], runSetupScript: [] };
    return Effect.gen(function* () {
      yield* seed;
      const overriddenResult = yield* callStartThread({
        prompt: "Use default interaction mode",
        interactionMode: "default",
        workspace: { mode: "project" },
      });
      const overridden = yield* decodeStartThreadResult(overriddenResult.structuredContent);
      const inheritedResult = yield* callStartThread({
        prompt: "Inherit plan interaction mode",
        workspace: { mode: "project" },
      });
      const inherited = yield* decodeStartThreadResult(inheritedResult.structuredContent);
      const snapshotQuery = yield* ProjectionSnapshotQuery;
      const snapshot = yield* snapshotQuery.getShellSnapshot();

      expect(
        snapshot.threads.find((thread) => thread.id === overridden.threadId)?.interactionMode,
      ).toBe("default");
      expect(
        snapshot.threads.find((thread) => thread.id === inherited.threadId)?.interactionMode,
      ).toBe("plan");
    }).pipe(Effect.provide(makeTestLayer(calls)));
  });

  it.effect("defaults project resolution to the caller's project", () => {
    const calls: TestCalls = { createWorktree: [], runSetupScript: [] };
    return Effect.gen(function* () {
      yield* seed;
      const result = yield* callStartThread({
        prompt: "Use the caller project",
        workspace: { mode: "project" },
      });
      const decoded = yield* decodeStartThreadResult(result.structuredContent);
      expect(decoded.projectId).toBe(projectAId);
    }).pipe(Effect.provide(makeTestLayer(calls)));
  });

  it.effect("resolves project paths with or without a trailing slash", () => {
    const calls: TestCalls = { createWorktree: [], runSetupScript: [] };
    return Effect.gen(function* () {
      yield* seed;
      for (const project of [projectBPath, `${projectBPath}/`]) {
        const result = yield* callStartThread({
          prompt: `Resolve ${project}`,
          project,
          workspace: { mode: "project" },
        });
        const decoded = yield* decodeStartThreadResult(result.structuredContent);
        expect(decoded.projectId).toBe(projectBId);
      }
    }).pipe(Effect.provide(makeTestLayer(calls)));
  });

  it.effect("reports unknown project ids and paths", () => {
    const calls: TestCalls = { createWorktree: [], runSetupScript: [] };
    return Effect.gen(function* () {
      yield* seed;
      for (const project of ["project-missing", "/tmp/project-missing"]) {
        const result = yield* callStartThread({ prompt: "Missing project", project });
        expect(result.isError).toBe(true);
        expect(errorText(result)).toContain("No active registered T3 project");
        expect(errorText(result)).toContain(project);
      }
    }).pipe(Effect.provide(makeTestLayer(calls)));
  });

  it.effect("denies a scope without orchestration capability before creating a thread", () => {
    const calls: TestCalls = { createWorktree: [], runSetupScript: [] };
    return Effect.gen(function* () {
      yield* seed;
      const snapshotQuery = yield* ProjectionSnapshotQuery;
      const before = yield* snapshotQuery.getShellSnapshot();
      const result = yield* callStartThread(
        { prompt: "Denied", workspace: { mode: "project" } },
        new Set(),
      );
      const after = yield* snapshotQuery.getShellSnapshot();

      expect(result.isError).toBe(true);
      expect(errorText(result)).toBe(
        '[capability-unavailable] This session was not granted the orchestrate capability. Turn on Settings > Integrations > "Agent thread orchestration" and start a new session; the setting only applies to sessions started after it changes.',
      );
      expect(after.threads).toHaveLength(before.threads.length);
    }).pipe(Effect.provide(makeTestLayer(calls)));
  });

  it.effect("clamps the child runtime mode to the caller's level", () => {
    const calls: TestCalls = { createWorktree: [], runSetupScript: [] };
    return Effect.gen(function* () {
      yield* seed;
      const result = yield* callStartThread({
        prompt: "Clamp runtime",
        runtimeMode: "full-access",
        workspace: { mode: "project" },
      });
      const decoded = yield* decodeStartThreadResult(result.structuredContent);
      const snapshotQuery = yield* ProjectionSnapshotQuery;
      const snapshot = yield* snapshotQuery.getSnapshot();
      expect(snapshot.threads.find((thread) => thread.id === decoded.threadId)?.runtimeMode).toBe(
        "approval-required",
      );
    }).pipe(Effect.provide(makeTestLayer(calls)));
  });

  it.effect("rejects incomplete or disabled provider selections", () => {
    const calls: TestCalls = { createWorktree: [], runSetupScript: [] };
    return Effect.gen(function* () {
      yield* seed;
      const missingModel = yield* callStartThread({
        prompt: "Missing model",
        providerInstanceId: codexInstanceId,
      });
      expect(missingModel.isError).toBe(true);
      expect(errorText(missingModel)).toContain("model is required");

      const disabled = yield* callStartThread({
        prompt: "Disabled provider",
        providerInstanceId: disabledInstanceId,
        model: "cursor-model",
      });
      expect(disabled.isError).toBe(true);
      expect(errorText(disabled)).toContain(disabledInstanceId);
      expect(errorText(disabled)).toContain(codexInstanceId);
      expect(errorText(disabled)).toContain(claudeInstanceId);
    }).pipe(Effect.provide(makeTestLayer(calls)));
  });

  it.effect("deletes the half-created thread when worktree creation fails", () => {
    const calls: TestCalls = { createWorktree: [], runSetupScript: [] };
    return Effect.gen(function* () {
      yield* seed;
      const snapshotQuery = yield* ProjectionSnapshotQuery;
      const before = yield* snapshotQuery.getShellSnapshot();
      const result = yield* callStartThread({
        prompt: "Fail worktree",
        project: projectBId,
      });
      const after = yield* snapshotQuery.getSnapshot();
      const activeAfter = yield* snapshotQuery.getShellSnapshot();

      expect(result.isError).toBe(true);
      expect(errorText(result)).toContain("Could not create the child worktree");
      expect(errorText(result)).toContain("deleted the partially created child thread");
      expect(activeAfter.threads).toHaveLength(before.threads.length);
      expect(
        after.threads.find((thread) => thread.id !== callerThreadId)?.deletedAt,
      ).not.toBeNull();
    }).pipe(Effect.provide(makeTestLayer(calls, { failCreateWorktree: true })));
  });

  it.effect("uses the project root without creating a worktree", () => {
    const calls: TestCalls = { createWorktree: [], runSetupScript: [] };
    return Effect.gen(function* () {
      yield* seed;
      const result = yield* callStartThread({
        prompt: "Use project root",
        project: projectBId,
        workspace: { mode: "project" },
      });
      const decoded = yield* decodeStartThreadResult(result.structuredContent);
      expect(calls.createWorktree).toHaveLength(0);
      expect(calls.runSetupScript).toHaveLength(0);
      expect(decoded.branch).toBeNull();
      expect(decoded.worktreePath).toBeNull();
    }).pipe(Effect.provide(makeTestLayer(calls)));
  });
});
