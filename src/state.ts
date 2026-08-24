export type MutableStateSetter<T> = (next: T | ((previous: T) => T)) => void;

/**
 * Compiler-owned hierarchical state. The react-fgr transform removes this
 * call and lowers writes to immutable, path-targeted source updates.
 */
export function useMutableState<T>(initial: T | (() => T)): [T, MutableStateSetter<T>] {
  void initial;
  throw new Error("react-fgr: useMutableState requires the react-fgr compiler");
}
