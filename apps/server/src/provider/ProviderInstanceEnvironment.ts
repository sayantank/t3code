import type { ProviderInstanceEnvironment } from "@t3tools/contracts";

export const T3CODE_ENV_MARKER = "T3CODE";

/**
 * T3 sets T3CODE=1 so agents and their subprocesses can detect they run under T3 Code.
 * Instance variables are applied afterwards and may override it.
 */
export function mergeProviderInstanceEnvironment(
  environment: ProviderInstanceEnvironment | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...baseEnv, [T3CODE_ENV_MARKER]: "1" };
  for (const variable of environment ?? []) {
    next[variable.name] = variable.value;
  }
  return next;
}
