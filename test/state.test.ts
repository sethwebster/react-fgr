import { describe, expect, it } from "vitest";
import { useMutableState } from "../src/state.js";

describe("useMutableState package entry", () => {
  it("fails clearly when source runs without the compiler", () => {
    expect(() => useMutableState({ value: 1 })).toThrow(
      "react-fgr: useMutableState requires the react-fgr compiler",
    );
  });
});
