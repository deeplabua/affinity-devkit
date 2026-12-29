/** Prefix of the one console line that carries a script's JSON result. */
export const MARKER = "__AFFINITY_DEVKIT__";

/**
 * Turns a library function into a script for Affinity's `execute_script`.
 * Scripts there return nothing, so the result is printed as one marker line;
 * errors are caught and printed the same way. BigInt values (node ids) are
 * written as strings.
 */
export function wrapScript<A>(fn: (args: A) => unknown, args: A): string {
  return `'use strict';
const __marker = ${JSON.stringify(MARKER)};
const __replacer = (key, value) => (typeof value === 'bigint' ? value.toString() : value);
try {
  const __result = (${fn.toString()})(${JSON.stringify(args ?? null)});
  console.log(__marker + JSON.stringify({ ok: true, result: __result === undefined ? null : __result }, __replacer));
} catch (error) {
  // A plain Error is a message meant for the caller; any other kind (TypeError…) is a bug: keep its stack.
  const __plain = error instanceof Error && error.name === 'Error';
  console.log(__marker + JSON.stringify({ ok: false, error: __plain ? error.message : String((error && error.stack) || error) }));
}
`;
}
