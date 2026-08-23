/**
 * Hydration: adopting server-rendered DOM instead of rebuilding it.
 *
 * Compiled output pins every node reference *before* any slot is filled — it
 * walks `firstChild`/`nextSibling` over the pristine clone, because an insert
 * would shift the positions it is about to use. Server-rendered DOM arrives
 * with those slots already full, so the same walk would land on content.
 *
 * So hydration puts the tree back into the shape the generated code expects:
 * claim the server's node, lift each slot's content out of it (leaving the
 * numbered anchor the compiler emits under `hydratable`), and hand the emptied
 * node to the same code that runs on a fresh render. Each slot's content is
 * then claimed back by whatever fills that slot, which reattaches the very same
 * nodes. Nothing is created, nothing is parsed, and no code path outside this
 * module has to know hydration exists.
 *
 * A mismatch throws. Silently rebuilding would turn a server/client divergence
 * into a page that merely renders slowly, which is how such bugs survive. The
 * server's markup is put back before the throw, so the failure is loud without
 * also being blank: what the server sent stays on screen, inert.
 *
 * `suppressHydrationWarning` is the one exception, and it is the developer
 * saying the divergence is intended — a clock, a locale-formatted number. There
 * the server's text is kept and nothing is reported, which is what React does
 * with the same flag. The mark is read off the template prototype, so it
 * reaches neither the server's markup nor the client's DOM.
 *
 * This is a separate module so a client-only application never carries it: the
 * DOM backend calls through hooks registered here, and a build that never
 * imports `hydrate` shakes the whole file out.
 */

import { FORM_REPLAY_ATTR } from "../shared/dom-tables.js";
import { type Child, type RootOptions, insert, isSuppressed, registerClaims } from "./dom.js";
import { batch, commitEffects, createRoot, withIdentifierPrefix } from "./signal.js";

let hydrating = false;

/**
 * What is left to claim, innermost element last. Each claimed element
 * contributes one frame holding its slots' contents in order, because the
 * generated code fills those slots in order — including the values it evaluates
 * eagerly as call arguments, before `insert` ever sees them. A claim therefore
 * draws from the innermost frame that still has something in it, which is
 * always the element currently being filled.
 */
interface Frame {
  /** One entry per slot of the element that opened this frame. */
  slots: Node[][];
  /** Whether each slot sits under a `suppressHydrationWarning`. */
  suppressed: boolean[];
  /** Whether the element that opened this frame carries the mark. */
  marked: boolean;
  slot: number;
  index: number;
}
const frames: Frame[] = [];
/** Content lifted out of a nested reactive slot, keyed by its anchor. */
const slotContent = new WeakMap<Node, Node[]>();

function mismatch(expected: string, found: Node | null | undefined): Error {
  const describe = (node: Node | null | undefined): string => {
    if (!node) return "nothing";
    if (node.nodeType === 1) return `<${(node as Element).tagName.toLowerCase()}>`;
    if (node.nodeType === 8) return `comment "${(node as Comment).data}"`;
    return `text ${JSON.stringify((node as Text).data.slice(0, 40))}`;
  };
  return new Error(
    `react-fgr: hydration mismatch — expected ${expected}, found ${describe(found)}. ` +
      "The server rendered different markup than the client is producing; the two must agree.",
  );
}

const describeExpected = (node: Node): string =>
  node.nodeType === 1
    ? `<${(node as Element).tagName.toLowerCase()}>`
    : node.nodeType === 3
      ? `text ${JSON.stringify((node as Text).data.slice(0, 40))}`
      : "a comment";

/** The innermost frame with content left, or null once everything is claimed. */
function open(): Frame | null {
  for (let i = frames.length - 1; i >= 0; i--) {
    const frame = frames[i];
    while (frame.slot < frame.slots.length && frame.index >= frame.slots[frame.slot].length) {
      frame.slot++;
      frame.index = 0;
    }
    if (frame.slot < frame.slots.length) return frame;
  }
  return null;
}

/**
 * Whether what is being claimed sits under a `suppressHydrationWarning`.
 *
 * Read off the frame stack rather than the node, because by claim time the node
 * may be detached: a slot's content is lifted out of its parent, and a sole
 * text child needs no anchor at all. Every frame between the marked element and
 * here is still on the stack, so a mark anywhere on it applies.
 */
