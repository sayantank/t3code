import type { OrchestrationCommand, OrchestrationDispatchCommandError } from "@t3tools/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

import type { OrchestrationEngineShape } from "./OrchestrationEngine.ts";

type BootstrapTurnStartCommand = Extract<OrchestrationCommand, { type: "thread.turn.start" }>;
type DispatchOrigin = NonNullable<Parameters<OrchestrationEngineShape["dispatch"]>[1]>["origin"];

export interface ThreadBootstrapServiceShape {
  readonly bootstrapTurnStart: (input: {
    readonly command: BootstrapTurnStartCommand;
    readonly origin?: DispatchOrigin | undefined;
  }) => Effect.Effect<{ readonly sequence: number }, OrchestrationDispatchCommandError>;
}

export class ThreadBootstrapService extends Context.Service<
  ThreadBootstrapService,
  ThreadBootstrapServiceShape
>()("t3/orchestration/Services/ThreadBootstrapService") {}
