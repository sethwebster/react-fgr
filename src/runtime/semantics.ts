/**
 * React semantics, implemented natively on the reactive graph.
 *
 * Nothing in this file touches React. Each construct here is the *contract* of
 * a React feature, re-expressed on primitives the runtime already has:
 *
 *   useReducer            a signal folded by a transition function
 *   context               dynamic scoping over the owner tree
 *   useSyncExternalStore  a subscription writing a signal
 *   useTransition         deferred low-priority writes + a pending signal
 *   useOptimistic         an overlay on a source, dropped when Actions settle
 *   useActionState        a serialized Action queue publishing on settle
 *   useDeferredValue      a signal trailing its source by a microtask
 *   Suspense / use / lazy a boundary that owns evaluation and catches thenables
 *   ErrorBoundary         try/catch routed up the owner chain
 *   Portal                insertion into a foreign parent, same ownership
 *   memo                  identity — there are no re-renders to skip
 */

import {
  type Accessor,
  afterFlush,
  batch,
  captureTransitionState,
  computed,
  createRoot,
  disposeOwner,
  effectOwned,
  getOwner,
  hideOwner,
  isDisposed,
  isTransitionCommit,
  nearestContext,
  onCleanup,
  currentIdentifierPrefix,
  ownerPath,
  readSource,
  retryNode,
  revealOwner,
  routeError,
  runWithOwner,
  scope,
  setCatcher,
  setContext,
  source,
  stageWrites,
  trackTransitionThenable,
  untrack,
  writeSource,
  writeSourceValue,
  isServerRendering,
  insertionEffect,
  reportServerPending,
  reportServerFormAction,
} from "./signal.js";
import { FORM_REPLAY_QUEUE } from "../shared/dom-tables.js";
import {
  type Child,
  applyProp,
  buildFresh,
  claimCheckpoint,
  claimDeferFirstRun,
  claimsActive,
  comment,
  COMPILED,
  hostSlot,
  insert,
  isCompiled,
  island,
  islandsMountable,
  ownSlots,
  setNodeHidden,
} from "./dom.js";

/**
 * Projects an accessor-backed object into the calling convention of a compiled
 * hook: each enumerable field becomes an accessor that reads the latest object.
 * Object keys are captured when the hook is set up, matching ordinary typed
 * hook result shapes while keeping every field live thereafter.
 */
export function spreadAccessors<T extends object>(source: Accessor<T>): { [K in keyof T]: Accessor<T[K]> } {
  const projected: Record<PropertyKey, Accessor<unknown>> = {};
  const initial = untrack(source);
  for (const key of Reflect.ownKeys(initial)) {
    if (!Object.prototype.propertyIsEnumerable.call(initial, key)) continue;
    Object.defineProperty(projected, key, {
      configurable: true,
      enumerable: true,
      value: computed(() => source()[key as keyof T]),
    });
  }
  return projected as { [K in keyof T]: Accessor<T[K]> };
}

export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return !!value && typeof (value as any).then === "function";
}

/* ------------------------------------------------------------------ */
/* State semantics                                                     */
/* ------------------------------------------------------------------ */

export function useReducer<S, A>(
  reducer: (state: S, action: A) => S,
  initialArg: S,
  init?: (arg: S) => S,
): [Accessor<S>, (action: A) => void] {
  const state = source(init ? init(initialArg) : initialArg);
  const dispatch = (action: A) => writeSource(state, (previous) => reducer(previous, action));
  return [() => readSource(state), dispatch];
}

/**
 * `getServerSnapshot` is not optional in the way its position suggests. A store
 * that reads `window` or `localStorage` has nothing to return on a server, so
 * React takes a third reader for exactly that case — and throws when a server
 * render reaches a store without one, rather than calling the client's and
 * surfacing the store's own error as the page.
 *
 * Hydration needs it too, and this is the half that is easy to miss: the
 * client's *first* read must be the server's value or the markup it is adopting
 * will not match. It switches to the live snapshot in the commit that follows,
 * which is where React switches as well.
 */
