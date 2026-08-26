/**
 * Immutable React 19.2.8 event/checkpoint oracle for #92.
 *
 * The ordinary differential harness runs in happy-dom and wraps React updates
 * in `act`, which erases the browser boundary this fixture measures. This app
 * instead dispatches a real Chromium event against independently served Vite
 * development and production React builds. The checked-in JSON is the oracle;
 * this test only recreates it and fails on any trace drift.
 */
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { build as viteBuild, createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import reactFgr from "../src/vite.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const oraclePath = join(repositoryRoot, "test/differential/fixtures/react-event-transaction-oracle.json");
const runtimeModule = join(repositoryRoot, "src/runtime/index.ts");
const reactCompatModule = join(repositoryRoot, "src/runtime/react.ts");

interface Observation {
  reactVersion: string;
  reactDomVersion: string;
  reactDevBuild: boolean;
  buildMode: "development" | "production";
  strictMode: boolean;
  trace: string[];
  dom: string;
}

type CompiledObservation = Pick<Observation, "buildMode" | "strictMode" | "trace" | "dom">;
interface ChangeObservation extends Observation {
  input: string;
  bubbleDom: string;
  bubbleInput: string;
  writeFreeInput: string;
}
type CompiledChangeObservation = CompiledObservation & Pick<
  ChangeObservation,
  "input" | "bubbleDom" | "bubbleInput" | "writeFreeInput"
>;

interface ControlledRestorationObservation extends Observation {
  input: string;
  immediateDom: string;
  immediateInput: string;
  writeFreeInput: string;
  writeFreeInputInvocations: number;
  writeFreeChangeInvocations: number;
  mutations: number;
  inputInvocations: number;
  changeInvocations: number;
  laterTrace: string[];
  laterImmediateDom: string;
  laterDom: string;
  interleavedTrace: string[];
  interleavedImmediatePendingDom: string;
  interleavedImmediateControlledDom: string;
  interleavedImmediateInput: string;
  interleavedPendingDom: string;
  interleavedControlledDom: string;
  interleavedInput: string;
  writeFreeInterleavedTrace: string[];
  writeFreeInterleavedImmediatePendingDom: string;
  writeFreeInterleavedImmediateInput: string;
  writeFreeInterleavedPendingDom: string;
  writeFreeInterleavedInput: string;
  unchangedInterleavedTrace: string[];
  unchangedInterleavedImmediatePendingDom: string;
  unchangedInterleavedImmediateInput: string;
  unchangedInterleavedImmediateWriteDom: string;
  unchangedInterleavedPendingDom: string;
  unchangedInterleavedInput: string;
  unchangedInterleavedWriteDom: string;
}

type CompiledControlledRestorationObservation = Omit<
  ControlledRestorationObservation,
  "reactVersion" | "reactDomVersion" | "reactDevBuild"
>;

interface EqualityCaseObservation {
  name: string;
  trace: string[];
  dom: string;
  afterDispatchDom: string;
  renders: number;
  recomputes: number;
  layouts: number;
  passives: number;
  mutations: number;
  updaterCalls: number;
}

interface EqualityObservation {
  sourceCommit: string;
  reactVersion: string;
  reactDomVersion: string;
  reactDevBuild: boolean;
  buildMode: "development" | "production";
  strictMode: boolean;
  cases: EqualityCaseObservation[];
}

type CompiledEqualityCaseObservation = Omit<EqualityCaseObservation, "renders"> & { renders: 0 };
interface CompiledEqualityObservation {
  buildMode: EqualityObservation["buildMode"];
  strictMode: EqualityObservation["strictMode"];
  mountSetups: number;
  cases: CompiledEqualityCaseObservation[];
}

interface Oracle {
  schemaVersion: 1;
  sourceCommit: string;
  reactVersion: string;
  strictMode: false;
  cases: {
    "three-handler-error-checkpoint": Record<"development" | "production", Observation>;
    "trusted-click-two-checkpoint": Record<"development" | "production", Observation>;
    "trusted-input-change": Record<"development" | "production", ChangeObservation>;
    "scripted-controlled-restoration": Record<"development" | "production", ControlledRestorationObservation>;
    "trusted-path-snapshot": Record<"development" | "production", Observation>;
    "trusted-handler-snapshot": Record<"development" | "production", Observation>;
    "trusted-prewrite-microtask": Record<"development" | "production", Observation>;
    "scripted-path-snapshot": Record<"development" | "production", Observation>;
    "scripted-handler-snapshot": Record<"development" | "production", Observation>;
    "scripted-equality-work-attribution": Record<"development" | "production", EqualityObservation>;
  };
}

const APP = `
  import { StrictMode, createElement, useEffect, useLayoutEffect, useMemo, useRef, useState, version } from "react";
  import { version as reactDomVersion } from "react-dom";
  import { createRoot } from "react-dom/client";

  const strictMode = false;
  const trace = [];
  const record = (entry) => trace.push(entry);
  const expectedEventError = new Error("event-boom");

  window.addEventListener("error", (event) => {
    record("window-error:" + (event.error?.message ?? event.message));
    if (event.error === expectedEventError) event.preventDefault();
  });

  const equalityStats = Object.create(null);
  const equalityDirect = Object.create(null);
  const equalityCaseNames = [
    "equal-value",
    "equal-functional",
    "revert",
    "revert-direct",
    "nan",
    "minus-zero",
    "new-object",
    "two-source",
  ];

  function freshEqualityStats(name) {
    return (equalityStats[name] = {
      renders: 0,
      recomputes: 0,
      layouts: 0,
      passives: 0,
      updaterCalls: 0,
    });
  }

  function equalityText(value) {
    if (typeof value === "number" && Object.is(value, -0)) return "-0";
    if (value && typeof value === "object") return "object:" + value.value;
    return String(value);
  }

  function EqualityCase({ name, initial }) {
    const [value, setValue] = useState(initial);
    const stats = equalityStats[name] || freshEqualityStats(name);
    stats.renders++;
    const derived = useMemo(() => {
      stats.recomputes++;
      return equalityText(value);
    }, [value]);
    useLayoutEffect(() => {
      stats.layouts++;
      record(name + ":layout:" + derived);
    }, [value]);
    useEffect(() => {
      stats.passives++;
      record(name + ":passive:" + derived);
    }, [value]);

    equalityDirect[name] = () => {
      record(name + ":direct:" + equalityText(value));
      setValue((previous) => {
        stats.updaterCalls++;
        return previous + 2;
      });
    };

    const update = () => {
      record(name + ":handler:" + equalityText(value));
      if (name === "equal-value") setValue(0);
      else if (name === "equal-functional") {
        setValue((previous) => {
          stats.updaterCalls++;
          return previous;
        });
      } else if (name === "revert" || name === "revert-direct") {
        setValue(1);
        setValue(0);
      } else if (name === "nan") setValue(Number.NaN);
      else if (name === "minus-zero") setValue(-0);
      else if (name === "new-object") setValue({ value: 0 });
    };

    return <button id={"equality-" + name} onClick={update}><output>{derived}</output></button>;
  }

  function TwoSourceEqualityCase() {
    const name = "two-source";
    const [a, setA] = useState(0);
    const [b, setB] = useState(0);
    const stats = equalityStats[name] || freshEqualityStats(name);
    stats.renders++;
    const derived = useMemo(() => {
      stats.recomputes++;
      return a + ":" + b;
    }, [a, b]);
    useLayoutEffect(() => {
      stats.layouts++;
      record(name + ":layout:" + derived);
    }, [a, b]);
    useEffect(() => {
      stats.passives++;
      record(name + ":passive:" + derived);
    }, [a, b]);
    return (
      <button id="equality-two-source" onClick={() => {
        record(name + ":handler:" + derived);
        setA(1);
        setA(0);
        setB(1);
      }}><output>{derived}</output></button>
    );
  }

  function App() {
    const [n, setN] = useState(0);
    const [text, setText] = useState("seed");
    const [trustedCapture, setTrustedCapture] = useState("idle");
    const [bubbleText, setBubbleText] = useState("seed");
    const [restored, setRestored] = useState("seed");
    const [replacement, setReplacement] = useState(false);
    const [queued, setQueued] = useState(0);
    const [interleavedPending, setInterleavedPending] = useState(0);
    const [interleavedText, setInterleavedText] = useState("seed");
    const [writeFreePending, setWriteFreePending] = useState(0);
    const [unchangedPending, setUnchangedPending] = useState(0);
    const [nonsemanticWrite, setNonsemanticWrite] = useState(0);
    const incrementQueued = () => setQueued((value) => value + 1);
    const mounted = useRef(false);

    useLayoutEffect(() => {
      if (mounted.current) record("layout:" + n);
    }, [n]);

    useLayoutEffect(() => { record("queued-layout:" + queued); }, [queued]);

    useLayoutEffect(() => { record("restoration-layout:" + restored); }, [restored]);
    useEffect(() => { record("restoration-passive:" + restored); }, [restored]);
    useLayoutEffect(() => { record("interleaved-pending-layout:" + interleavedPending); }, [interleavedPending]);
    useLayoutEffect(() => { record("interleaved-controlled-layout:" + interleavedText); }, [interleavedText]);
    useEffect(() => { record("interleaved-pending-passive:" + interleavedPending); }, [interleavedPending]);
    useEffect(() => { record("interleaved-controlled-passive:" + interleavedText); }, [interleavedText]);
    useLayoutEffect(() => { record("write-free-pending-layout:" + writeFreePending); }, [writeFreePending]);
    useEffect(() => { record("write-free-pending-passive:" + writeFreePending); }, [writeFreePending]);
    useLayoutEffect(() => { record("unchanged-pending-layout:" + unchangedPending); }, [unchangedPending]);
    useEffect(() => { record("unchanged-pending-passive:" + unchangedPending); }, [unchangedPending]);

    useEffect(() => {
      if (mounted.current) record("passive:" + n);
      else {
        mounted.current = true;
        window.__ready = true;
      }
    }, [n]);

    return (
      <main>
      <section
        id="outer"
        onClickCapture={() => {
          record("error-capture:" + n);
          setN(1);
        }}
        onClick={() => {
          record("error-outer:" + n);
          setN(3);
        }}
      >
        <button
          id="target"
          onClick={() => {
            record("error-inner:" + n);
            setN(2);
            throw expectedEventError;
          }}
        >dispatch</button>
        <output id="value">{n}</output>
        <input
          id="controlled"
          value={text}
          onInputCapture={() => {
            record("input-capture:" + trustedCapture);
            setTrustedCapture("CAPTURED");
          }}
          onChange={(event) => {
            record("change:" + text + "->" + event.target.value);
            setText(event.target.value.toUpperCase());
          }}
        />
        <output id="controlled-value">{text}</output>
        <output id="trusted-capture-value">{trustedCapture}</output>
        <input
          id="trusted-bubble-controlled"
          value={bubbleText}
          onChange={(event) => {
            record("trusted-bubble-change:" + bubbleText + "->" + event.target.value);
            setBubbleText(event.target.value.toUpperCase());
          }}
        />
        <output id="trusted-bubble-value">{bubbleText}</output>
        <input
          id="restoration-controlled"
          value={restored}
          onInput={(event) => record("restoration-input:" + restored + "->" + event.target.value)}
          onChange={(event) => {
            record("restoration-change:" + restored + "->" + event.target.value);
            setRestored(event.target.value.toUpperCase());
          }}
        />
        <output id="restoration-value">{restored}</output>
        <input
          id="restoration-write-free"
          value="fixed"
          onInput={(event) => record("restoration-write-free-input:" + event.target.value)}
          onChange={(event) => record("restoration-write-free-change:" + event.target.value)}
        />
      </section>
      <section id="interleaved-controls">
        <button id="interleaved-pending" onClick={() => {
          record("interleaved-click:" + interleavedPending);
          setInterleavedPending(1);
        }}>interleaved</button>
        <output id="interleaved-pending-value">{interleavedPending}</output>
        <input
          id="interleaved-controlled"
          value={interleavedText}
          onInput={(event) => record("interleaved-input:" + interleavedText + "->" + event.target.value)}
          onChange={(event) => {
            record("interleaved-change:" + interleavedText + "->" + event.target.value);
            setInterleavedText(event.target.value.toUpperCase());
          }}
        />
        <output id="interleaved-controlled-value">{interleavedText}</output>
        <button id="write-free-pending" onClick={() => {
          record("write-free-pending-click:" + writeFreePending);
          setWriteFreePending(1);
        }}>write-free pending</button>
        <output id="write-free-pending-value">{writeFreePending}</output>
        <button id="unchanged-pending" onClick={() => {
          record("unchanged-pending-click:" + unchangedPending);
          setUnchangedPending(1);
        }}>unchanged pending</button>
        <output id="unchanged-pending-value">{unchangedPending}</output>
        <input
          id="write-free-interleaved"
          value="fixed"
          onInput={(event) => {
            record("write-free-interleaved-input:" + event.target.value);
            setNonsemanticWrite(nonsemanticWrite + 1);
          }}
          onChange={(event) => record("write-free-interleaved-change:" + event.target.value)}
        />
        <output id="nonsemantic-write-value">{nonsemanticWrite}</output>
      </section>
      <section
        id="path-outer"
        onClickCapture={() => {
          record("path-capture:path-outer");
          document.getElementById("path-parent").remove();
        }}
        onClick={() => record("path-bubble:path-outer")}
      >
        <div id="path-parent" onClick={() => record("path-bubble:path-parent")}>
          <button id="path-target" onClick={() => record("path-target:path-target")}>path</button>
        </div>
      </section>
      <section
        id="handler-outer"
        onClickCapture={() => {
          record("handler-capture:handler-outer");
          setReplacement(true);
        }}
        onClick={() => record("handler-bubble:handler-outer")}
      >
        <button
          id="handler-target"
          onClick={replacement
            ? () => record("handler-replacement")
            : () => record("handler-original:dom=" + document.getElementById("handler-target").textContent)}
        >{replacement ? "replacement" : "original"}</button>
      </section>
      <button
        id="prewrite-target"
        onClick={() => {
          queueMicrotask(incrementQueued);
          setQueued(5);
        }}
      >{queued}</button>
      <section id="equality-cases">
        <EqualityCase name="equal-value" initial={0} />
        <EqualityCase name="equal-functional" initial={0} />
        <EqualityCase name="revert" initial={0} />
        <EqualityCase name="revert-direct" initial={0} />
        <EqualityCase name="nan" initial={Number.NaN} />
        <EqualityCase name="minus-zero" initial={0} />
        <EqualityCase name="new-object" initial={{ value: 0 }} />
        <TwoSourceEqualityCase />
      </section>
      </main>
    );
  }

  const app = <App />;
  createRoot(document.getElementById("root")).render(strictMode ? <StrictMode>{app}</StrictMode> : app);

  window.__runEventOracle = async () => {
    if (window.__eventOracleRan) throw new Error("event oracle may run only once per page");
    window.__eventOracleRan = true;
    trace.length = 0;
    const target = document.getElementById("target");
    const nativeTarget = () => record("native-target:dom=" + document.getElementById("value").textContent);
    target.addEventListener("click", nativeTarget);
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    target.removeEventListener("click", nativeTarget);
    record("after-dispatch:dom=" + document.getElementById("value").textContent);
    // This is the observed caller boundary, not a settling wait. A macrotask or
    // DOM-stability poll would erase #92's requirement that React 19.2.8's
    // discrete-event layout and passive work precede the caller's microtask.
    // Any environment or React patch that changes that order is oracle drift
    // and must fail rather than be normalized.
    await new Promise((resolve) => queueMicrotask(resolve));
    record("caller-microtask:dom=" + document.getElementById("value").textContent);
    return {
      reactVersion: version,
      reactDomVersion,
      reactDevBuild: Object.prototype.hasOwnProperty.call(createElement("div"), "_store"),
      buildMode: import.meta.env.MODE,
      strictMode,
      trace: [...trace],
      dom: document.getElementById("value").textContent,
    };
  };

  window.__prepareTrustedEventOracle = () => {
    if (window.__trustedEventOracleRan) throw new Error("trusted event oracle may run only once per page");
    window.__trustedEventOracleRan = true;
    trace.length = 0;
    const target = document.getElementById("target");
    target.addEventListener(
      "click",
      () => record("native-target:dom=" + document.getElementById("value").textContent),
      { once: true },
    );
    document.addEventListener(
      "click",
      () => {
        record("document-bubble:dom=" + document.getElementById("value").textContent);
        queueMicrotask(() => record("document-bubble-microtask:dom=" + document.getElementById("value").textContent));
      },
      { once: true },
    );
  };

  window.__readTrustedEventOracle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    return {
      reactVersion: version,
      reactDomVersion,
      reactDevBuild: Object.prototype.hasOwnProperty.call(createElement("div"), "_store"),
      buildMode: import.meta.env.MODE,
      strictMode,
      trace: [...trace],
      dom: document.getElementById("value").textContent,
    };
  };

  window.__prepareTrustedChangeOracle = () => {
    if (window.__trustedChangeOracleRan) throw new Error("trusted change oracle may run only once per page");
    window.__trustedChangeOracleRan = true;
    trace.length = 0;
    document.addEventListener("input", (event) => {
      if (event.target.id === "controlled") {
        record("trusted-input-document:dom=" + document.getElementById("controlled-value").textContent +
          ":input=" + document.getElementById("controlled").value +
          ":capture=" + document.getElementById("trusted-capture-value").textContent);
      } else if (event.target.id === "trusted-bubble-controlled") {
        record("trusted-bubble-document:dom=" + document.getElementById("trusted-bubble-value").textContent +
          ":input=" + event.target.value);
      } else if (event.target.id === "restoration-write-free") {
        record("trusted-write-free-document:input=" + event.target.value);
      }
    });
  };

  window.__readTrustedChangeOracle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    return {
      reactVersion: version,
      reactDomVersion,
      reactDevBuild: Object.prototype.hasOwnProperty.call(createElement("div"), "_store"),
      buildMode: import.meta.env.MODE,
      strictMode,
      trace: [...trace],
      dom: document.getElementById("controlled-value").textContent,
      input: document.getElementById("controlled").value,
      bubbleDom: document.getElementById("trusted-bubble-value").textContent,
      bubbleInput: document.getElementById("trusted-bubble-controlled").value,
      writeFreeInput: document.getElementById("restoration-write-free").value,
    };
  };

  window.__runControlledRestorationOracle = async () => {
    trace.length = 0;
    const input = document.getElementById("restoration-controlled");
    const output = document.getElementById("restoration-value");
    let mutations = 0;
    const observer = new MutationObserver((records) => { mutations += records.length; });
    observer.observe(output, { characterData: true, childList: true, subtree: true });
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value").set.call(input, "typed");
    input.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true, data: "typed" }));
    const immediateInput = input.value;
    const immediateDom = output.textContent;
    const writeFree = document.getElementById("restoration-write-free");
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(writeFree), "value").set.call(writeFree, "typed");
    writeFree.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true, data: "typed" }));
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(writeFree), "value").set.call(writeFree, "typed");
    writeFree.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true, data: "typed" }));
    const writeFreeInput = writeFree.value;
    await new Promise((resolve) => queueMicrotask(resolve));
    await new Promise((resolve) => queueMicrotask(resolve));
    mutations += observer.takeRecords().length;
    observer.disconnect();
    const controlledTrace = [...trace];
    trace.length = 0;
    // Deliberately reuse the frozen error-producing ordinary row: after the
    // controlled checkpoint it proves both fresh scheduling and the unchanged
    // browser error channel in one exact later dispatch.
    const laterTarget = document.getElementById("target");
    const laterOutput = document.getElementById("value");
    if (!laterTarget || !laterOutput) {
      throw new Error("missing later target: " + [...document.querySelectorAll("[id]")].map((node) => node.id).join(","));
    }
    laterTarget.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    const laterImmediateDom = laterOutput.textContent;
    await new Promise((resolve) => queueMicrotask(resolve));
    await new Promise((resolve) => queueMicrotask(resolve));
    const laterTrace = [...trace];
    const laterDom = laterOutput.textContent;
    trace.length = 0;
    const interleavedPending = document.getElementById("interleaved-pending");
    const interleavedPendingOutput = document.getElementById("interleaved-pending-value");
    const interleavedInput = document.getElementById("interleaved-controlled");
    const interleavedOutput = document.getElementById("interleaved-controlled-value");
    interleavedPending.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(interleavedInput), "value").set.call(interleavedInput, "typed");
    interleavedInput.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true, data: "typed" }));
    const interleavedImmediatePendingDom = interleavedPendingOutput.textContent;
    const interleavedImmediateControlledDom = interleavedOutput.textContent;
    const interleavedImmediateInput = interleavedInput.value;
    await new Promise((resolve) => queueMicrotask(resolve));
    await new Promise((resolve) => queueMicrotask(resolve));
    const interleavedTrace = [...trace];
    const interleavedPendingDom = interleavedPendingOutput.textContent;
    const interleavedControlledDom = interleavedOutput.textContent;
    const interleavedFinalInput = interleavedInput.value;
    trace.length = 0;
    const writeFreePending = document.getElementById("write-free-pending");
    const writeFreePendingOutput = document.getElementById("write-free-pending-value");
    const writeFreeInterleavedElement = document.getElementById("write-free-interleaved");
    writeFreePending.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(writeFreeInterleavedElement), "value").set.call(writeFreeInterleavedElement, "typed");
    writeFreeInterleavedElement.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true, data: "typed" }));
    const writeFreeInterleavedImmediatePendingDom = writeFreePendingOutput.textContent;
    const writeFreeInterleavedImmediateInput = writeFreeInterleavedElement.value;
    await new Promise((resolve) => queueMicrotask(resolve));
    await new Promise((resolve) => queueMicrotask(resolve));
    const writeFreeInterleavedTrace = [...trace];
    const writeFreeInterleavedPendingDom = writeFreePendingOutput.textContent;
    const writeFreeInterleavedInput = writeFreeInterleavedElement.value;
    trace.length = 0;
    const unchangedPending = document.getElementById("unchanged-pending");
    const unchangedPendingOutput = document.getElementById("unchanged-pending-value");
    const nonsemanticWriteOutput = document.getElementById("nonsemantic-write-value");
    unchangedPending.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    // No native value write: React's tracker classifies this as non-semantic,
    // so this input event must not pull the earlier click across its checkpoint.
    writeFreeInterleavedElement.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true }));
    const unchangedInterleavedImmediatePendingDom = unchangedPendingOutput.textContent;
    const unchangedInterleavedImmediateInput = writeFreeInterleavedElement.value;
    const unchangedInterleavedImmediateWriteDom = nonsemanticWriteOutput.textContent;
    await new Promise((resolve) => queueMicrotask(resolve));
    await new Promise((resolve) => queueMicrotask(resolve));
    return {
      reactVersion: version,
      reactDomVersion,
      reactDevBuild: Object.prototype.hasOwnProperty.call(createElement("div"), "_store"),
      buildMode: import.meta.env.MODE,
      strictMode,
      trace: controlledTrace,
      immediateDom,
      immediateInput,
      writeFreeInput,
      dom: output.textContent,
      input: input.value,
      mutations,
      inputInvocations: controlledTrace.filter((entry) => entry.startsWith("restoration-input:")).length,
      changeInvocations: controlledTrace.filter((entry) => entry.startsWith("restoration-change:")).length,
      writeFreeInputInvocations: controlledTrace.filter((entry) => entry.startsWith("restoration-write-free-input:")).length,
      writeFreeChangeInvocations: controlledTrace.filter((entry) => entry.startsWith("restoration-write-free-change:")).length,
      laterTrace,
      laterImmediateDom,
      laterDom,
      interleavedTrace,
      interleavedImmediatePendingDom,
      interleavedImmediateControlledDom,
      interleavedImmediateInput,
      interleavedPendingDom,
      interleavedControlledDom,
      interleavedInput: interleavedFinalInput,
      writeFreeInterleavedTrace,
      writeFreeInterleavedImmediatePendingDom,
      writeFreeInterleavedImmediateInput,
      writeFreeInterleavedPendingDom,
      writeFreeInterleavedInput,
      unchangedInterleavedTrace: [...trace],
      unchangedInterleavedImmediatePendingDom,
      unchangedInterleavedImmediateInput,
      unchangedInterleavedImmediateWriteDom,
      unchangedInterleavedPendingDom: unchangedPendingOutput.textContent,
      unchangedInterleavedInput: writeFreeInterleavedElement.value,
      unchangedInterleavedWriteDom: nonsemanticWriteOutput.textContent,
    };
  };

  window.__prepareTrustedPathOracle = () => { trace.length = 0; };
  window.__readTrustedPathOracle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    return {
      reactVersion: version,
      reactDomVersion,
      reactDevBuild: Object.prototype.hasOwnProperty.call(createElement("div"), "_store"),
      buildMode: import.meta.env.MODE,
      strictMode,
      trace: [...trace],
      dom: document.getElementById("path-target") ? "connected" : "removed",
    };
  };

  window.__prepareTrustedHandlerOracle = () => { trace.length = 0; };
  window.__readTrustedHandlerOracle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    return {
      reactVersion: version,
      reactDomVersion,
      reactDevBuild: Object.prototype.hasOwnProperty.call(createElement("div"), "_store"),
      buildMode: import.meta.env.MODE,
      strictMode,
      trace: [...trace],
      dom: document.getElementById("handler-target").textContent,
    };
  };

  window.__prepareTrustedPrewriteOracle = () => { trace.length = 0; };
  window.__readTrustedPrewriteOracle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    return {
      reactVersion: version,
      reactDomVersion,
      reactDevBuild: Object.prototype.hasOwnProperty.call(createElement("div"), "_store"),
      buildMode: import.meta.env.MODE,
      strictMode,
      trace: [...trace],
      dom: document.getElementById("prewrite-target")?.textContent ?? "missing",
    };
  };

  window.__runEqualityOracle = async () => {
    const cases = [];
    for (const name of equalityCaseNames) {
      trace.length = 0;
      const stats = equalityStats[name];
      stats.renders = 0;
      stats.recomputes = 0;
      stats.layouts = 0;
      stats.passives = 0;
      stats.updaterCalls = 0;
      const target = document.getElementById("equality-" + name);
      const output = target.querySelector("output");
      let mutations = 0;
      const observer = new MutationObserver((records) => { mutations += records.length; });
      observer.observe(output, { characterData: true, childList: true, subtree: true });
      target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      const afterDispatchDom = output.textContent;
      if (name === "revert-direct") equalityDirect[name]();
      await new Promise((resolve) => queueMicrotask(resolve));
      await new Promise((resolve) => queueMicrotask(resolve));
      observer.disconnect();
      cases.push({
        name,
        trace: [...trace],
        dom: output.textContent,
        afterDispatchDom,
        renders: stats.renders,
        recomputes: stats.recomputes,
        layouts: stats.layouts,
        passives: stats.passives,
        mutations,
        updaterCalls: stats.updaterCalls,
      });
    }
    return {
      sourceCommit: "9e77ed49bd2737c0b3c5ce3e70793a0af1437b9e",
      reactVersion: version,
      reactDomVersion,
      reactDevBuild: Object.prototype.hasOwnProperty.call(createElement("div"), "_store"),
      buildMode: import.meta.env.MODE,
      strictMode,
      cases,
    };
  };
`;

const COMPILED_APP = `
  import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

  function equalityText(value) {
    if (typeof value === "number" && Object.is(value, -0)) return "-0";
    if (value && typeof value === "object") return "object:" + value.value;
    return String(value);
  }

  function EqualityCase({ name, initial }) {
    const [value, setValue] = useState(initial);
    const stats = window.__equalityStats[name];
    window.__compiledEqualitySetups++;
    // Stable instrumentation is explicit in this compiled-only dependency set;
    // the immutable React producer remains unchanged.
    const derived = useMemo(() => {
      stats.recomputes++;
      return equalityText(value);
    }, [value, stats]);
    useLayoutEffect(() => {
      stats.layouts++;
      window.__record(name + ":layout:" + derived);
    }, [value]);
    useEffect(() => {
      stats.passives++;
      window.__record(name + ":passive:" + derived);
    }, [value]);

    const update = () => {
      window.__record(name + ":handler:" + equalityText(value));
      if (name === "equal-value") setValue(0);
      else if (name === "equal-functional") {
        setValue((previous) => {
          stats.updaterCalls++;
          return previous;
        });
      } else if (name === "revert" || name === "revert-direct") {
        setValue(1);
        setValue(0);
      } else if (name === "nan") setValue(Number.NaN);
      else if (name === "minus-zero") setValue(-0);
      else if (name === "new-object") setValue({ value: 0 });
    };

    return (
      <span>
        <button id={"equality-" + name} onClick={update}><output>{derived}</output></button>
        <button id={"equality-direct-" + name} onClick={() => {
          window.__record(name + ":direct:" + equalityText(value));
          setValue((previous) => {
            stats.updaterCalls++;
            return previous + 2;
          });
        }}>direct</button>
      </span>
    );
  }

  function TwoSourceEqualityCase() {
    const name = "two-source";
    const [a, setA] = useState(0);
    const [b, setB] = useState(0);
    const stats = window.__equalityStats[name];
    window.__compiledEqualitySetups++;
    // Same stable instrumentation dependency as EqualityCase above.
    const derived = useMemo(() => {
      stats.recomputes++;
      return a + ":" + b;
    }, [a, b, stats]);
    useLayoutEffect(() => {
      stats.layouts++;
      window.__record(name + ":layout:" + derived);
    }, [a, b]);
    useEffect(() => {
      stats.passives++;
      window.__record(name + ":passive:" + derived);
    }, [a, b]);
    return (
      <button id="equality-two-source" onClick={() => {
        window.__record(name + ":handler:" + derived);
        setA(1);
        setA(0);
        setB(1);
      }}><output>{derived}</output></button>
    );
  }

  export function App() {
    const [n, setN] = useState(0);
    const [text, setText] = useState("seed");
    const [trustedCapture, setTrustedCapture] = useState("idle");
    const [bubbleText, setBubbleText] = useState("seed");
    const [restored, setRestored] = useState("seed");
    const [replacement, setReplacement] = useState(false);
    const [queued, setQueued] = useState(0);
    const [interleavedPending, setInterleavedPending] = useState(0);
    const [interleavedText, setInterleavedText] = useState("seed");
    const [writeFreePending, setWriteFreePending] = useState(0);
    const [unchangedPending, setUnchangedPending] = useState(0);
    const [nonsemanticWrite, setNonsemanticWrite] = useState(0);
    const incrementQueued = () => setQueued((value) => value + 1);
    const mounted = useRef(false);

    useLayoutEffect(() => {
      if (mounted.current) window.__record("layout:" + n);
    }, [n]);

    useLayoutEffect(() => { window.__record("queued-layout:" + queued); }, [queued]);

    useLayoutEffect(() => { window.__record("restoration-layout:" + restored); }, [restored]);
    useEffect(() => { window.__record("restoration-passive:" + restored); }, [restored]);
    useLayoutEffect(() => { window.__record("interleaved-pending-layout:" + interleavedPending); }, [interleavedPending]);
    useLayoutEffect(() => { window.__record("interleaved-controlled-layout:" + interleavedText); }, [interleavedText]);
    useEffect(() => { window.__record("interleaved-pending-passive:" + interleavedPending); }, [interleavedPending]);
    useEffect(() => { window.__record("interleaved-controlled-passive:" + interleavedText); }, [interleavedText]);
    useLayoutEffect(() => { window.__record("write-free-pending-layout:" + writeFreePending); }, [writeFreePending]);
    useEffect(() => { window.__record("write-free-pending-passive:" + writeFreePending); }, [writeFreePending]);
    useLayoutEffect(() => { window.__record("unchanged-pending-layout:" + unchangedPending); }, [unchangedPending]);
    useEffect(() => { window.__record("unchanged-pending-passive:" + unchangedPending); }, [unchangedPending]);

    useEffect(() => {
      if (mounted.current) window.__record("passive:" + n);
      else {
        mounted.current = true;
        window.__ready = true;
      }
    }, [n]);

    return (
      <main>
      <section
        id="outer"
        onClickCapture={() => {
          window.__record("error-capture:" + n);
          setN(1);
        }}
        onClick={() => {
          window.__record("error-outer:" + n);
          setN(3);
        }}
      >
        <button
          id="target"
          onClick={() => {
            window.__record("error-inner:" + n);
            setN(2);
            throw window.__expectedEventError;
          }}
        >dispatch</button>
        <output id="value">{n}</output>
        <input
          id="controlled"
          value={text}
          onInputCapture={() => {
            window.__record("input-capture:" + trustedCapture);
            setTrustedCapture("CAPTURED");
          }}
          onChange={(event) => {
            window.__record("change:" + text + "->" + event.target.value);
            setText(event.target.value.toUpperCase());
          }}
        />
        <output id="controlled-value">{text}</output>
        <output id="trusted-capture-value">{trustedCapture}</output>
        <input
          id="trusted-bubble-controlled"
          value={bubbleText}
          onChange={(event) => {
            window.__record("trusted-bubble-change:" + bubbleText + "->" + event.target.value);
            setBubbleText(event.target.value.toUpperCase());
          }}
        />
        <output id="trusted-bubble-value">{bubbleText}</output>
        <input
          id="restoration-controlled"
          value={restored}
          onInput={(event) => window.__record("restoration-input:" + restored + "->" + event.target.value)}
          onChange={(event) => {
            window.__record("restoration-change:" + restored + "->" + event.target.value);
            setRestored(event.target.value.toUpperCase());
          }}
        />
        <output id="restoration-value">{restored}</output>
        <input
          id="restoration-write-free"
          value="fixed"
          onInput={(event) => window.__record("restoration-write-free-input:" + event.target.value)}
          onChange={(event) => window.__record("restoration-write-free-change:" + event.target.value)}
        />
      </section>
      <section id="interleaved-controls">
        <button id="interleaved-pending" onClick={() => {
          window.__record("interleaved-click:" + interleavedPending);
          setInterleavedPending(1);
        }}>interleaved</button>
        <output id="interleaved-pending-value">{interleavedPending}</output>
        <input
          id="interleaved-controlled"
          value={interleavedText}
          onInput={(event) => window.__record("interleaved-input:" + interleavedText + "->" + event.target.value)}
          onChange={(event) => {
            window.__record("interleaved-change:" + interleavedText + "->" + event.target.value);
            setInterleavedText(event.target.value.toUpperCase());
          }}
        />
        <output id="interleaved-controlled-value">{interleavedText}</output>
        <button id="write-free-pending" onClick={() => {
          window.__record("write-free-pending-click:" + writeFreePending);
          setWriteFreePending(1);
        }}>write-free pending</button>
        <output id="write-free-pending-value">{writeFreePending}</output>
        <button id="unchanged-pending" onClick={() => {
          window.__record("unchanged-pending-click:" + unchangedPending);
          setUnchangedPending(1);
        }}>unchanged pending</button>
        <output id="unchanged-pending-value">{unchangedPending}</output>
        <input
          id="write-free-interleaved"
          value="fixed"
          onInput={(event) => {
            window.__record("write-free-interleaved-input:" + event.target.value);
            setNonsemanticWrite(nonsemanticWrite + 1);
          }}
          onChange={(event) => window.__record("write-free-interleaved-change:" + event.target.value)}
        />
        <output id="nonsemantic-write-value">{nonsemanticWrite}</output>
      </section>
      <section
        id="path-outer"
        onClickCapture={() => {
          window.__record("path-capture:path-outer");
          document.getElementById("path-parent").remove();
        }}
        onClick={() => window.__record("path-bubble:path-outer")}
      >
        <div id="path-parent" onClick={() => window.__record("path-bubble:path-parent")}>
          <button id="path-target" onClick={() => window.__record("path-target:path-target")}>path</button>
        </div>
      </section>
      <section
        id="handler-outer"
        onClickCapture={() => {
          window.__record("handler-capture:handler-outer");
          setReplacement(true);
        }}
        onClick={() => window.__record("handler-bubble:handler-outer")}
      >
        <button
          id="handler-target"
          onClick={replacement
            ? () => window.__record("handler-replacement")
            : () => window.__record("handler-original:dom=" + document.getElementById("handler-target").textContent)}
        >{replacement ? "replacement" : "original"}</button>
      </section>
      <button
        id="prewrite-target"
        onClick={() => {
          queueMicrotask(incrementQueued);
          setQueued(5);
        }}
      >{queued}</button>
      <EqualityCase name="equal-value" initial={0} />
      <EqualityCase name="equal-functional" initial={0} />
      <EqualityCase name="revert" initial={0} />
      <EqualityCase name="revert-direct" initial={0} />
      <EqualityCase name="nan" initial={Number.NaN} />
      <EqualityCase name="minus-zero" initial={0} />
      <EqualityCase name="new-object" initial={{ value: 0 }} />
      <TwoSourceEqualityCase />
      </main>
    );
  }
`;

const COMPILED_MAIN = `
  import { render } from ${JSON.stringify(runtimeModule)};
  import { App } from "./fgr-app";

  const trace = [];
  const expectedEventError = new Error("event-boom");
  const equalityStats = Object.create(null);
  const equalityCaseNames = [
    "equal-value",
    "equal-functional",
    "revert",
    "revert-direct",
    "nan",
    "minus-zero",
    "new-object",
    "two-source",
  ];
  for (const name of equalityCaseNames) {
    equalityStats[name] = {
      recomputes: 0,
      layouts: 0,
      passives: 0,
      updaterCalls: 0,
    };
  }
  window.__expectedEventError = expectedEventError;
  window.__record = (entry) => trace.push(entry);
  window.__equalityStats = equalityStats;
  window.__compiledEqualitySetups = 0;
  window.addEventListener("error", (event) => {
    window.__record("window-error:" + (event.error?.message ?? event.message));
    if (event.error === expectedEventError) event.preventDefault();
  });

  render(() => App({}), document.getElementById("root"));

  window.__runEventOracle = async () => {
    if (window.__eventOracleRan) throw new Error("event oracle may run only once per page");
    window.__eventOracleRan = true;
    trace.length = 0;
    const target = document.getElementById("target");
    const nativeTarget = () => window.__record("native-target:dom=" + document.getElementById("value").textContent);
    target.addEventListener("click", nativeTarget);
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    target.removeEventListener("click", nativeTarget);
    window.__record("after-dispatch:dom=" + document.getElementById("value").textContent);
    await new Promise((resolve) => queueMicrotask(resolve));
    window.__record("caller-microtask:dom=" + document.getElementById("value").textContent);
    return {
      buildMode: import.meta.env.MODE,
      strictMode: false,
      trace: [...trace],
      dom: document.getElementById("value").textContent,
    };
  };

  window.__prepareTrustedEventOracle = () => {
    if (window.__trustedEventOracleRan) throw new Error("trusted event oracle may run only once per page");
    window.__trustedEventOracleRan = true;
    trace.length = 0;
    const target = document.getElementById("target");
    target.addEventListener(
      "click",
      () => window.__record("native-target:dom=" + document.getElementById("value").textContent),
      { once: true },
    );
    document.addEventListener(
      "click",
      () => {
        window.__record("document-bubble:dom=" + document.getElementById("value").textContent);
        queueMicrotask(() => window.__record("document-bubble-microtask:dom=" + document.getElementById("value").textContent));
      },
      { once: true },
    );
  };

  window.__readTrustedEventOracle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    return {
      buildMode: import.meta.env.MODE,
      strictMode: false,
      trace: [...trace],
      dom: document.getElementById("value").textContent,
    };
  };

  window.__prepareTrustedChangeOracle = () => {
    if (window.__trustedChangeOracleRan) throw new Error("trusted change oracle may run only once per page");
    window.__trustedChangeOracleRan = true;
    trace.length = 0;
    document.addEventListener("input", (event) => {
      if (event.target.id === "controlled") {
        window.__record("trusted-input-document:dom=" + document.getElementById("controlled-value").textContent +
          ":input=" + document.getElementById("controlled").value +
          ":capture=" + document.getElementById("trusted-capture-value").textContent);
      } else if (event.target.id === "trusted-bubble-controlled") {
        window.__record("trusted-bubble-document:dom=" + document.getElementById("trusted-bubble-value").textContent +
          ":input=" + event.target.value);
      } else if (event.target.id === "restoration-write-free") {
        window.__record("trusted-write-free-document:input=" + event.target.value);
      }
    });
  };

  window.__readTrustedChangeOracle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    return {
      buildMode: import.meta.env.MODE,
      strictMode: false,
      trace: [...trace],
      dom: document.getElementById("controlled-value").textContent,
      input: document.getElementById("controlled").value,
      bubbleDom: document.getElementById("trusted-bubble-value").textContent,
      bubbleInput: document.getElementById("trusted-bubble-controlled").value,
      writeFreeInput: document.getElementById("restoration-write-free").value,
    };
  };

  window.__runControlledRestorationOracle = async () => {
    trace.length = 0;
    const input = document.getElementById("restoration-controlled");
    const output = document.getElementById("restoration-value");
    let mutations = 0;
    const observer = new MutationObserver((records) => { mutations += records.length; });
    observer.observe(output, { characterData: true, childList: true, subtree: true });
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value").set.call(input, "typed");
    input.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true, data: "typed" }));
    const immediateInput = input.value;
    const immediateDom = output.textContent;
    const writeFree = document.getElementById("restoration-write-free");
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(writeFree), "value").set.call(writeFree, "typed");
    writeFree.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true, data: "typed" }));
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(writeFree), "value").set.call(writeFree, "typed");
    writeFree.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true, data: "typed" }));
    const writeFreeInput = writeFree.value;
    await new Promise((resolve) => queueMicrotask(resolve));
    await new Promise((resolve) => queueMicrotask(resolve));
    mutations += observer.takeRecords().length;
    observer.disconnect();
    const controlledTrace = [...trace];
    trace.length = 0;
    // Deliberately reuse the frozen error-producing ordinary row: after the
    // controlled checkpoint it proves both fresh scheduling and the unchanged
    // browser error channel in one exact later dispatch.
    const laterTarget = document.getElementById("target");
    const laterOutput = document.getElementById("value");
    if (!laterTarget || !laterOutput) {
      throw new Error("missing later target: " + [...document.querySelectorAll("[id]")].map((node) => node.id).join(","));
    }
    laterTarget.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    const laterImmediateDom = laterOutput.textContent;
    await new Promise((resolve) => queueMicrotask(resolve));
    await new Promise((resolve) => queueMicrotask(resolve));
    const laterTrace = [...trace];
    const laterDom = laterOutput.textContent;
    trace.length = 0;
    const interleavedPending = document.getElementById("interleaved-pending");
    const interleavedPendingOutput = document.getElementById("interleaved-pending-value");
    const interleavedInput = document.getElementById("interleaved-controlled");
    const interleavedOutput = document.getElementById("interleaved-controlled-value");
    interleavedPending.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(interleavedInput), "value").set.call(interleavedInput, "typed");
    interleavedInput.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true, data: "typed" }));
    const interleavedImmediatePendingDom = interleavedPendingOutput.textContent;
    const interleavedImmediateControlledDom = interleavedOutput.textContent;
    const interleavedImmediateInput = interleavedInput.value;
    await new Promise((resolve) => queueMicrotask(resolve));
    await new Promise((resolve) => queueMicrotask(resolve));
    const interleavedTrace = [...trace];
    const interleavedPendingDom = interleavedPendingOutput.textContent;
    const interleavedControlledDom = interleavedOutput.textContent;
    const interleavedFinalInput = interleavedInput.value;
    trace.length = 0;
    const writeFreePending = document.getElementById("write-free-pending");
    const writeFreePendingOutput = document.getElementById("write-free-pending-value");
    const writeFreeInterleavedElement = document.getElementById("write-free-interleaved");
    writeFreePending.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(writeFreeInterleavedElement), "value").set.call(writeFreeInterleavedElement, "typed");
    writeFreeInterleavedElement.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true, data: "typed" }));
    const writeFreeInterleavedImmediatePendingDom = writeFreePendingOutput.textContent;
    const writeFreeInterleavedImmediateInput = writeFreeInterleavedElement.value;
    await new Promise((resolve) => queueMicrotask(resolve));
    await new Promise((resolve) => queueMicrotask(resolve));
    const writeFreeInterleavedTrace = [...trace];
    const writeFreeInterleavedPendingDom = writeFreePendingOutput.textContent;
    const writeFreeInterleavedInput = writeFreeInterleavedElement.value;
    trace.length = 0;
    const unchangedPending = document.getElementById("unchanged-pending");
    const unchangedPendingOutput = document.getElementById("unchanged-pending-value");
    const nonsemanticWriteOutput = document.getElementById("nonsemantic-write-value");
    unchangedPending.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    writeFreeInterleavedElement.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true }));
    const unchangedInterleavedImmediatePendingDom = unchangedPendingOutput.textContent;
    const unchangedInterleavedImmediateInput = writeFreeInterleavedElement.value;
    const unchangedInterleavedImmediateWriteDom = nonsemanticWriteOutput.textContent;
    await new Promise((resolve) => queueMicrotask(resolve));
    await new Promise((resolve) => queueMicrotask(resolve));
    return {
      buildMode: import.meta.env.MODE,
      strictMode: false,
      trace: controlledTrace,
      immediateDom,
      immediateInput,
      writeFreeInput,
      dom: output.textContent,
      input: input.value,
      mutations,
      inputInvocations: controlledTrace.filter((entry) => entry.startsWith("restoration-input:")).length,
      changeInvocations: controlledTrace.filter((entry) => entry.startsWith("restoration-change:")).length,
      writeFreeInputInvocations: controlledTrace.filter((entry) => entry.startsWith("restoration-write-free-input:")).length,
      writeFreeChangeInvocations: controlledTrace.filter((entry) => entry.startsWith("restoration-write-free-change:")).length,
      laterTrace,
      laterImmediateDom,
      laterDom,
      interleavedTrace,
      interleavedImmediatePendingDom,
      interleavedImmediateControlledDom,
      interleavedImmediateInput,
      interleavedPendingDom,
      interleavedControlledDom,
      interleavedInput: interleavedFinalInput,
      writeFreeInterleavedTrace,
      writeFreeInterleavedImmediatePendingDom,
      writeFreeInterleavedImmediateInput,
      writeFreeInterleavedPendingDom,
      writeFreeInterleavedInput,
      unchangedInterleavedTrace: [...trace],
      unchangedInterleavedImmediatePendingDom,
      unchangedInterleavedImmediateInput,
      unchangedInterleavedImmediateWriteDom,
      unchangedInterleavedPendingDom: unchangedPendingOutput.textContent,
      unchangedInterleavedInput: writeFreeInterleavedElement.value,
      unchangedInterleavedWriteDom: nonsemanticWriteOutput.textContent,
    };
  };

  window.__prepareTrustedPathOracle = () => { trace.length = 0; };
  window.__readTrustedPathOracle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    return {
      buildMode: import.meta.env.MODE,
      strictMode: false,
      trace: [...trace],
      dom: document.getElementById("path-target") ? "connected" : "removed",
    };
  };

  window.__prepareTrustedHandlerOracle = () => { trace.length = 0; };
  window.__readTrustedHandlerOracle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    return {
      buildMode: import.meta.env.MODE,
      strictMode: false,
      trace: [...trace],
      dom: document.getElementById("handler-target").textContent,
    };
  };

  window.__prepareTrustedPrewriteOracle = () => { trace.length = 0; };
  window.__readTrustedPrewriteOracle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    return {
      buildMode: import.meta.env.MODE,
      strictMode: false,
      trace: [...trace],
      dom: document.getElementById("prewrite-target")?.textContent ?? "missing",
    };
  };

  window.__runEqualityOracle = async () => {
    const cases = [];
    const mountSetups = window.__compiledEqualitySetups;
    for (const name of equalityCaseNames) {
      trace.length = 0;
      const stats = equalityStats[name];
      stats.recomputes = 0;
      stats.layouts = 0;
      stats.passives = 0;
      stats.updaterCalls = 0;
      window.__compiledEqualitySetups = 0;
      const target = document.getElementById("equality-" + name);
      const output = target?.querySelector("output");
      if (!target || !output) {
        const ids = [...document.querySelectorAll("[id]")].map((element) => element.id).join(",");
        throw new Error("missing compiled equality target: " + name + "; ids=" + ids);
      }
      let mutations = 0;
      const observer = new MutationObserver((records) => { mutations += records.length; });
      observer.observe(output, { characterData: true, childList: true, subtree: true });
      target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      const afterDispatchDom = output.textContent;
      if (name === "revert-direct") {
        document.getElementById("equality-direct-revert-direct").$$click(new MouseEvent("click"));
      }
      await new Promise((resolve) => queueMicrotask(resolve));
      await new Promise((resolve) => queueMicrotask(resolve));
      mutations += observer.takeRecords().length;
      observer.disconnect();
      cases.push({
        name,
        trace: [...trace],
        dom: output.textContent,
        afterDispatchDom,
        renders: window.__compiledEqualitySetups,
        recomputes: stats.recomputes,
        layouts: stats.layouts,
        passives: stats.passives,
        mutations,
        updaterCalls: stats.updaterCalls,
      });
    }
    return {
      buildMode: import.meta.env.MODE,
      strictMode: false,
      mountSetups,
      cases,
    };
  };
`;

let browser: Browser | undefined;
let fixtureRoot: string | undefined;

beforeAll(async () => {
  fixtureRoot = await realpath(await mkdtemp(join(tmpdir(), "react-fgr-event-oracle-")));
  await mkdir(join(fixtureRoot, "src"), { recursive: true });
  await symlink(join(repositoryRoot, "node_modules"), join(fixtureRoot, "node_modules"), "dir");
  await Promise.all([
    writeFile(join(fixtureRoot, "package.json"), JSON.stringify({ private: true, type: "module" })),
    writeFile(
      join(fixtureRoot, "index.html"),
      '<!doctype html><html><body><link rel="icon" href="data:," /><div id="root"></div>' +
        '<script type="module" src="/src/main.tsx"></script></body></html>',
    ),
    writeFile(
      join(fixtureRoot, "fgr.html"),
      '<!doctype html><html><body><link rel="icon" href="data:," /><div id="root"></div>' +
        '<script type="module" src="/src/fgr-main.ts"></script></body></html>',
    ),
    writeFile(join(fixtureRoot, "src/main.tsx"), APP),
    writeFile(join(fixtureRoot, "src/fgr-app.tsx"), COMPILED_APP),
    writeFile(join(fixtureRoot, "src/fgr-main.ts"), COMPILED_MAIN),
  ]);
  // The page contains only this checked-in generated fixture and both servers
  // bind loopback. Existing repository Chromium tests use the same CI-safe
  // flag; no consumer or remote content is opened in this browser.
  browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  if (fixtureRoot) await rm(fixtureRoot, { recursive: true, force: true });
});

async function waitForOracleReady(page: Page, label: string, pageErrors: readonly string[]): Promise<void> {
  try {
    await page.waitForFunction(() => (window as any).__ready === true, { timeout: 30_000 });
  } catch (error) {
    throw new Error(`${label} did not become ready; page errors: ${pageErrors.join(" | ") || "none"}`, {
      cause: error,
    });
  }
}

async function observe<T extends Observation | CompiledObservation>(origin: string): Promise<T> {
  const page = await browser!.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (error: unknown) => {
    pageErrors.push(error instanceof Error ? error.message : String(error));
  });
  try {
    await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await waitForOracleReady(page, "event oracle", pageErrors);
    const result = await page.evaluate(() => (window as any).__runEventOracle() as Promise<T>);
    // Let CDP deliver any pageerror raised during the final microtask before
    // the error channel is asserted and the page is closed.
    await page.evaluate(() => new Promise((resolveTask) => setTimeout(resolveTask, 0)));
    expect(pageErrors).toEqual([]);
    // Prove that the empty channel above is caused by the exact-object filter,
    // not by a disconnected Puppeteer listener or blanket error suppression.
    // This deliberate unrelated failure must still cross CDP as `pageerror`.
    await page.evaluate(() => {
      queueMicrotask(() => {
        throw new Error("oracle-pageerror-probe");
      });
    });
    await page.evaluate(() => new Promise((resolveTask) => setTimeout(resolveTask, 0)));
    expect(pageErrors).toHaveLength(1);
    expect(pageErrors[0]).toContain("oracle-pageerror-probe");
    return result;
  } finally {
    await page.close();
  }
}

