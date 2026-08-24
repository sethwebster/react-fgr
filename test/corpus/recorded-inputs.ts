import { createHash } from "node:crypto";

export type RecordedInputChannel = "network" | "model" | "clock";
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface RecordedInputEvent {
  sequence: number;
  channel: RecordedInputChannel;
  operation: string;
  request: JsonValue;
  response: JsonValue;
}

export interface RecordedInputs {
  schemaVersion: 1;
  fixture: string;
  provenance: {
    repo: string;
    commit: string;
    path: string;
    blob: string;
  };
  channels: Record<RecordedInputChannel, "recorded" | "none">;
  events: RecordedInputEvent[];
}

const byCodeUnit = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function nonBlank(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${label} must be a non-blank string`);
  return value;
}

function denseArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) throw new Error(`${label} must not be sparse`);
  }
  return value;
}

function isIntegerIndex(key: string): boolean {
  const numeric = Number(key);
  return Number.isInteger(numeric) && numeric >= 0 && numeric < 2 ** 32 - 1 && String(numeric) === key;
}

function jsonValue(value: unknown, label: string): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${label} must contain only finite numbers`);
    return value;
  }
  if (Array.isArray(value)) return denseArray(value, label).map((entry, index) => jsonValue(entry, `${label}[${index}]`));
  const entries = Object.entries(record(value, label))
    .map(([key, entry]) => {
      if (isIntegerIndex(key)) throw new Error(`${label} key ${key} must not be an integer index`);
      return [key, jsonValue(entry, `${label}.${key}`)] as const;
    })
    .sort(([left], [right]) => byCodeUnit(left, right));
  return Object.fromEntries(entries) as { [key: string]: JsonValue };
}

function channel(value: unknown, label: string): RecordedInputChannel {
  if (value !== "network" && value !== "model" && value !== "clock") {
    throw new Error(`${label} has an unknown input channel`);
  }
  return value;
}

function channelMode(value: unknown, label: string): "recorded" | "none" {
  if (value !== "recorded" && value !== "none") throw new Error(`${label} must be recorded or none`);
  return value;
}

function normalizeRecordedInputs(input: unknown): RecordedInputs {
  const artifact = record(input, "recorded inputs");
  if (artifact.schemaVersion !== 1) throw new Error("recorded inputs have an unsupported schemaVersion");
  const provenance = record(artifact.provenance, "provenance");
  const channels = record(artifact.channels, "channels");
  const normalizedChannels = {
    network: channelMode(channels.network, "channels.network"),
    model: channelMode(channels.model, "channels.model"),
    clock: channelMode(channels.clock, "channels.clock"),
  };
  const events = denseArray(artifact.events, "events").map((entry, index) => {
    const event = record(entry, `events[${index}]`);
    if (event.sequence !== index) throw new Error(`events[${index}] must have sequence ${index}`);
    const eventChannel = channel(event.channel, `events[${index}]`);
    if (normalizedChannels[eventChannel] !== "recorded") {
      throw new Error(`events[${index}] uses ${eventChannel}, but that channel is ${normalizedChannels[eventChannel]}`);
    }
    return {
      sequence: index,
      channel: eventChannel,
      operation: nonBlank(event.operation, `events[${index}].operation`),
      request: jsonValue(event.request, `events[${index}].request`),
      response: jsonValue(event.response, `events[${index}].response`),
    } satisfies RecordedInputEvent;
  });
  return {
    schemaVersion: 1,
    fixture: nonBlank(artifact.fixture, "fixture"),
    provenance: {
      repo: nonBlank(provenance.repo, "provenance.repo"),
      commit: nonBlank(provenance.commit, "provenance.commit"),
      path: nonBlank(provenance.path, "provenance.path"),
      blob: nonBlank(provenance.blob, "provenance.blob"),
    },
    channels: normalizedChannels,
    events,
  };
}

export function canonicalRecordedInputs(input: unknown): string {
  const canonical = `${JSON.stringify(normalizeRecordedInputs(input), null, 2)}\n`;
  const repeated = `${JSON.stringify(normalizeRecordedInputs(JSON.parse(canonical)), null, 2)}\n`;
  if (canonical !== repeated) throw new Error("recorded inputs canonicalization is not idempotent");
  return canonical;
}

export function recordedInputsIdentity(input: unknown): string {
  return `sha256:${createHash("sha256").update(canonicalRecordedInputs(input)).digest("hex")}`;
}

function sameJson(left: JsonValue, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(jsonValue(right, "replay request"));
}

function cloneJson<T extends JsonValue>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export interface RecordedInputReplay {
  read(channel: RecordedInputChannel, operation: string, request: JsonValue): JsonValue;
  finish(): void;
  normalizedInputs(): string;
}

export function createRecordedInputReplay(input: unknown, arm: string): RecordedInputReplay {
  const name = nonBlank(arm, "replay arm");
  const artifact = normalizeRecordedInputs(input);
  const canonical = canonicalRecordedInputs(artifact);
  let cursor = 0;
  let failed = false;
  return {
    read(receivedChannel, receivedOperation, request) {
      if (failed) throw new Error(`${name}: replay already failed at event ${cursor}`);
      try {
        const event = artifact.events[cursor];
        if (!event) throw new Error(`${name}: replay is exhausted at event ${cursor}`);
        if (event.channel !== receivedChannel || event.operation !== receivedOperation) {
          throw new Error(
            `${name}: event ${cursor} expected ${event.channel}/${event.operation}, ` +
              `received ${receivedChannel}/${receivedOperation}`,
          );
        }
        let requestMatches = false;
        try {
          requestMatches = sameJson(event.request, request);
        } catch {
          throw new Error(`${name}: event ${cursor} request could not be normalized`);
        }
        if (!requestMatches) {
          throw new Error(`${name}: event ${cursor} request does not match the recording`);
        }
        cursor++;
        return cloneJson(event.response);
      } catch (error) {
        failed = true;
        throw error;
      }
    },
    finish() {
      const remaining = artifact.events.length - cursor;
      if (remaining !== 0) {
        throw new Error(`${name}: ${remaining} recorded input events were not consumed; next sequence ${cursor}`);
      }
    },
    normalizedInputs: () => canonical,
  };
}