export function useSyncExternalStore<T>(
  subscribe: (onChange: () => void) => () => void,
  getSnapshot: () => T,
  getServerSnapshot?: () => T,
): Accessor<T> {
  if (isServerRendering()) {
    if (!getServerSnapshot) {
      throw new Error(
        "react-fgr: useSyncExternalStore was rendered on a server without a `getServerSnapshot`. " +
          "A store with no server value needs one — pass a third argument returning what the server should render.",
      );
    }
    // Nothing subscribes on a server: there is no later flush to publish into.
    const serverValue = getServerSnapshot();
    return () => serverValue;
  }

  const adopting = claimsActive() && getServerSnapshot !== undefined;
  const value = source(adopting ? getServerSnapshot!() : getSnapshot());
  scope(() => {
    const unsubscribe = untrack(() => subscribe(() => writeSourceValue(value, getSnapshot())));
    onCleanup(unsubscribe);
    // The markup has been adopted by the time an insertion effect runs, so this
    // is the first moment the client's own value can replace the server's
    // without tearing the text the claim just matched.
    if (adopting) insertionEffect(() => writeSourceValue(value, untrack(getSnapshot)), false);
  });
  return () => readSource(value);
}

/* ------------------------------------------------------------------ */
/* Action registry                                                     */
/* ------------------------------------------------------------------ */

/**
 * React 19 entangles every pending async Action: work scheduled while any
 * Action is outstanding — optimistic reverts, `useActionState` results — lands
 * in one Transition that renders only once the last Action settles. The
 * registry counts outstanding Actions and runs the settle work as one
 * Transition commit.
 */
let activeActions = 0;
let settleWork: Array<() => void> = [];
/** Depth of synchronous Action bodies running; their source writes are staged. */
let actionDepth = 0;
let urgentWork: Array<() => void> = [];

/**
 * Runs an urgent write now, or — inside an Action body, where writes stage as
 * Transition work — right after the body, in the same flush as the pending
 * flag. React commits optimistic values on the sync lane, not the Transition.
 */
function urgent(fn: () => void): void {
  if (actionDepth === 0) fn();
  else urgentWork.push(fn);
}

function beginAction(): void {
  activeActions++;
}

function settleActions(): void {
  if (activeActions > 0 || !settleWork.length) return;
  const work = settleWork;
  settleWork = [];
  stageWrites(() => batch(() => work.forEach((fn) => fn()))).commit();
}

function endAction(): void {
  activeActions--;
  settleActions();
}

/** Runs `fn` once no Action is outstanding: with the last one, or on its own Transition. */
function onActionsSettled(fn: () => void): void {
  settleWork.push(fn);
  if (activeActions === 0) queueMicrotask(settleActions);
}

export function useTransition(): [Accessor<boolean>, (fn: () => void | PromiseLike<void>) => void] {
  const pending = source(false);
  return [() => readSource(pending), transitionRunner(getOwner(), (on) => writeSourceValue(pending, on))];
}

/**
 * React's free `startTransition`, which is `useTransition`'s second element
 * without the pending flag — React's own has no pending flag either, and that
 * is the only difference between them.
 *
 * It has to exist here rather than resolve to React's. React's marks an update
 * as a Transition by setting a flag its own scheduler reads, and a compiled
 * write goes nowhere near that scheduler, so importing React's would compile
 * cleanly and do nothing.
 */
export function startTransition(fn: () => void | PromiseLike<void>): void {
  transitionRunner(getOwner(), () => {})(fn);
}

function transitionRunner(
  owner: ReturnType<typeof getOwner>,
  setPending: (on: boolean) => void,
): (fn: () => void | PromiseLike<void>) => void {
  let active = 0;
  /**
   * React 19 surfaces an Action's failure — a synchronous throw or a rejection
   * after `await` — to the nearest error boundary of the component that called
   * `useTransition`; once that component has unmounted the failure is dropped.
   * Returns false when the caller must surface it itself.
   */
  const deliver = (error: unknown): boolean => isDisposed(owner) || routeError(owner, error);
  return (fn: () => void | PromiseLike<void>) => {
    beginAction();
    if (active++ === 0) setPending(true);
    // Pending clears in the same Transition that settles the Actions.
    const finish = () =>
      batch(() => {
        if (--active === 0) setPending(false);
        endAction();
      });
    let action: {
      result: void | PromiseLike<void>;
      commit: (trackThenable?: (thenable: PromiseLike<unknown>) => void) => boolean;
    };
    actionDepth++;
    try {
      action = stageWrites(() => batch(fn));
    } catch (error) {
      const delivered = deliver(error);
      finish();
      if (!delivered) throw error;
      return;
    } finally {
      if (--actionDepth === 0 && urgentWork.length) {
        const work = urgentWork;
        urgentWork = [];
        batch(() => work.forEach((run) => run()));
      }
    }
    queueMicrotask(() => {
      // One hold represents the Action itself; Suspense thenables and a
      // renderer-delayed commit retain the Transition until they settle.
      let waits = 1;
      let complete = false;
      const suspended = new WeakSet<object>();
      const release = () => {
        if (complete || --waits !== 0) return;
        complete = true;
        finish();
      };
      const retain = (thenable: PromiseLike<unknown>) => {
        if (suspended.has(thenable as object)) return;
        suspended.add(thenable as object);
        waits++;
        thenable.then(release, release);
      };
      const commit = (): boolean => {
        try {
          if (!action.commit(retain)) {
            waits++;
            afterFlush(release);
          }
          return true;
        } catch (error) {
          complete = true;
          finish();
          queueMicrotask(() => {
            throw error;
          });
          return false;
        }
      };
      const result = action.result;
      if (!isThenable(result)) {
        if (commit()) release();
        return;
      }
      // React 19 entangles an async Action: writes made before its first
      // `await` render together with the Action's completion, and a failed
      // Action's writes never render.
      result.then(
        () => {
          if (commit()) release();
        },
        (error) => {
          // The failure reaches the boundary before pending clears, as React's
          // failed Transition render does.
          const delivered = deliver(error);
          release();
          if (delivered) return;
          queueMicrotask(() => {
            throw error;
          });
        },
      );
    });
  };
}