async function observeTrusted<T extends Observation | CompiledObservation>(origin: string): Promise<T> {
  const page = await browser!.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (error: unknown) => {
    pageErrors.push(error instanceof Error ? error.message : String(error));
  });
  try {
    await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await waitForOracleReady(page, "trusted event oracle", pageErrors);
    await page.evaluate(() => (window as any).__prepareTrustedEventOracle());
    await page.click("#target");
    const result = await page.evaluate(() => (window as any).__readTrustedEventOracle() as Promise<T>);
    expect(pageErrors).toEqual([]);
    return result;
  } finally {
    await page.close();
  }
}

async function observeTrustedChange<T extends ChangeObservation | CompiledChangeObservation>(origin: string): Promise<T> {
  const page = await browser!.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (error: unknown) => {
    pageErrors.push(error instanceof Error ? error.message : String(error));
  });
  try {
    await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await waitForOracleReady(page, "trusted change oracle", pageErrors);
    await page.evaluate(() => (window as any).__prepareTrustedChangeOracle());
    await page.type("#controlled", "X");
    await page.type("#trusted-bubble-controlled", "X");
    await page.type("#restoration-write-free", "X");
    const result = await page.evaluate(() => (window as any).__readTrustedChangeOracle() as Promise<T>);
    expect(pageErrors).toEqual([]);
    return result;
  } finally {
    await page.close();
  }
}

