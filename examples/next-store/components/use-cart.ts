"use client";
import { useSyncExternalStore } from "react";
import { getServerSnapshot, getSnapshot, subscribe, type CartState } from "../lib/cart-store";

export function useCart(): CartState {
  const state = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return { lines: state.lines, open: state.open };
}