/**
 * Optimistic values overlay the source until every outstanding Action settles;
 * React drops the whole overlay on that Transition, whether the Actions
 * fulfilled or rejected. Called outside an Action, the overlay reverts on the
 * next Transition, as React's would.
 */
export function useOptimistic<S, V = S>(
  state: Accessor<S>,
  update: (current: S, value: V) => S = (_, value) => value as unknown as S,
): [Accessor<S>, (value: V) => void] {
  const overlay = source<V[]>([]);
  let armed = false;
  const value = computed(() => readSource(overlay).reduce((current, next) => update(current, next), state()));
  const add = (next: V) => {
    urgent(() => writeSource(overlay, (values) => [...values, next]));
    if (armed) return;
    armed = true;
    onActionsSettled(() => {
      armed = false;
      writeSourceValue(overlay, []);
    });
  };
  return [value, add];
}

/**
 * Dispatches run the action serially, each from the previous result; the queue
 * publishes its final state, and clears pending, on the settle Transition. A
 * failure rejects the queued dispatches too and reaches the component's error
 * boundary through the Action.
 */
export function useActionState<S, P = void>(
  action: (state: S, payload: P) => S | PromiseLike<S>,
  initial: S,
): [Accessor<S>, (payload: P) => void, Accessor<boolean>] {
  const state = source(initial);
  const pending = source(false);
  const [, startTransition] = useTransition();
  let current = initial;
  let queue: P[] | null = null;
  const dispatch = (payload: P) => {
    if (queue) {
      queue.push(payload);
      return;
    }
    const own = (queue = [payload]);
    urgent(() => writeSourceValue(pending, true));
    startTransition(async () => {
      try {
        while (own.length) current = await action(current, own.shift() as P);
      } catch (error) {
        queue = null;
        onActionsSettled(() => writeSourceValue(pending, false));
        throw error;
      }
      queue = null;
      onActionsSettled(() => {
        writeSourceValue(state, current);
        writeSourceValue(pending, false);
      });
    });
  };
  return [() => readSource(state), dispatch, () => readSource(pending)];
}

export function useDeferredValue<T>(input: Accessor<T>): Accessor<T> {
  const deferred = source(untrack(input));
  let generation = 0;
  effectOwned(() => {
    const next = input();
    const staged = stageWrites(() => writeSourceValue(deferred, next));
    // A newer input restarts the deferred work, as React does: only the
    // latest staged value publishes.
    const own = ++generation;
    queueMicrotask(() => {
      if (own === generation) staged.commit();
    });
  });
  return () => readSource(deferred);
}

/** Second and later `useId` calls in one component, keyed by its owner. */
const idCounts = new WeakMap<object, number>();
const ROOTLESS = {};

/**
 * A component's position in the owner tree, not a global counter: the same
 * component gets the same id however the rest of the application mounted, as
 * React's tree-path ids do. Components run once, so the position is fixed at
 * setup; several calls in one component differ by a local suffix.
 */
export function useId(): string {
  const key = (getOwner() as object | null) ?? ROOTLESS;
  const local = idCounts.get(key) ?? 0;
  idCounts.set(key, local + 1);
  // The prefix leads, before the fixed `fgr` marker, so it can never be read as
  // part of the path: `:1fgr0-0:` and `:fgr1-0-0:` stay distinct.
  return `:${currentIdentifierPrefix()}fgr${ownerPath()}${local ? `_${local.toString(36)}` : ""}:`;
}

/* ------------------------------------------------------------------ */
/* Context: dynamic scoping over the owner tree                        */
/* ------------------------------------------------------------------ */

