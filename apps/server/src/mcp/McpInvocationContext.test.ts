import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  PreviewAutomationUnavailableError,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "./McpInvocationContext.ts";

it.effect("reports the scoped credential context when an MCP capability is unavailable", () => {
  const invocation: McpInvocationContext.McpInvocationScope = {
    environmentId: EnvironmentId.make("environment-1"),
    threadId: ThreadId.make("thread-1"),
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
    capabilities: new Set(),
    issuedAt: 1,
  };

  return Effect.gen(function* () {
    for (const capability of ["preview", "orchestrate"] as const) {
      const error = yield* McpInvocationContext.requireMcpCapability(capability).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
        Effect.flip,
      );

      expect(error).toBeInstanceOf(PreviewAutomationUnavailableError);
      expect(error).toMatchObject({
        capability,
        environmentId: invocation.environmentId,
        threadId: invocation.threadId,
        providerSessionId: invocation.providerSessionId,
        providerInstanceId: invocation.providerInstanceId,
      });
      expect(error.message).toBe(`MCP credential does not grant the ${capability} capability.`);
    }
  });
});

it.effect("accepts each granted MCP capability", () => {
  const invocation: McpInvocationContext.McpInvocationScope = {
    environmentId: EnvironmentId.make("environment-1"),
    threadId: ThreadId.make("thread-1"),
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
    capabilities: new Set(["preview", "orchestrate"]),
    issuedAt: 1,
  };

  return Effect.gen(function* () {
    for (const capability of invocation.capabilities) {
      const resolved = yield* McpInvocationContext.requireMcpCapability(capability).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
      );
      expect(resolved).toBe(invocation);
    }
  });
});