function suppressedClaim(): boolean {
  const frame = open();
  if (frame && frame.suppressed[frame.slot] === true) return true;
  return frames.some((entry) => entry.marked);
}

function peek(): Node | null {
  const frame = open();
  return frame ? frame.slots[frame.slot][frame.index] : null;
}

function take(): Node | null {
  const frame = open();
  return frame ? frame.slots[frame.slot][frame.index++] : null;
}

/**
 * Walks the pristine template beside the server's node, splitting text the
 * parser merged and removing each slot's content. After this the server's node
 * has the pristine shape, so generated navigation hits the same nodes it would
 * on a fresh clone.
 */
function lift(proto: Node, actual: Node, slots: Node[][], suppressed: boolean[], within = false): void {
  // A mark applies to everything under it, as React's does.
  const here = within || isSuppressed(proto);
  let expected = proto.firstChild;
  let found = actual.firstChild;
  while (expected) {
    // A numbered anchor: everything up to it is this slot's content.
    if (expected.nodeType === 8 && (expected as Comment).data !== "") {
      const id = (expected as Comment).data;
      const content: Node[] = [];
      while (found && !(found.nodeType === 8 && (found as Comment).data === id)) {
        content.push(found);
        found = found.nextSibling;
      }
      if (!found) throw mismatch(`slot anchor ${id}`, null);
      for (const node of content) actual.removeChild(node);
      slots.push(content);
      suppressed.push(here);
      expected = expected.nextSibling;
      found = found.nextSibling;
      continue;
    }
    // An anchor with no number is a slot from a build that was not compiled
    // `hydratable`. Its content cannot be told from the markup around it, so
    // say that plainly rather than misalign everything that follows.
    if (expected.nodeType === 8 && (expected as Comment).data === "") {
      throw new Error(
        "react-fgr: this build cannot be hydrated — its templates carry unnumbered slot anchors. " +
          "Compile with `hydratable: true` (the Vite plugin's `hydratable` option, or `rfx --hydratable`) " +
          "to render on a server and hydrate.",
      );
    }
    if (!found) throw mismatch(describeExpected(expected), null);
    if (expected.nodeType === 3) {
      if (found.nodeType !== 3) throw mismatch(describeExpected(expected), found);
      const want = (expected as Text).data;
      const have = (found as Text).data;
      // Static text adjacent to a slot is one node after parsing; split off the
      // part that belongs to the slot so it can be claimed as that slot's own.
      if (have !== want && !here) {
        if (!have.startsWith(want)) throw mismatch(`text ${JSON.stringify(want)}`, found);
        (found as Text).splitText(want.length);
      }
    } else if (expected.nodeType === 1) {
      if (found.nodeType !== 1 || (found as Element).tagName !== (expected as Element).tagName) {
        throw mismatch(describeExpected(expected), found);
      }
      // A nested element's slots belong to the same frame: the generated code
      // fills every slot of one template instance in a single sequence.
      lift(expected, found, slots, suppressed, here);
    }
    expected = expected.nextSibling;
    found = found.nextSibling;
  }
  // Anything left is a slot the template did not anchor: a dynamic child that
  // is its element's only one needs none, because `insert` just appends. The
  // server's content for it is simply everything the element still holds.
  if (found) {
    const content: Node[] = [];
    for (let node: Node | null = found; node; node = node.nextSibling) content.push(node);
    for (const node of content) actual.removeChild(node);
    slots.push(content);
  }
}

/**
 * How much of each frame has been consumed, and how to put it back. Restoring
 * also drops frames opened since the snapshot, because the elements that opened
 * them belong to the render being discarded.
 */
function checkpoint(): () => void {
  const depth = frames.length;
  const marks = frames.map((frame) => ({ frame, slot: frame.slot, index: frame.index }));
  return () => {
    frames.length = Math.min(frames.length, depth);
    for (const mark of marks) {
      mark.frame.slot = mark.slot;
      mark.frame.index = mark.index;
    }
  };
}

/** Runs `fn` with `nodes` as the only content to claim from. */
function claiming<T>(nodes: Node[], fn: () => T, suppressed = false): T {
  frames.push({ slots: [nodes], suppressed: [suppressed], marked: false, slot: 0, index: 0 });
  try {
    return fn();
  } finally {
    frames.pop();
  }
}