/**
 * A context is two things at once, and it has to be: compiled code reads it
 * through the owner tree by `id`, while a component the compiler could not take
 * reads the very same object with React's own `useContext` and renders it as
 * `<Ctx.Provider>` or (React 19) `<Ctx>`. So the object carries React's context
 * shape verbatim — `$$typeof`, `_currentValue`, `Provider`, `Consumer`. Without
 * it, one package cannot mix compiled and islanded exports around a shared
 * context: the islanded half sees `undefined` where the compiled half sees the
 * value, and a provider written in the islanded half is an invalid element type.
 *
 * These are React's field names, not ours; they are the interface a context
 * object presents to `react-dom`, which reads `_currentValue` directly.
 */
const REACT_CONTEXT_TYPE = Symbol.for("react.context");
const REACT_CONSUMER_TYPE = Symbol.for("react.consumer");

export interface Context<T> {
  id: symbol;
  defaultValue: T;
  Provider: unknown;
  Consumer: unknown;
  $$typeof: symbol;
  _currentValue: T;
  _currentValue2: T;
  _threadCount: number;
}

/**
 * Every context ever created, so the React seam can snapshot React's view of
 * all of them at the one moment that view exists — inside a React render.
 * Contexts are module-scope singletons, so this holds a bounded set.
 */
const allContexts: Array<Context<any>> = [];

export function createContext<T>(defaultValue?: T): Context<T> {
  // Provider carries the context so `<Ctx.Provider>` resolves; the compiler
  // lowers that JSX to provideContext(Ctx, ...) directly. React 19 renders the
  // context object itself as a provider, which `Provider === context` satisfies.
  const context: Context<T> = {
    $$typeof: REACT_CONTEXT_TYPE,
    id: Symbol("context"),
    defaultValue: defaultValue as T,
    _currentValue: defaultValue as T,
    _currentValue2: defaultValue as T,
    _threadCount: 0,
    Provider: null as unknown,
    Consumer: null as unknown,
  };
  context.Provider = context;
  context.Consumer = { $$typeof: REACT_CONSUMER_TYPE, _context: context };
  allContexts.push(context);
  return context;
}

/**
 * Adopts a context object some other library created with React's own
 * `createContext`, so compiled `useContext` can read it: through a provider on
 * this side if one exists, and through the React context seam — seeded and
 * kept live by the bridge — when the provider lives in a React tree above the
 * seam. The object is registered like one of ours; its `_currentValue` is what
 * React itself maintains, on the client and inside its server renderer, which
 * is exactly what the seam's capture reads.
 */
export function adoptReactContext<T>(context: unknown): Context<T> {
  const foreign = context as Context<T>;
  if (!foreign.id) {
    foreign.id = Symbol("adopted-context");
    foreign.defaultValue = foreign._currentValue;
    allContexts.push(foreign);
  }
  return foreign;
}

/** An owner-tree context entry: the value, and the context it belongs to. */
export interface ContextEntry {
  context: Context<unknown>;
  value: Accessor<unknown>;
}

export function isContextEntry(value: unknown): value is ContextEntry {
  return !!value && (value as ContextEntry).context?.$$typeof === REACT_CONTEXT_TYPE;
}

/**
 * The client renderer's value for every adopted context, read during its React
 * render and replayed into a compiled subtree that mounts after commit. Server
 * rendering must use React's public `use(Context)` instead: server renderers
 * are free to use a different internal value slot.
 */
export function reactContextValues(): Map<symbol, unknown> {
  const values = new Map<symbol, unknown>();
  for (const context of allContexts) values.set(context.id, context._currentValue);
  return values;
}

/**
 * Set by the React compatibility layer on the scope where a compiled subtree
 * enters a React tree. A consumer finding this before it finds a compiled
 * provider is being asked from inside React, so React's providers own the value.
 */
export const REACT_CONTEXT_SEAM = Symbol("react-context-seam");

export interface ReactContextSeam {
  read<T>(context: Context<T>): Accessor<T>;
}

/**
 * The value is stored as an accessor, so a consumer depends on the value —
 * not on the provider's subtree. A context update reaches exactly the
 * computations that read it.
 */
