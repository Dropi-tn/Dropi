// Plain-DOM helper for the framework-free pages (ADR 0023): the tracking page /t and the
// unsubscribe page /u (#229). Text goes in as text nodes only, never as HTML.

export type Attrs = Record<string, string | boolean | undefined>;
export type Child = Node | string | null | false | undefined;

/** Creates an element with attributes (`class` sets className; `true` sets an empty attribute) and children. */
export function h(tag: string, attrs: Attrs = {}, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
    if (key === "class") el.className = String(value);
    else el.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children) {
    if (child === null || child === false || child === undefined) continue;
    el.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return el;
}
