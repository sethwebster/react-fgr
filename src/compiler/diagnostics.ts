/**
 * Diagnostic policy shared by the Vite plugin and the CLI.
 *
 * Most `error` diagnostics are per-component bailouts: the unit keeps running
 * on React behind the compatibility boundary, so the module still executes.
 * FATAL codes are different — either the emitted module cannot execute or the
 * compiler recognized source whose fallback behavior would be observably
 * wrong, so the build must stop.
 */

import type { Diagnostic } from "./ir.js";

/** Codes that cannot safely fall back to a compatibility boundary. */
export const FATAL_CODES: ReadonlySet<string> = new Set([
  "unknown-component",
  "manifest-abi",
  "mutable-alias-write",
  "mutable-render-write",
  "mutable-write-operator",
  "mutable-dynamic-path",
  "mutable-proto-write",
  "mutable-method-write",
]);

export const isFatal = (diagnostic: Diagnostic): boolean => FATAL_CODES.has(diagnostic.code);

export function formatDiagnostic(diagnostic: Diagnostic, filename: string): string {
  const where = diagnostic.line ? `${filename}:${diagnostic.line}:${diagnostic.column ?? 0}` : filename;
  const unit = diagnostic.component ? ` (${diagnostic.component})` : "";
  return `${diagnostic.severity}: [${diagnostic.code}] ${where}${unit} — ${diagnostic.message}`;
}