export function provideContext<T>(context: Context<T>, value: Accessor<T> | T, children: () => Child): Child {
  // The object may be React's own, from a module this compiler never saw — a
  // shared store's `createContext` in a directive-less file. Adopting it here
  // is what gives it a key; without one every foreign context collides on
  // `undefined` and a consumer reads whatever was provided last.
  const owned = adoptReactContext<T>(context);
  return scope(() => {
    const entry: ContextEntry = {
      context: owned as Context<unknown>,
      value: (typeof value === "function" ? value : () => value) as Accessor<unknown>,
    };
    setContext(owned.id, entry);
    // Children that are reactive slots run after this scope has closed, so they
    // are tagged with it. Without that, a provider forwarding its own `children`
    // prop — `<Ctx.Provider>{children}</Ctx.Provider>`, the shape every
    // package's Provider component has — would provide to nobody.
    return ownSlots(children(), getOwner());
  });
}

/**
 * Whichever is nearer wins: a compiled provider above the consumer, or the
 * React tree the consumer is running inside. Both are entries on the owner
 * chain, so one walk decides it — and a compiled provider nested inside React
 * children still takes precedence over the React providers further out.
 */
export function useContext<T>(context: Context<T>): Accessor<T> {
  // Adopted for the same reason a provider is: the key has to exist before it
  // can be looked up, and an unadopted foreign object also has no
  // `defaultValue` — React keeps that in `_currentValue`.
  const owned = adoptReactContext<T>(context);
  const found = nearestContext([owned.id, REACT_CONTEXT_SEAM]);
  if (!found) return () => owned.defaultValue;
  if (found.key === owned.id) return (found.value as ContextEntry).value as Accessor<T>;
  return (found.value as ReactContextSeam).read(owned);
}

/* ------------------------------------------------------------------ */
/* Form Actions                                                        */
/* ------------------------------------------------------------------ */

/** The action currently bound to a form or to a submitter that overrides it. */
const formActions = new WeakMap<Element, { action: unknown }>();
const wired = new WeakSet<HTMLFormElement>();

/**
 * React 19 `<form action={fn}>`: the submit is intercepted, the action is given
 * the form's `FormData`, and it runs as an Action — so its writes commit like a
 * Transition's, a rejection reaches the component's error boundary, and the
 * form resets once the Action settles, which is what React's up-front
 * `requestFormReset` amounts to. A `formAction` on the submitter overrides the
 * form's, as the platform does.
 *
 * The compiler emits this call for the two prop names that mean an Action, so
 * an application with no forms never links any of it.
 */
export function formAction(el: Element, key: string, action: () => unknown): void {
  if (typeof (el as any).setReactProp === "function") {
    effectOwned(() => {
      const next = action();
      (el as any).setReactProp(key, next);
      if (typeof next === "function") reportServerFormAction();
    });
    return;
  }
  const entry: { action: unknown } = { action: undefined };
  formActions.set(el, entry);
  // A reactive action prop swaps the target; the wiring below stays put. A
  // value that is not a function is a URL, which belongs on the element.
  effectOwned(() => {
    const next = action();
    // The raw value, not just a function: a submitter that carries a URL still
    // overrides the form's Action, and that is only visible if the entry
    // remembers it was there at all.
    entry.action = next;
    if (typeof next === "function") reportServerFormAction();
    else applyProp(el, key === "action" ? "action" : "formaction", next);
  });
  const [, startTransition] = useTransition();

  /**
   * The platform's resolution order: a submitter that carries its own action
   * supplies it, and then its name and value chose a handler rather than being
   * a field of the form, so React leaves them out of the `FormData`. This does
   * the same.
   */
  const choose = (form: HTMLFormElement, submitter: HTMLElement | null) => {
    const override = submitter ? formActions.get(submitter) : undefined;
    return { action: override ? override.action : formActions.get(form)?.action, own: Boolean(override) };
  };

  const run = (form: HTMLFormElement, chosen: (data: FormData) => unknown, data: FormData) =>
    startTransition(async () => {
      try {
        await chosen(data);
      } finally {
        form.reset();
      }
    });

  const wire = (form: HTMLFormElement | null) => {
    if (!form || wired.has(form)) return;
    wired.add(form);
    const submit = (event: Event) => {
      const submitter = (event as SubmitEvent).submitter ?? null;
      const { action: chosen, own } = choose(form, submitter);
      if (typeof chosen !== "function") return;
      event.preventDefault();
      run(form, chosen as (data: FormData) => unknown, formData(form, own ? null : submitter));
    };
    // No cleanup: the listener belongs to the element, which the compiled DOM
    // owns, and it outlives every rebinding of the action itself.
    form.addEventListener("submit", submit);
    // Anything submitted before this listener existed is waiting in the queue
    // the server's inline script filled during parse. Draining it from a commit
    // Effect rather than here is what lets a submitter's own Action, declared
    // later in the same template, be found.
    insertionEffect(() => replay(form, choose, run), false);
  };

  if (key === "action") {
    wire(el as HTMLFormElement);
    return;
  }
  // A submitter is bound before it is in a document, so its form is usually
  // unknown until it is clicked — which is always before the submit it causes.
  // Hydration is the exception: the node is already in the document, and a form
  // with no Action of its own would otherwise never drain its queue.
  wire((el as HTMLButtonElement).form);
  el.addEventListener("click", () => wire((el as HTMLButtonElement).form));
}