/** Adopts whatever is already inside `container` while `run` builds into it. */
function adoptContainer(container: Element, run: () => void): void {
  const server = [...container.childNodes];
  for (const node of server) container.removeChild(node);
  const previous = hydrating;
  hydrating = true;
  try {
    claiming(server, run);
  } finally {
    hydrating = previous;
  }
}

/**
 * Set by a boundary that could not render: the run of server nodes its slot
 * would have claimed, taken while the frames are still positioned there.
 *
 * `adoptContainer` empties the container and re-attaches only what something
 * claims, so nodes nobody claims are simply lost. A boundary that defers has to
 * take them now and hand them back — both to the page, so the reader keeps
 * seeing what the server sent, and to its own retry, which claims them properly
 * once the content can render.
 */
let pendingDefer: Node[] | null = null;
/** The same nodes, read by the slot that deferred so it can put them back on the page. */
let reinstate: Node[] | null = null;

/** The open frame's slot up to `until`: exactly one boundary's server content. */
function takeSlotRemainder(until: Node | undefined): Node[] {
  const frame = open();
  if (!frame) return [];
  const list = frame.slots[frame.slot];
  const content: Node[] = [];
  while (frame.index < list.length && list[frame.index] !== until) content.push(list[frame.index++]);
  return content;
}

registerClaims({
  active: () => hydrating,
  container: adoptContainer,
  checkpoint,

  /** Portal content: never in the root's markup, so its nodes are built, not claimed. */
  fresh<T>(run: () => T): T {
    const previous = hydrating;
    hydrating = false;
    try {
      return run();
    } finally {
      hydrating = previous;
    }
  },

  deferFirstRun(until: Node | undefined) {
    if (pendingDefer) return;
    const held = takeSlotRemainder(until);
    pendingDefer = held;
    reinstate = held;
  },

  /** Puts a deferred boundary's server nodes back where they were. */
  deferredNodes(marker: Comment | undefined): Node[] | null {
    const held = reinstate;
    reinstate = null;
    const parent = marker?.parentNode;
    if (!held?.length || !parent) return null;
    for (const node of held) parent.insertBefore(node, marker);
    return held;
  },


  /**
   * An island's container, claimed whole. Unlike a template instance, nothing
   * is lifted out of it and no frame is opened: everything inside belongs to
   * React, which hydrates it itself.
   */
  host(tagName: string): Element {
    const node = peek();
    const wanted = tagName.toUpperCase();
    if (!node || node.nodeType !== 1 || (node as Element).tagName.toUpperCase() !== wanted) {
      throw mismatch(`<${tagName.toLowerCase()}>`, node);
    }
    take();
    return node as Element;
  },

  /** Claims the server's node for a template instance and empties its slots. */
  template(proto: Element): Element {
    const node = peek();
    if (!node || node.nodeType !== 1 || (node as Element).tagName !== proto.tagName) {
      throw mismatch(`<${proto.tagName.toLowerCase()}>`, node);
    }
    take();

    const slots: Node[][] = [];
    const suppressed: boolean[] = [];
    lift(proto, node as Element, slots, suppressed);
    frames.push({ slots, suppressed, marked: isSuppressed(proto), slot: 0, index: 0 });
    return node as Element;
  },

  /** Claims the server's text for a scalar slot, splitting a run the parser merged. */
  text(text: string): Text {
    const node = peek();
    if (!node || node.nodeType !== 3) throw mismatch(`text ${JSON.stringify(text)}`, node);
    const found = node as Text;
    // The developer said this subtree may differ, so the server's text stays
    // and the client's is not written over it. React keeps the server's value
    // here too; without the flag it keeps the client's and reports.
    if (suppressedClaim()) {
      take();
      return found;
    }
    if (found.data !== text) {
      if (!found.data.startsWith(text)) throw mismatch(`text ${JSON.stringify(text)}`, found);
      // The remainder belongs to whatever the server wrote next; leave it in
      // the frame so the following claim finds it.
      const rest = found.splitText(text.length);
      const frame = open()!;
      frame.slots[frame.slot].splice(frame.index + 1, 0, rest);
    }
    take();
    return found;
  },

  /**
   * Claims the anchor for a nested reactive slot. The server wrote that slot's
   * content *before* its anchor, but the client reaches the anchor first — so
   * everything up to it is the content, stashed for the `insert` that follows.
   */
  marker(): Comment {
    const frame = open();
    if (!frame) throw mismatch("a slot anchor", null);
    const list = frame.slots[frame.slot];
    const content: Node[] = [];
    while (frame.index < list.length) {
      const node = list[frame.index++];
      if (node.nodeType === 8 && (node as Comment).data === "") {
        for (const child of content) child.parentNode?.removeChild(child);
        slotContent.set(node, content);
        return node as Comment;
      }
      content.push(node);
    }
    throw mismatch("a slot anchor", null);
  },

  /**
   * A slot whose anchor was itself claimed from inside another slot's content
   * carries its own stash, and `drain` fills it long after the frame it came
   * from moved on — so it gets a frame of its own. Every other slot draws from
   * the frame its element opened, which is already positioned correctly.
   */
  slot(marker: Comment | undefined, run: () => void): void {
    const stashed = hydrating && marker ? slotContent.get(marker) : undefined;
    if (stashed) claiming(stashed, run);
    else run();
  },

  /**
   * Only a slot's *first* run adopts; everything after it is an ordinary
   * update. They are not always separated in time — an Effect that sets state
   * during the hydrating mount re-runs a slot within the same batch — so the
   * distinction is made per slot rather than by when hydration ends.
   */
  firstRun(run: () => void): () => void {
    const adopts = hydrating;
    let first = true;
    /** Server nodes this slot deferred, waiting for the run that can claim them. */
    let held: Node[] | null = null;
    return () => {
      const claim = first && adopts;
      const previous = hydrating;
      const outer = pendingDefer;
      pendingDefer = null;
      // A retry of a slot that deferred re-enters its own claim with the nodes
      // it saved. Only that slot's run is restored, which is why the frame
      // stack itself does not have to survive: `claiming` rebuilds exactly the
      // one frame this slot needs.
      const resuming = held;
      held = null;
      hydrating = claim || resuming !== null;
      try {
        if (resuming) claiming(resuming, run);
        else run();
      } finally {
        held = pendingDefer;
        // A run that deferred adopted nothing, so its slot keeps the one
        // adopting run for the attempt that follows.
        first = (claim || resuming !== null) && held !== null;
        pendingDefer = outer;
        hydrating = previous;
      }
    };
  },
});