async function observeControlledRestoration<
  T extends ControlledRestorationObservation | CompiledControlledRestorationObservation,
>(origin: string): Promise<T> {
  const page = await browser!.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (error: unknown) => {
    pageErrors.push(error instanceof Error ? error.message : String(error));
  });
  try {
    await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await waitForOracleReady(page, "controlled restoration oracle", pageErrors);
    const result = await page.evaluate(
      () => (window as any).__runControlledRestorationOracle() as Promise<T>,
    );
    expect(pageErrors).toEqual([]);
    return result;
  } finally {
    await page.close();
  }
}

async function observeTrustedSnapshot<T extends Observation | CompiledObservation>(
  origin: string,
  kind: "Path" | "Handler" | "Prewrite",
  selector: string,
): Promise<T> {
  const page = await browser!.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (error: unknown) => {
    pageErrors.push(error instanceof Error ? error.message : String(error));
  });
  try {
    await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await waitForOracleReady(page, `trusted ${kind.toLowerCase()} oracle`, pageErrors);
    await page.evaluate((caseKind) => (window as any)[`__prepareTrusted${caseKind}Oracle`](), kind);
    await page.click(selector);
    const result = await page.evaluate(
      (caseKind) => (window as any)[`__readTrusted${caseKind}Oracle`]() as Promise<T>,
      kind,
    );
    expect(pageErrors).toEqual([]);
    return result;
  } finally {
    await page.close();
  }
}

