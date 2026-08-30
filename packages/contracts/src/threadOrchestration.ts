import * as Schema from "effect/Schema";

import { EnvironmentId, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInteractionMode, RuntimeMode } from "./orchestration.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

const NonBlankPrompt = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      value.trim().length > 0 || "prompt must contain at least one non-whitespace character",
  ),
);

const StartThreadWorktreeWorkspace = Schema.Struct({
  mode: Schema.Literal("worktree").annotate({
    description: "Creates the child thread in a fresh Git worktree.",
  }),
  baseBranch: Schema.optional(TrimmedNonEmptyString).annotate({
    description: "Base branch for the worktree; defaults to the remote default or current branch.",
  }),
  branch: Schema.optional(TrimmedNonEmptyString).annotate({
    description: "New worktree branch name; defaults to a temporary t3code branch.",
  }),
});

const StartThreadProjectWorkspace = Schema.Struct({
  mode: Schema.Literal("project").annotate({
    description: "Runs the child thread in the registered project's workspace root.",
  }),
});

export const StartThreadInput = Schema.Struct({
  prompt: NonBlankPrompt.annotate({
    description:
      "First user message sent to the child thread verbatim; whitespace-only text is rejected.",
  }),
  project: Schema.optional(TrimmedNonEmptyString).annotate({
    description:
      "Registered project id or exact absolute workspace-root path; defaults to the caller's project.",
  }),
  workspace: Schema.optional(
    Schema.Union([StartThreadWorktreeWorkspace, StartThreadProjectWorkspace]),
  ).annotate({
    description: "Child workspace mode; defaults to a fresh Git worktree.",
  }),
  providerInstanceId: Schema.optional(ProviderInstanceId).annotate({
    description: "Enabled provider instance for the child; must be supplied together with model.",
  }),
  model: Schema.optional(TrimmedNonEmptyString).annotate({
    description:
      "Provider model slug for the child; must be supplied together with providerInstanceId.",
  }),
  runtimeMode: Schema.optional(RuntimeMode).annotate({
    description: "Child runtime mode; defaults to and cannot exceed the caller's runtime mode.",
  }),
  interactionMode: Schema.optional(ProviderInteractionMode).annotate({
    description: "Child interaction mode; defaults to the caller's interaction mode.",
  }),
  title: Schema.optional(TrimmedNonEmptyString).annotate({
    description:
      "Initial child thread title; defaults to T3's title derived from the first message.",
  }),
});
export type StartThreadInput = typeof StartThreadInput.Type;

export const StartThreadResult = Schema.Struct({
  environmentId: EnvironmentId.annotate({
    description: "Environment that owns the new thread.",
  }),
  projectId: ProjectId.annotate({
    description: "Registered project that owns the new thread.",
  }),
  threadId: ThreadId.annotate({
    description: "Identifier of the new child thread.",
  }),
  branch: Schema.NullOr(TrimmedNonEmptyString).annotate({
    description: "Created worktree branch, or null when using the project workspace.",
  }),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString).annotate({
    description: "Created worktree path, or null when using the project workspace.",
  }),
  route: Schema.String.annotate({
    description: "Relative T3 route for opening the new child thread.",
  }),
  status: Schema.Literal("started").annotate({
    description: "Confirms that the child's first turn was persisted and queued.",
  }),
});
export type StartThreadResult = typeof StartThreadResult.Type;

export const StartThreadErrorReason = Schema.Literals([
  "capability-unavailable",
  "caller-thread-not-found",
  "project-not-found",
  "provider-instance-invalid",
  "model-required",
  "workspace-unavailable",
  "bootstrap-failed",
]);
export type StartThreadErrorReason = typeof StartThreadErrorReason.Type;

export class StartThreadError extends Schema.TaggedErrorClass<StartThreadError>()(
  "StartThreadError",
  {
    reason: StartThreadErrorReason.annotate({
      description: "Machine-readable reason the child thread could not be started.",
    }),
    message: TrimmedNonEmptyString.annotate({
      description: "Specific failure detail suitable for reporting to the user.",
    }),
  },
) {}
