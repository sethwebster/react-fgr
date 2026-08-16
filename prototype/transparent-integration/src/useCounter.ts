import { useSyncExternalStore } from "react";
import { counterStore, type CounterState } from "./store";

export function useCounter(): CounterState & {
  doubled: number;
  increment: () => void;
} {
  const state = useSyncExternalStore(counterStore.subscribe, counterStore.snapshot, counterStore.snapshot);
  return {
    ...state,
    doubled: state.count * 2,
    increment: counterStore.increment,
  };
}
