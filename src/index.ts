export { compile, describeGraph, analyzeModule, parseModule } from "./compiler/index.js";
export type { CompileOptions, CompileResult } from "./compiler/index.js";
export type {
  Binding,
  ComponentIR,
  Diagnostic,
  EffectIR,
  HookIR,
  ModuleIR,
  Mode,
  View,
} from "./compiler/ir.js";
