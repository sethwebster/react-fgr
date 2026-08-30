/**
 * Dev-only warning for CSS rules that an island or slot host silently defeats.
 *
 * `<fgr-island>` and `<fgr-slot>` are layout-transparent (`display: contents`)
 * but not selector-transparent: they stay in the element tree, so a child
 * combinator written against the surrounding markup (`main > header`) never
 * matches a header the host wraps, and the rule goes dark without a trace
 * (#93). The host cannot be removed — React needs a real container element as
 * its root/hydration target and portal anchor — so what the runtime can do is
 * tell the author, in development, exactly which rule stopped applying.
 *
 * The test is exact rather than heuristic: a rule is reported only when
 * letting one or more of its child combinators cross a host element makes it
 * match — that is, when the host is the reason it does not. Sibling
 * combinators and structural pseudo-classes (`h2 + p`, `li:nth-child(...)`)
 * are also off wherever a host occupies a child slot; they have no equivalent
 * exact rewrite and are not reported yet.
 */

const HOST = ":is(fgr-island, fgr-slot, fgr-children)";

/** Rules already reported, as `selector|label` — one warning per pair. */
const warned = new Set<string>();

function isDev(): boolean {
  // Bundlers statically replace `process.env.NODE_ENV`. An environment with
  // neither the replacement nor a `process` global lands in the catch and
  // stays quiet, which is the production behavior.
  try {
    return process.env.NODE_ENV !== "production";
  } catch {
    return false;
  }
}

/**
 * Every variant of `selector` with host elements admitted at its child
 * combinators: `main > header` yields `main > :is(…) > header` and
 * `main > :is(…) > :is(…) > header`. Hosts nest — an island's compiled
 * children sit in `fgr-island > fgr-children` — so each combinator may cross
 * up to two. Bounded to three combinators (26 variants); beyond that the work
 * outweighs a dev diagnostic.
 */
function hostVariants(selector: string): string[] {
  const parts = selector.split(">").map((part) => part.trim());
  const gaps = parts.length - 1;
  if (gaps < 1 || gaps > 3) return [];
  const joins = [" > ", ` > ${HOST} > `, ` > ${HOST} > ${HOST} > `];
  const variants: string[] = [];
  for (let code = 1; code < 3 ** gaps; code++) {
    let variant = parts[0];
    for (let gap = 0, rest = code; gap < gaps; gap++, rest = Math.floor(rest / 3)) {
      variant += joins[rest % 3] + parts[gap + 1];
    }
    variants.push(variant);
  }
  return variants;
}

function* styleRules(rules: CSSRuleList): Generator<CSSStyleRule> {
  for (const rule of Array.from(rules)) {
    if ((rule as CSSStyleRule).selectorText !== undefined) yield rule as CSSStyleRule;
    // Grouping rules (@media, @supports, @layer) and nested rules.
    const nested = (rule as CSSGroupingRule).cssRules;
    if (nested) yield* styleRules(nested);
  }
}

function report(selector: string, subject: Element, host: HTMLElement, fixed: string, label: string): void {
  console.warn(
    `react-fgr: \`${selector}\` misses the <${subject.tagName.toLowerCase()}> rendered by ${label}: ` +
      `a <${host.tagName.toLowerCase()}> host sits at a child combinator. The host is layout-transparent ` +
      `(display: contents) but still an element, so \`>\` never crosses it. The element does match ` +
      `\`${fixed}\`; use that, or a descendant or class selector.`,
  );
}

/**
 * Schedules a check of the document's stylesheets against `host`'s subtree.
 * Deferred a task so the caller can insert the host and dev styles can load;
 * dropped if the host never reaches the document.
 */
export function warnOpaqueSelectors(host: HTMLElement, label: string): void {
  // A server render builds into a document stub with no CSSOM; the global
  // check also keeps the timer out of Node entirely.
  if (typeof document === "undefined" || !isDev() || typeof setTimeout !== "function") return;
  setTimeout(() => {
    if (!host.isConnected || host.children.length === 0) return;
    const doc = host.ownerDocument;
    let sheets: StyleSheetList;
    try {
      sheets = doc.styleSheets;
    } catch {
      return;
    }
    for (const sheet of Array.from(sheets)) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        continue; // cross-origin sheet
      }
      for (const rule of styleRules(rules)) {
        if (!rule.selectorText || !rule.selectorText.includes(">")) continue;
        for (const part of rule.selectorText.split(",")) {
          const selector = part.trim();
          if (!selector.includes(">") || warned.has(`${selector}|${label}`)) continue;
          // A naive split can cut through `:is(...)` or a quoted attribute;
          // the resulting fragment fails to parse and the catch skips it.
          try {
            for (const variant of hostVariants(selector)) {
              const subject = Array.from(doc.querySelectorAll(variant)).find(
                (el) => host.contains(el) && !el.matches(selector),
              );
              if (!subject) continue;
              warned.add(`${selector}|${label}`);
              report(selector, subject, host, variant, label);
              break;
            }
          } catch {
            continue;
          }
        }
      }
    }
  }, 0);
}
