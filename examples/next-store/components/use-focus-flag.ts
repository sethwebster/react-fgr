"use client";

import { useState } from "react";

export function useFocusFlag() {
  const [isActive, setIsActive] = useState(false);
  return {
    isActive,
    toggle: () => setIsActive(!isActive),
  };
}