/** A submit the page captured before any Action was attached. */
interface Replay {
  form: HTMLFormElement;
  submitter: HTMLElement | null;
  data: FormData;
}

/** Runs whatever was submitted to `form` before its Action existed. */
function replay(
  form: HTMLFormElement,
  choose: (form: HTMLFormElement, submitter: HTMLElement | null) => { action: unknown; own: boolean },
  run: (form: HTMLFormElement, chosen: (data: FormData) => unknown, data: FormData) => void,
): void {
  const queue = (form.ownerDocument as unknown as Record<string, Replay[] | undefined>)[FORM_REPLAY_QUEUE];
  if (!queue) return;
  for (let at = 0; at < queue.length; at++) {
    if (queue[at].form !== form) continue;
    const [pending] = queue.splice(at--, 1);
    const { action: chosen } = choose(form, pending.submitter);
    if (typeof chosen === "function") run(form, chosen as (data: FormData) => unknown, pending.data);
  }
}

/** The platform's own submitter rule: its name/value join the entry list in place. */
function formData(form: HTMLFormElement, submitter: HTMLElement | null): FormData {
  if (!submitter || !(submitter as HTMLButtonElement).name) return new FormData(form);
  const button = submitter as HTMLButtonElement;
  const stand = form.ownerDocument.createElement("input");
  stand.type = "hidden";
  stand.name = button.name;
  stand.value = button.value;
  button.parentNode?.insertBefore(stand, button);
  const data = new FormData(form);
  stand.remove();
  return data;
}

/* ------------------------------------------------------------------ */
/* Refs across the boundary                                            */
/* ------------------------------------------------------------------ */

export function useImperativeHandle<T>(
  ref: RefTarget<T> | null | undefined,
  create: () => T,
): void {
  if (!ref) return;
  const handle = create();
  if (typeof ref === "function") {
    const cleanup = ref(handle);
    onCleanup(() => (typeof cleanup === "function" ? cleanup() : ref(null)));
    return;
  }
  ref.current = handle;
  onCleanup(() => {
    ref.current = null;
  });
}

/** What a `ref` prop may hold: React 19 accepts a box or a callback with an optional cleanup. */
type RefTarget<T> = { current: T | null } | ((handle: T | null) => void | (() => void));

/* ------------------------------------------------------------------ */
/* Suspense: the boundary owns evaluation                              */
/* ------------------------------------------------------------------ */

interface TrackedThenable extends PromiseLike<unknown> {
  __fgr_status?: "pending" | "fulfilled" | "rejected";
  __fgr_value?: unknown;
  __fgr_reason?: unknown;
}

/**
 * React 19's `use()`. Synchronous when settled; otherwise throws the thenable
 * for the nearest Suspense boundary, which re-evaluates once it resolves.
 */
export function use<T>(thenable: PromiseLike<T>): T {
  const tracked = thenable as TrackedThenable;
  if (tracked.__fgr_status === "fulfilled") return tracked.__fgr_value as T;
  if (tracked.__fgr_status === "rejected") throw tracked.__fgr_reason;
  if (tracked.__fgr_status === undefined) {
    tracked.__fgr_status = "pending";
    tracked.then(
      (value) => {
        tracked.__fgr_status = "fulfilled";
        tracked.__fgr_value = value;
      },
      (reason) => {
        tracked.__fgr_status = "rejected";
        tracked.__fgr_reason = reason;
      },
    );
  }
  throw tracked;
}

interface SuspenseProps {
  fallback?: Child | (() => Child);
  children: () => Child;
}

/**
 * Shows `fallback` while anything in the subtree is waiting on a thenable.
 *
 * The boundary owns its DOM range and evaluation. Content is created once
 * under a retained owner; a component suspending during setup throws through
 * the content slot, one suspending later inside a nested Effect is routed here
 * by the owner chain together with the node that suspended.
 *
 * - Before the first reveal, a settled thenable re-creates the content: React
 *   also discards an incomplete render.
 * - After reveal, an urgent suspension hides the content in place (React's
 *   `display: none` treatment): layout Effects and refs are cleaned up, state,
 *   computeds, and passive Effects stay live, and only the sink that suspended
 *   is retried. Reveal restores the DOM and re-runs layout Effects and refs.
 * - After reveal, a Transition or deferred suspension keeps the content
 *   visible and retries in the Transition's priority once the thenable settles.
 */
