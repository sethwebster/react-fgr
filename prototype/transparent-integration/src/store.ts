export interface CounterState {
  count: number;
  label: string;
}

let state: CounterState = { count: 0, label: "ready" };
const listeners = new Set<() => void>();

export const counterStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  snapshot() {
    return state;
  },
  increment() {
    state = { ...state, count: state.count + 1 };
    listeners.forEach((listener) => listener());
  },
};
