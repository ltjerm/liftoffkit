import type { Page } from "playwright-core";

/**
 * `page.evaluate` that still works when the page defines its own global `__name`.
 *
 * tsx compiles with esbuild `keepNames`, which rewrites a nested function
 * `const q = (s) => ...` into `const q = __name((s) => ..., "q")`. Playwright
 * sends the callback source into the page, so that free `__name` is resolved
 * there. An init script cannot win: the page's own scripts run afterwards and
 * may replace it. bolt.new's bundle sets `__name` to a no-op that returns
 * undefined, so `q` is not a function.
 *
 * The callback is re-serialized with a local `__name` (the same helper esbuild
 * emits) that shadows the page global. The global itself is left writable, so
 * a page that calls or replaces its own `__name` is unchanged.
 */
export function safeEvaluate<R>(page: Pick<Page, "evaluate">, pageFunction: () => R | Promise<R>): Promise<R>;
export function safeEvaluate<Arg, R>(page: Pick<Page, "evaluate">, pageFunction: (arg: Arg) => R | Promise<R>, arg: Arg): Promise<R>;
export function safeEvaluate<Arg, R>(
  page: Pick<Page, "evaluate">,
  pageFunction: (arg: Arg) => R | Promise<R>,
  arg?: Arg,
): Promise<R> {
  const source = Function.prototype.toString.call(pageFunction);
  // Build the function in this process so Playwright stringifies *this* source
  // (a string passed to page.evaluate is not invoked with the argument).
  // A single plain parameter keeps the "use strict" directive legal; Playwright
  // passes one argument. Strict mode matches the module the callback came from.
  const wrapped = new Function(
    "return ((arg) => {\n" +
      '"use strict";\n' +
      "const __name = (target, value) => Object.defineProperty(target, \"name\", { value, configurable: true });\n" +
      "return (" + source + "\n)(arg);\n" +
    "})",
  )() as (arg: Arg) => R | Promise<R>;
  // bind keeps `this`. The cast steps around Playwright's Unboxed<Arg> parameter.
  // Omitting the argument and passing undefined serialize the same way.
  const run = page.evaluate.bind(page) as (
    pageFunction: (arg: Arg) => R | Promise<R>,
    arg: Arg,
  ) => Promise<R>;
  return run(wrapped, arg as Arg);
}