export function Suspense(props: SuspenseProps): Child {
  return hostSlot((parent, end) => {
    const contentStart = comment();
    const contentEnd = comment();
    const owned = [contentStart, contentEnd];
    if (!end) {
      end = comment();
      owned.push(end);
      parent.appendChild(end);
    }
    parent.insertBefore(contentStart, end);
    parent.insertBefore(contentEnd, end);
    onCleanup(() => {
      for (const node of owned) if (node.isConnected) node.parentNode?.removeChild(node);
    });
    const slotOwner = getOwner();

    const fallback = () => {
      const value = props.fallback;
      return typeof value === "function" ? untrack(value as () => Child) : (value ?? null);
    };
    const visible = source(true);
    let pendingCount = 0;
    let revealed = false;
    // True between an incomplete hydrating render and the retry that completes
    // it. The server's own content is on the page and is what the reader sees,
    // so writing a fallback over it would be a downgrade — and React does not
    // hydrate a boundary in this position either.
    let deferringHydration = false;
    let contentEffect: unknown = null;
    let disposeFallback: (() => void) | null = null;
    const waiting = new Map<object, Set<unknown>>();

    const contentOwner = scope(() => {
      setCatcher((thrown, node) => {
        if (!isThenable(thrown)) return false;
        // The same deferral the setup path arranges, for content that arrives
        // as an accessor: the throw then happens inside the slot's own run and
        // reaches the boundary here rather than at `props.children()`.
        if (!revealed && claimsActive()) deferringHydration = true;
        register(thrown, node);
        return true;
      });
      return getOwner();
    });

    const forEachContentNode = (visit: (node: Node) => void) => {
      for (let node = contentStart.nextSibling; node && node !== contentEnd; node = node.nextSibling) visit(node);
    };

    const register = (thenable: PromiseLike<unknown>, node: unknown) => {
      const key = thenable as object;
      const nodes = waiting.get(key);
      if (nodes) {
        nodes.add(node);
        return;
      }
      const targets = new Set([node]);
      waiting.set(key, targets);
      // On a server there is no later flush to reveal into, so the boundary
      // reports what it is waiting on and the caller decides whether to render
      // again. Everything below still runs: the fallback is what this pass
      // emits either way.
      if (isServerRendering()) reportServerPending(thenable);
      const transition = isTransitionCommit();
      const priority = captureTransitionState();
      const preserve = revealed && transition;
      if (!preserve && pendingCount++ === 0) writeSourceValue(visible, false);
      const settle = () => {
        waiting.delete(key);
        batch(() => {
          if (revealed) {
            for (const target of targets) retryNode(target, priority);
          } else {
            retryNode(contentEffect, priority);
          }
          if (!preserve && --pendingCount === 0) writeSourceValue(visible, true);
        });
      };
      thenable.then(settle, settle);
      if (transition) trackTransitionThenable(thenable);
    };

    runWithOwner(contentOwner, () => {
      insert(
        parent,
        () => {
          contentEffect = getOwner();
          return scope(() => {
            const root = getOwner();
            // Where the claim had reached before this attempt. An incomplete
            // render commits nothing, but it has already walked over server
            // nodes — and the retry has to claim those same ones, so the
            // position is put back with the rest of the attempt.
            const restore = claimCheckpoint();
            // Tracked: a sole conditional child arrives as an accessor and the
            // slot must follow it.
            //
            // Setup that suspends leaves by throwing, so the deferral has to be
            // arranged here rather than after the call: the catcher below
            // handles the thenable, but only this frame is still inside the
            // slot's adopting run.
            let content: Child;
            try {
              content = props.children();
            } catch (thrown) {
              if (isThenable(thrown) && claimsActive()) {
                restore();
                deferringHydration = true;
                claimDeferFirstRun(contentEnd);
              }
              throw thrown;
            }
            if (pendingCount === 0) revealed = true;
            if (revealed) {
              deferringHydration = false;
              return content;
            }
            // An incomplete first render commits nothing, as in React; the
            // settled thenable re-runs this slot from scratch. While hydrating
            // that means the boundary has not hydrated at all: the server's
            // nodes stay exactly where they are, and the retry — not this
            // attempt — is the one that adopts them.
            disposeOwner(root);
            restore();
            return null;
          });
        },
        contentEnd,
      );
    });

    // Runs after the content slot exists, so the first hide sees the nodes it
    // has already inserted; later toggles run in the same flush as the change.
    effectOwned(() => {
      if (readSource(visible)) {
        disposeFallback?.();
        disposeFallback = null;
        forEachContentNode((node) => setNodeHidden(node, false));
        revealOwner(contentOwner);
        return;
      }
      // Nothing to hide and nothing to show: the boundary is still holding the
      // server's own content, waiting for the render that can claim it.
      if (deferringHydration) return;
      hideOwner(contentOwner);
      forEachContentNode((node) => setNodeHidden(node, true));
      if (!disposeFallback) {
        disposeFallback = runWithOwner(slotOwner, () =>
          createRoot((dispose) => {
            insert(parent, fallback, end);
            return dispose;
          }),
        );
      }
    });
  });
}