/**
 * Adopts server-rendered markup in `container` instead of building it.
 * Everything else — effects, refs, event delegation, commit ordering — runs
 * exactly as it does on a fresh mount, which is what makes the result
 * indistinguishable from `render` once it returns.
 */
export function hydrate(component: () => Child, container: Element, options: RootOptions = {}): () => void {
  // Must match the prefix the server render used, or every `useId` in this root
  // mismatches the markup it is adopting.
  return withIdentifierPrefix(options.identifierPrefix ?? "", () => createRoot((dispose) => {
    // The container's own children are the outermost slot: nothing above them
    // opened a frame, so hydration starts by opening one for them.
    // The replay script deletes itself as it runs, so it is normally gone before
    // this. Markup assembled by `innerHTML` never runs it, and then it is still
    // here — a node the compiled tree has no claim for. Drop it either way.
    for (const node of [...container.childNodes]) {
      if ((node as Element).hasAttribute?.(FORM_REPLAY_ATTR)) container.removeChild(node);
    }
    const server = [...container.childNodes];
    const original = container.innerHTML;
    for (const node of server) container.removeChild(node);
    hydrating = true;
    try {
      claiming(server, () => batch(() => insert(container, component)));
    } catch (error) {
      // The children came out before claiming began, so a refusal would
      // otherwise leave a blank page rather than a loud one. The markup goes
      // back — inert, but readable — and the error still propagates, which is
      // the part the policy above is about.
      // Re-parsed rather than re-appended: `lift` empties the nodes it keeps,
      // so the originals are no longer what the server sent.
      container.innerHTML = original;
      throw error;
    } finally {
      hydrating = false;
      frames.length = 0;
    }
    commitEffects();
    return () => {
      batch(() => {
        dispose();
        container.textContent = "";
      });
      commitEffects();
    };
  }));
}
