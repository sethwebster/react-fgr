import { describe, expect, it } from "vitest";
import { reactEventName } from "../src/shared/dom-tables.js";

/**
 * A React handler prop maps to a DOM event by lowercasing its suffix, and the
 * exceptions are the whole story. Two of them are events whose own name ends in
 * "Capture", which the phase-suffix rule was eating: `onGotPointerCapture`
 * resolved to a capture-phase listener for `gotpointer`, an event that does not
 * exist, so it never fired and nothing said so.
 */
describe("reactEventName", () => {
  it("lowercases an ordinary handler suffix", () => {
    expect(reactEventName("onClick")).toEqual({ type: "click", capture: false });
    expect(reactEventName("onKeyDown")).toEqual({ type: "keydown", capture: false });
    expect(reactEventName("onTransitionEnd")).toEqual({ type: "transitionend", capture: false });
    expect(reactEventName("onCanPlayThrough")).toEqual({ type: "canplaythrough", capture: false });
  });

  it("reads a trailing Capture as the phase", () => {
    expect(reactEventName("onClickCapture")).toEqual({ type: "click", capture: true });
    expect(reactEventName("onKeyDownCapture")).toEqual({ type: "keydown", capture: true });
  });

  it("keeps an event whose own name ends in Capture", () => {
    expect(reactEventName("onGotPointerCapture")).toEqual({ type: "gotpointercapture", capture: false });
    expect(reactEventName("onLostPointerCapture")).toEqual({ type: "lostpointercapture", capture: false });
  });

  it("still reads the doubled suffix as that event's capture phase", () => {
    expect(reactEventName("onGotPointerCaptureCapture")).toEqual({ type: "gotpointercapture", capture: true });
    expect(reactEventName("onLostPointerCaptureCapture")).toEqual({ type: "lostpointercapture", capture: true });
  });

  it("keeps React's one spelling exception", () => {
    expect(reactEventName("onDoubleClick")).toEqual({ type: "dblclick", capture: false });
    expect(reactEventName("onDoubleClickCapture")).toEqual({ type: "dblclick", capture: true });
  });

  it("is not fooled by a non-handler", () => {
    expect(reactEventName("once")).toBeNull();
    expect(reactEventName("on")).toBeNull();
    expect(reactEventName("only")).toBeNull();
  });
});