type ComponentFn = (props: Record<string, unknown>) => Child;

/**
 * A lazily-loaded component in the compiled calling convention; suspends
 * until the module arrives. What arrives decides how it runs: a compiled
 * target is called, and a React one — a bailout, or a module outside the
 * include set — is islanded, so its hooks run inside a React render (#107).
 * The caller's props are one record in the compiled input convention either
 * way; the island reads them to plain values as it renders.
 */
export function lazy(loader: () => PromiseLike<{ default: ComponentFn } | ComponentFn>): ComponentFn {
  let promise: PromiseLike<{ default: ComponentFn } | ComponentFn> | null = null;
  const component: ComponentFn = (props) => {
    promise ||= loader();
    const loaded = use(promise);
    const target = (loaded as { default?: ComponentFn }).default ?? (loaded as ComponentFn);
    if (isCompiled(target)) return target(props);
    if (!islandsMountable()) {
      throw new Error(
        `react-fgr: \`lazy\` loaded \`${(target as { name?: string }).name || "a component"}\`, which is a React component, ` +
          "but no React compatibility runtime is loaded to render it. Compile that module (add it to the include predicate) " +
          'or import "react-fgr/runtime/react" once so React islands can mount.',
      );
    }
    return island(target, props) as unknown as Child;
  };
  (component as any)[COMPILED] = true;
  return component;
}

/* ------------------------------------------------------------------ */
/* Error boundaries                                                    */
/* ------------------------------------------------------------------ */

interface ErrorBoundaryProps {
  fallback?: Child | (() => Child);
  onError?: (error: unknown) => void;
  children: () => Child;
}

/**
 * Catches errors thrown during subtree setup (synchronously, through the
 * content slot) and errors thrown later by Effects, cleanups, refs, or Actions
 * in the subtree (routed up the owner chain). Thenables pass through to
 * Suspense. The boundary owns its DOM range and a persistent catcher scope, so
 * content can change under it — including its own deletion — and still report
 * here, as React's nearest-mounted-boundary rule requires.
 */
export function ErrorBoundary(props: ErrorBoundaryProps): Child {
  const failure = source<{ error: unknown } | null>(null);

  const caught = (error: unknown) => {
    untrack(() => props.onError?.(error));
    writeSourceValue(failure, { error });
  };

  const fallback = () => {
    const value = props.fallback;
    return typeof value === "function" ? untrack(value as () => Child) : (value ?? null);
  };

  return hostSlot((parent, end) => {
    scope(() => {
      setCatcher((thrown) => {
        if (isThenable(thrown)) return false;
        caught(thrown);
        return true;
      });
      insert(
        parent,
        () => {
          if (readSource(failure)) return fallback();
          // Tracked: a sole conditional child arrives as an accessor.
          return scope(() => props.children());
        },
        end ?? undefined,
      );
    });
  });
}

/* ------------------------------------------------------------------ */
/* Portals and identity wrappers                                       */
/* ------------------------------------------------------------------ */

interface PortalProps {
  target?: Element | Accessor<Element>;
  children: () => Child;
}

/**
 * Renders children into a foreign parent; ownership (and cleanup) stay here.
 *
 * The content is built fresh even under hydration: the server writes it into
 * the foreign target, never into the root being adopted, so claiming for it
 * would consume the host tree's nodes.
 *
 * A reactive target moves the portal the way React's container-keyed portal
 * does: the children are torn down and rebuilt in the new container.
 */
export function Portal(props: PortalProps): Child {
  if (typeof props.target !== "function") {
    const target = props.target ?? document.body;
    buildFresh(() => insert(target, props.children));
    return null;
  }
  const read = props.target;
  buildFresh(() =>
    effectOwned(() => {
      const target = read() ?? document.body;
      untrack(() => insert(target, props.children));
    }),
  );
  return null;
}

/** No re-renders exist to skip; memo is the identity. */
export function memo<T>(component: T): T {
  return component;
}
