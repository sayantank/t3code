import {
  StartThreadError,
  StartThreadInput,
  StartThreadResult,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Crypto from "effect/Crypto";
import { Tool, Toolkit } from "effect/unstable/ai";

import * as GitWorkflowService from "../../../git/GitWorkflowService.ts";
import * as ThreadBootstrap from "../../../orchestration/Services/ThreadBootstrapService.ts";
import * as ProjectionSnapshotQuery from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";
import * as ProviderRegistry from "../../../provider/Services/ProviderRegistry.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export function describeEnabledProviderInstances(providers: ReadonlyArray<ServerProvider>): string {
  const enabled = providers.filter((provider) => provider.enabled);
  if (enabled.length === 0) {
    return "none";
  }
  return enabled
    .map((provider) => {
      const models = provider.models
        .map((model) => `${model.slug}${model.isDefault ? " (default)" : ""}`)
        .join(", ");
      return `${provider.instanceId} [${provider.driver}]: ${models || "no advertised models"}`;
    })
    .join("; ");
}

const description =
  "Creates a real T3 thread the user can see and reply to, sends prompt as its first user message verbatim, and returns as soon as that turn is queued without waiting for the child to finish. project accepts an id or the absolute path of a project already registered in T3 and never registers a new project. The default workspace is a fresh Git worktree on a new branch. The child inherits the caller's runtime and interaction modes unless overridden, and its runtime cannot be more permissive than the caller's. Omit providerInstanceId and model to use the target project's default model (then the caller's); to override, pass an enabled provider instance id and a model slug together. Invalid selections fail with the list of enabled instances and models.";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadBootstrap.ThreadBootstrapService,
  ProjectionSnapshotQuery.ProjectionSnapshotQuery,
  ProviderRegistry.ProviderRegistry,
  ServerSettings.ServerSettingsService,
  GitWorkflowService.GitWorkflowService,
  Crypto.Crypto,
];

export const StartThreadTool = Tool.make("start_thread", {
  description,
  parameters: StartThreadInput,
  success: StartThreadResult,
  failure: StartThreadError,
  dependencies,
})
  .annotate(Tool.Title, "Start a T3 thread")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

export const OrchestrationToolkit = Toolkit.make(StartThreadTool);
