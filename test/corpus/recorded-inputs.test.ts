// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  canonicalRecordedInputs,
  createRecordedInputReplay,
  recordedInputsIdentity,
  type RecordedInputReplay,
} from "./recorded-inputs.js";

const fixtureText = readFileSync(new URL("./fixtures/chatbot-weather.json", import.meta.url), "utf8");
const fixture = JSON.parse(fixtureText);
const deltas = ["The ", "weather ", "in ", "San ", "Francisco ", "is ", "sunny ", "and ", "72°F. "];
const modelResponses = [
  { id: "t1", type: "text-start" },
  ...deltas.map((delta) => ({ delta, id: "t1", type: "text-delta" })),
  { id: "t1", type: "text-end" },
  {
    finishReason: "stop",
    type: "finish",
    usage: {
      inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 10, total: 10 },
      outputTokens: { reasoning: 0, text: 20, total: 20 },
    },
  },
];

function runWeatherStream(replay: RecordedInputReplay) {
  const consumed: unknown[] = [];
  consumed.push(replay.read("model", "stream.start", { prompt: "What is the weather?" }));
  let text = "";
  let elapsed = 0;
  for (let index = 0; index < 9; index++) {
    const chunk = replay.read("model", "stream.delta", { index }) as { delta: string };
    text += chunk.delta;
    consumed.push(chunk);
    const clock = replay.read("clock", "advance", { afterDelta: index }) as { milliseconds: number };
    elapsed += clock.milliseconds;
  }
  consumed.push(replay.read("model", "stream.end", { id: "t1" }));
  consumed.push(replay.read("model", "stream.finish", { modelId: "mock-model" }));
  replay.finish();
  return { consumed, elapsed, text };
}

describe("the recorded chatbot weather inputs", () => {
  it("is a canonical, provenance-backed artifact with an explicit empty network channel", () => {
    const canonical = canonicalRecordedInputs(fixture);
    expect(canonicalRecordedInputs(JSON.parse(canonical))).toBe(canonical);
    expect(canonicalRecordedInputs(JSON.parse(fixtureText))).toBe(canonical);
    expect(recordedInputsIdentity(fixture)).toBe(
      "sha256:4b8b8da22b5926e18f38c118f6bd2ea7aee9fea71a58dcb8eeab592c041910ac",
    );
    expect(fixture.channels.network).toBe("none");
    expect(fixture.provenance).toEqual({
      repo: "vercel/chatbot",
      commit: "c2f8235e1f3ea903ad8b7f61447c4f74164b5c58",
      path: "lib/ai/models.mock.ts",
      blob: "efcc7a1c9ba834acda0f9f6e5b0ccb9c41328e53",
    });
  });

  it("gives every arm byte-identical normalized inputs without sleeping", () => {
    const results = ["react-control", "candidate", "reference"].map((arm) => {
      const replay = createRecordedInputReplay(fixture, arm);
      return { arm, normalized: replay.normalizedInputs(), result: runWeatherStream(replay) };
    });
    expect(new Set(results.map(({ normalized }) => normalized))).toHaveLength(1);
    for (const { result } of results) {
      expect(result.consumed).toEqual(modelResponses);
      expect(result.text).toBe("The weather in San Francisco is sunny and 72°F. ");
      expect(result.elapsed).toBe(90);
    }
  });

  it("replays repeatedly and refuses wrong, extra, and unconsumed reads by arm and sequence", () => {
    expect(runWeatherStream(createRecordedInputReplay(fixture, "first"))).toEqual(
      runWeatherStream(createRecordedInputReplay(fixture, "second")),
    );

    const wrong = createRecordedInputReplay(fixture, "candidate");
    expect(() => wrong.read("model", "stream.delta", { index: 0 })).toThrow(
      "candidate: event 0 expected model/stream.start, received model/stream.delta",
    );
    expect(() => wrong.read("model", "stream.start", { prompt: "What is the weather?" })).toThrow(
      "candidate: replay already failed at event 0",
    );

    const request = createRecordedInputReplay(fixture, "reference");
    expect(() => request.read("model", "stream.start", { prompt: "different" })).toThrow(
      "reference: event 0 request does not match the recording",
    );

    const unfinished = createRecordedInputReplay(fixture, "react-control");
    unfinished.read("model", "stream.start", { prompt: "What is the weather?" });
    expect(() => unfinished.finish()).toThrow(
      "react-control: 20 recorded input events were not consumed; next sequence 1",
    );

    const exhausted = createRecordedInputReplay(fixture, "candidate");
    runWeatherStream(exhausted);
    expect(() => exhausted.read("clock", "advance", { afterDelta: 9 })).toThrow(
      "candidate: replay is exhausted at event 21",
    );

    const duplicateSequence = structuredClone(fixture);
    duplicateSequence.events[1].sequence = 0;
    expect(() => canonicalRecordedInputs(duplicateSequence)).toThrow("events[1] must have sequence 1");

    const absentNetwork = structuredClone(fixture);
    absentNetwork.events[0].channel = "network";
    expect(() => canonicalRecordedInputs(absentNetwork)).toThrow(
      "events[0] uses network, but that channel is none",
    );
  });
});