async function observeScriptedSnapshot<T extends Observation | CompiledObservation>(
  origin: string,
  kind: "Path" | "Handler",
  selector: string,
): Promise<T> {
  const page = await browser!.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (error: unknown) => {
    pageErrors.push(error instanceof Error ? error.message : String(error));
  });
  try {
    await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await waitForOracleReady(page, `scripted ${kind.toLowerCase()} oracle`, pageErrors);
    await page.evaluate((caseKind) => (window as any)[`__prepareTrusted${caseKind}Oracle`](), kind);
    await page.evaluate((targetSelector) => {
      document.querySelector(targetSelector)?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }, selector);
    const result = await page.evaluate(
      (caseKind) => (window as any)[`__readTrusted${caseKind}Oracle`]() as Promise<T>,
      kind,
    );
    expect(pageErrors).toEqual([]);
    return result;
  } finally {
    await page.close();
  }
}

async function observeEquality<T extends EqualityObservation | CompiledEqualityObservation>(origin: string): Promise<T> {
  const page = await browser!.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (error: unknown) => {
    pageErrors.push(error instanceof Error ? error.message : String(error));
  });
  try {
    await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await waitForOracleReady(page, "equality oracle", pageErrors);
    const result = await page.evaluate(() => (window as any).__runEqualityOracle() as Promise<T>);
    expect(pageErrors).toEqual([]);
    return result;
  } finally {
    await page.close();
  }
}

interface ArmObservations {
  react: Observation[];
  compiled: CompiledObservation[];
  trustedReact: Observation[];
  trustedCompiled: CompiledObservation[];
  changeReact: ChangeObservation[];
  changeCompiled: CompiledChangeObservation[];
  restorationReact: ControlledRestorationObservation[];
  restorationCompiled: CompiledControlledRestorationObservation[];
  pathReact: Observation[];
  pathCompiled: CompiledObservation[];
  handlerReact: Observation[];
  handlerCompiled: CompiledObservation[];
  prewriteReact: Observation[];
  prewriteCompiled: CompiledObservation[];
  scriptedPathReact: Observation[];
  scriptedPathCompiled: CompiledObservation[];
  scriptedHandlerReact: Observation[];
  scriptedHandlerCompiled: CompiledObservation[];
  equalityReact: EqualityObservation[];
  equalityCompiled: CompiledEqualityObservation[];
}

async function developmentObservations(): Promise<ArmObservations> {
  const compiled = /\/src\/fgr-app\.tsx$/;
  const server: ViteDevServer = await createServer({
    root: fixtureRoot!,
    configFile: false,
    logLevel: "silent",
    cacheDir: join(fixtureRoot!, ".vite-development"),
    plugins: [
      reactFgr({ include: (id) => compiled.test(id), runtimeModule, reactCompatModule }),
      react({ exclude: compiled }),
    ],
    server: { host: "127.0.0.1", port: 0, fs: { allow: [fixtureRoot!, repositoryRoot] } },
  });
  await server.listen();
  try {
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("event oracle dev server has no TCP port");
    const origin = `http://127.0.0.1:${address.port}/`;
    return {
      react: [await observe<Observation>(origin), await observe<Observation>(origin)],
      compiled: [
        await observe<CompiledObservation>(`${origin}fgr.html`),
        await observe<CompiledObservation>(`${origin}fgr.html`),
      ],
      trustedReact: [await observeTrusted<Observation>(origin), await observeTrusted<Observation>(origin)],
      trustedCompiled: [
        await observeTrusted<CompiledObservation>(`${origin}fgr.html`),
        await observeTrusted<CompiledObservation>(`${origin}fgr.html`),
      ],
      changeReact: [
        await observeTrustedChange<ChangeObservation>(origin),
        await observeTrustedChange<ChangeObservation>(origin),
      ],
      changeCompiled: [
        await observeTrustedChange<CompiledChangeObservation>(`${origin}fgr.html`),
        await observeTrustedChange<CompiledChangeObservation>(`${origin}fgr.html`),
      ],
      restorationReact: [
        await observeControlledRestoration<ControlledRestorationObservation>(origin),
        await observeControlledRestoration<ControlledRestorationObservation>(origin),
      ],
      restorationCompiled: [
        await observeControlledRestoration<CompiledControlledRestorationObservation>(`${origin}fgr.html`),
        await observeControlledRestoration<CompiledControlledRestorationObservation>(`${origin}fgr.html`),
      ],
      pathReact: [
        await observeTrustedSnapshot<Observation>(origin, "Path", "#path-target"),
        await observeTrustedSnapshot<Observation>(origin, "Path", "#path-target"),
      ],
      pathCompiled: [
        await observeTrustedSnapshot<CompiledObservation>(`${origin}fgr.html`, "Path", "#path-target"),
        await observeTrustedSnapshot<CompiledObservation>(`${origin}fgr.html`, "Path", "#path-target"),
      ],
      handlerReact: [
        await observeTrustedSnapshot<Observation>(origin, "Handler", "#handler-target"),
        await observeTrustedSnapshot<Observation>(origin, "Handler", "#handler-target"),
      ],
      handlerCompiled: [
        await observeTrustedSnapshot<CompiledObservation>(`${origin}fgr.html`, "Handler", "#handler-target"),
        await observeTrustedSnapshot<CompiledObservation>(`${origin}fgr.html`, "Handler", "#handler-target"),
      ],
      prewriteReact: [
        await observeTrustedSnapshot<Observation>(origin, "Prewrite", "#prewrite-target"),
        await observeTrustedSnapshot<Observation>(origin, "Prewrite", "#prewrite-target"),
      ],
      prewriteCompiled: [
        await observeTrustedSnapshot<CompiledObservation>(`${origin}fgr.html`, "Prewrite", "#prewrite-target"),
        await observeTrustedSnapshot<CompiledObservation>(`${origin}fgr.html`, "Prewrite", "#prewrite-target"),
      ],
      scriptedPathReact: [
        await observeScriptedSnapshot<Observation>(origin, "Path", "#path-target"),
        await observeScriptedSnapshot<Observation>(origin, "Path", "#path-target"),
      ],
      scriptedPathCompiled: [
        await observeScriptedSnapshot<CompiledObservation>(`${origin}fgr.html`, "Path", "#path-target"),
        await observeScriptedSnapshot<CompiledObservation>(`${origin}fgr.html`, "Path", "#path-target"),
      ],
      scriptedHandlerReact: [
        await observeScriptedSnapshot<Observation>(origin, "Handler", "#handler-target"),
        await observeScriptedSnapshot<Observation>(origin, "Handler", "#handler-target"),
      ],
      scriptedHandlerCompiled: [
        await observeScriptedSnapshot<CompiledObservation>(`${origin}fgr.html`, "Handler", "#handler-target"),
        await observeScriptedSnapshot<CompiledObservation>(`${origin}fgr.html`, "Handler", "#handler-target"),
      ],
      equalityReact: [await observeEquality<EqualityObservation>(origin), await observeEquality<EqualityObservation>(origin)],
      equalityCompiled: [
        await observeEquality<CompiledEqualityObservation>(`${origin}fgr.html`),
        await observeEquality<CompiledEqualityObservation>(`${origin}fgr.html`),
      ],
    };
  } finally {
    await server.close();
  }
}

const contentTypes: Record<string, string> = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".map": "application/json",
};

async function staticServer(root: string): Promise<{ origin: string; server: HttpServer }> {
  const server = createHttpServer(async (request, response) => {
    try {
      const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      const relative = pathname === "/" ? "index.html" : pathname.slice(1);
      const body = await readFile(join(root, relative));
      response.writeHead(200, { "content-type": contentTypes[extname(relative)] ?? "application/octet-stream" });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("event oracle static server has no TCP port");
  return { origin: `http://127.0.0.1:${address.port}/`, server };
}

async function productionObservations(): Promise<ArmObservations> {
  const outDir = join(fixtureRoot!, "dist");
  const compiled = /\/src\/fgr-app\.tsx$/;
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    await viteBuild({
      root: fixtureRoot!,
      configFile: false,
      logLevel: "silent",
      cacheDir: join(fixtureRoot!, ".vite-production"),
      plugins: [
        reactFgr({ include: (id) => compiled.test(id), runtimeModule, reactCompatModule }),
        react({ exclude: compiled }),
      ],
      build: {
        outDir,
        emptyOutDir: true,
        rollupOptions: {
          input: {
            react: join(fixtureRoot!, "index.html"),
            compiled: join(fixtureRoot!, "fgr.html"),
          },
        },
      },
    });
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
  const served = await staticServer(outDir);
  try {
    return {
      react: [await observe<Observation>(served.origin), await observe<Observation>(served.origin)],
      compiled: [
        await observe<CompiledObservation>(`${served.origin}fgr.html`),
        await observe<CompiledObservation>(`${served.origin}fgr.html`),
      ],
      trustedReact: [
        await observeTrusted<Observation>(served.origin),
        await observeTrusted<Observation>(served.origin),
      ],
      trustedCompiled: [
        await observeTrusted<CompiledObservation>(`${served.origin}fgr.html`),
        await observeTrusted<CompiledObservation>(`${served.origin}fgr.html`),
      ],
      changeReact: [
        await observeTrustedChange<ChangeObservation>(served.origin),
        await observeTrustedChange<ChangeObservation>(served.origin),
      ],
      changeCompiled: [
        await observeTrustedChange<CompiledChangeObservation>(`${served.origin}fgr.html`),
        await observeTrustedChange<CompiledChangeObservation>(`${served.origin}fgr.html`),
      ],
      restorationReact: [
        await observeControlledRestoration<ControlledRestorationObservation>(served.origin),
        await observeControlledRestoration<ControlledRestorationObservation>(served.origin),
      ],
      restorationCompiled: [
        await observeControlledRestoration<CompiledControlledRestorationObservation>(`${served.origin}fgr.html`),
        await observeControlledRestoration<CompiledControlledRestorationObservation>(`${served.origin}fgr.html`),
      ],
      pathReact: [
        await observeTrustedSnapshot<Observation>(served.origin, "Path", "#path-target"),
        await observeTrustedSnapshot<Observation>(served.origin, "Path", "#path-target"),
      ],
      pathCompiled: [
        await observeTrustedSnapshot<CompiledObservation>(`${served.origin}fgr.html`, "Path", "#path-target"),
        await observeTrustedSnapshot<CompiledObservation>(`${served.origin}fgr.html`, "Path", "#path-target"),
      ],
      handlerReact: [
        await observeTrustedSnapshot<Observation>(served.origin, "Handler", "#handler-target"),
        await observeTrustedSnapshot<Observation>(served.origin, "Handler", "#handler-target"),
      ],
      handlerCompiled: [
        await observeTrustedSnapshot<CompiledObservation>(`${served.origin}fgr.html`, "Handler", "#handler-target"),
        await observeTrustedSnapshot<CompiledObservation>(`${served.origin}fgr.html`, "Handler", "#handler-target"),
      ],
      prewriteReact: [
        await observeTrustedSnapshot<Observation>(served.origin, "Prewrite", "#prewrite-target"),
        await observeTrustedSnapshot<Observation>(served.origin, "Prewrite", "#prewrite-target"),
      ],
      prewriteCompiled: [
        await observeTrustedSnapshot<CompiledObservation>(`${served.origin}fgr.html`, "Prewrite", "#prewrite-target"),
        await observeTrustedSnapshot<CompiledObservation>(`${served.origin}fgr.html`, "Prewrite", "#prewrite-target"),
      ],
      scriptedPathReact: [
        await observeScriptedSnapshot<Observation>(served.origin, "Path", "#path-target"),
        await observeScriptedSnapshot<Observation>(served.origin, "Path", "#path-target"),
      ],
      scriptedPathCompiled: [
        await observeScriptedSnapshot<CompiledObservation>(`${served.origin}fgr.html`, "Path", "#path-target"),
        await observeScriptedSnapshot<CompiledObservation>(`${served.origin}fgr.html`, "Path", "#path-target"),
      ],
      scriptedHandlerReact: [
        await observeScriptedSnapshot<Observation>(served.origin, "Handler", "#handler-target"),
        await observeScriptedSnapshot<Observation>(served.origin, "Handler", "#handler-target"),
      ],
      scriptedHandlerCompiled: [
        await observeScriptedSnapshot<CompiledObservation>(`${served.origin}fgr.html`, "Handler", "#handler-target"),
        await observeScriptedSnapshot<CompiledObservation>(`${served.origin}fgr.html`, "Handler", "#handler-target"),
      ],
      equalityReact: [
        await observeEquality<EqualityObservation>(served.origin),
        await observeEquality<EqualityObservation>(served.origin),
      ],
      equalityCompiled: [
        await observeEquality<CompiledEqualityObservation>(`${served.origin}fgr.html`),
        await observeEquality<CompiledEqualityObservation>(`${served.origin}fgr.html`),
      ],
    };
  } finally {
    served.server.closeAllConnections();
    await new Promise<void>((resolveClose, reject) =>
      served.server.close((error) => (error ? reject(error) : resolveClose())),
    );
  }
}

describe("React 19.2.8 urgent event transaction oracle (#92)", () => {
  it("recreates the immutable development and production checkpoint trace", async () => {
    const oracle = JSON.parse(await readFile(oraclePath, "utf8")) as Oracle;
    expect(oracle).toMatchObject({
      schemaVersion: 1,
      sourceCommit: "413f732ac5fda8a3a64b40a274c78ca74f6645da",
      reactVersion: "19.2.8",
      strictMode: false,
    });

    const expected = oracle.cases["three-handler-error-checkpoint"];
    expect(expected.development).toMatchObject({
      reactVersion: oracle.reactVersion,
      reactDomVersion: oracle.reactVersion,
      reactDevBuild: true,
      buildMode: "development",
      strictMode: oracle.strictMode,
    });
    expect(expected.production).toMatchObject({
      reactVersion: oracle.reactVersion,
      reactDomVersion: oracle.reactVersion,
      reactDevBuild: false,
      buildMode: "production",
      strictMode: oracle.strictMode,
    });
    const expectedCompiled = (arm: Observation) => ({
      buildMode: arm.buildMode,
      strictMode: arm.strictMode,
      trace: arm.trace,
      dom: arm.dom,
    });
    const development = await developmentObservations();
    expect(development.react).toEqual([expected.development, expected.development]);
    expect(development.compiled).toEqual([
      expectedCompiled(expected.development),
      expectedCompiled(expected.development),
    ]);
    const expectedTrusted = oracle.cases["trusted-click-two-checkpoint"];
    expect(expectedTrusted.development).toMatchObject({
      reactVersion: oracle.reactVersion,
      reactDomVersion: oracle.reactVersion,
      reactDevBuild: true,
      buildMode: "development",
      strictMode: oracle.strictMode,
    });
    expect(development.trustedReact).toEqual([
      expectedTrusted.development,
      expectedTrusted.development,
    ]);
    expect(development.trustedCompiled).toEqual([
      expectedCompiled(expectedTrusted.development),
      expectedCompiled(expectedTrusted.development),
    ]);
    const expectedChange = oracle.cases["trusted-input-change"];
    const expectedCompiledChange = (arm: ChangeObservation): CompiledChangeObservation => ({
      ...expectedCompiled(arm),
      input: arm.input,
      bubbleDom: arm.bubbleDom,
      bubbleInput: arm.bubbleInput,
      writeFreeInput: arm.writeFreeInput,
    });
    expect(development.changeReact).toEqual([
      expectedChange.development,
      expectedChange.development,
    ]);
    expect(development.changeCompiled).toEqual([
      expectedCompiledChange(expectedChange.development),
      expectedCompiledChange(expectedChange.development),
    ]);
    const expectedRestoration = oracle.cases["scripted-controlled-restoration"];
    const expectedCompiledRestoration = (
      arm: ControlledRestorationObservation,
    ): CompiledControlledRestorationObservation => ({
      buildMode: arm.buildMode,
      strictMode: arm.strictMode,
      trace: arm.trace,
      dom: arm.dom,
      input: arm.input,
      immediateDom: arm.immediateDom,
      immediateInput: arm.immediateInput,
      writeFreeInput: arm.writeFreeInput,
      writeFreeInputInvocations: arm.writeFreeInputInvocations,
      writeFreeChangeInvocations: arm.writeFreeChangeInvocations,
      mutations: arm.mutations,
      inputInvocations: arm.inputInvocations,
      changeInvocations: arm.changeInvocations,
      laterTrace: arm.laterTrace,
      laterImmediateDom: arm.laterImmediateDom,
      laterDom: arm.laterDom,
      interleavedTrace: arm.interleavedTrace,
      interleavedImmediatePendingDom: arm.interleavedImmediatePendingDom,
      interleavedImmediateControlledDom: arm.interleavedImmediateControlledDom,
      interleavedImmediateInput: arm.interleavedImmediateInput,
      interleavedPendingDom: arm.interleavedPendingDom,
      interleavedControlledDom: arm.interleavedControlledDom,
      interleavedInput: arm.interleavedInput,
      writeFreeInterleavedTrace: arm.writeFreeInterleavedTrace,
      writeFreeInterleavedImmediatePendingDom: arm.writeFreeInterleavedImmediatePendingDom,
      writeFreeInterleavedImmediateInput: arm.writeFreeInterleavedImmediateInput,
      writeFreeInterleavedPendingDom: arm.writeFreeInterleavedPendingDom,
      writeFreeInterleavedInput: arm.writeFreeInterleavedInput,
      unchangedInterleavedTrace: arm.unchangedInterleavedTrace,
      unchangedInterleavedImmediatePendingDom: arm.unchangedInterleavedImmediatePendingDom,
      unchangedInterleavedImmediateInput: arm.unchangedInterleavedImmediateInput,
      unchangedInterleavedImmediateWriteDom: arm.unchangedInterleavedImmediateWriteDom,
      unchangedInterleavedPendingDom: arm.unchangedInterleavedPendingDom,
      unchangedInterleavedInput: arm.unchangedInterleavedInput,
      unchangedInterleavedWriteDom: arm.unchangedInterleavedWriteDom,
    });
    expect(development.restorationReact).toEqual([
      expectedRestoration.development,
      expectedRestoration.development,
    ]);
    expect(development.restorationCompiled).toEqual([
      expectedCompiledRestoration(expectedRestoration.development),
      expectedCompiledRestoration(expectedRestoration.development),
    ]);
    const expectedPath = oracle.cases["trusted-path-snapshot"];
    const expectedHandler = oracle.cases["trusted-handler-snapshot"];
    const expectedPrewrite = oracle.cases["trusted-prewrite-microtask"];
    const expectedScriptedPath = oracle.cases["scripted-path-snapshot"];
    const expectedScriptedHandler = oracle.cases["scripted-handler-snapshot"];
    const expectedEquality = oracle.cases["scripted-equality-work-attribution"];
    const expectedCompiledEquality = (arm: EqualityObservation): CompiledEqualityObservation => ({
      buildMode: arm.buildMode,
      strictMode: arm.strictMode,
      mountSetups: 8,
      cases: arm.cases.map((entry) => ({ ...entry, renders: 0 })),
    });
    expect(development.pathReact).toEqual([expectedPath.development, expectedPath.development]);
    expect(development.pathCompiled).toEqual([
      expectedCompiled(expectedPath.development),
      expectedCompiled(expectedPath.development),
    ]);
    expect(development.handlerReact).toEqual([expectedHandler.development, expectedHandler.development]);
    expect(development.handlerCompiled).toEqual([
      expectedCompiled(expectedHandler.development),
      expectedCompiled(expectedHandler.development),
    ]);
    expect(development.prewriteReact).toEqual([expectedPrewrite.development, expectedPrewrite.development]);
    expect(development.prewriteCompiled).toEqual([
      expectedCompiled(expectedPrewrite.development),
      expectedCompiled(expectedPrewrite.development),
    ]);
    expect(development.scriptedPathReact).toEqual([
      expectedScriptedPath.development,
      expectedScriptedPath.development,
    ]);
    expect(development.scriptedPathCompiled).toEqual([
      expectedCompiled(expectedScriptedPath.development),
      expectedCompiled(expectedScriptedPath.development),
    ]);
    expect(development.scriptedHandlerReact).toEqual([
      expectedScriptedHandler.development,
      expectedScriptedHandler.development,
    ]);
    expect(development.scriptedHandlerCompiled).toEqual([
      expectedCompiled(expectedScriptedHandler.development),
      expectedCompiled(expectedScriptedHandler.development),
    ]);
    expect(development.equalityReact).toEqual([
      expectedEquality.development,
      expectedEquality.development,
    ]);
    expect(development.equalityCompiled).toEqual([
      expectedCompiledEquality(expectedEquality.development),
      expectedCompiledEquality(expectedEquality.development),
    ]);
    const production = await productionObservations();
    expect(production.react).toEqual([expected.production, expected.production]);
    expect(production.compiled).toEqual([
      expectedCompiled(expected.production),
      expectedCompiled(expected.production),
    ]);
    expect(expectedTrusted.production).toMatchObject({
      reactVersion: oracle.reactVersion,
      reactDomVersion: oracle.reactVersion,
      reactDevBuild: false,
      buildMode: "production",
      strictMode: oracle.strictMode,
    });
    expect(production.trustedReact).toEqual([
      expectedTrusted.production,
      expectedTrusted.production,
    ]);
    expect(production.trustedCompiled).toEqual([
      expectedCompiled(expectedTrusted.production),
      expectedCompiled(expectedTrusted.production),
    ]);
    expect(production.changeReact).toEqual([
      expectedChange.production,
      expectedChange.production,
    ]);
    expect(production.changeCompiled).toEqual([
      expectedCompiledChange(expectedChange.production),
      expectedCompiledChange(expectedChange.production),
    ]);
    expect(production.restorationReact).toEqual([
      expectedRestoration.production,
      expectedRestoration.production,
    ]);
    expect(production.restorationCompiled).toEqual([
      expectedCompiledRestoration(expectedRestoration.production),
      expectedCompiledRestoration(expectedRestoration.production),
    ]);
    expect(production.pathReact).toEqual([expectedPath.production, expectedPath.production]);
    expect(production.pathCompiled).toEqual([
      expectedCompiled(expectedPath.production),
      expectedCompiled(expectedPath.production),
    ]);
    expect(production.handlerReact).toEqual([expectedHandler.production, expectedHandler.production]);
    expect(production.handlerCompiled).toEqual([
      expectedCompiled(expectedHandler.production),
      expectedCompiled(expectedHandler.production),
    ]);
    expect(production.prewriteReact).toEqual([expectedPrewrite.production, expectedPrewrite.production]);
    expect(production.prewriteCompiled).toEqual([
      expectedCompiled(expectedPrewrite.production),
      expectedCompiled(expectedPrewrite.production),
    ]);
    expect(production.scriptedPathReact).toEqual([
      expectedScriptedPath.production,
      expectedScriptedPath.production,
    ]);
    expect(production.scriptedPathCompiled).toEqual([
      expectedCompiled(expectedScriptedPath.production),
      expectedCompiled(expectedScriptedPath.production),
    ]);
    expect(production.scriptedHandlerReact).toEqual([
      expectedScriptedHandler.production,
      expectedScriptedHandler.production,
    ]);
    expect(production.scriptedHandlerCompiled).toEqual([
      expectedCompiled(expectedScriptedHandler.production),
      expectedCompiled(expectedScriptedHandler.production),
    ]);
    expect(production.equalityReact).toEqual([
      expectedEquality.production,
      expectedEquality.production,
    ]);
    expect(production.equalityCompiled).toEqual([
      expectedCompiledEquality(expectedEquality.production),
      expectedCompiledEquality(expectedEquality.production),
    ]);
  }, 180_000);
});
