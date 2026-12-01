// Tiny DOM helpers. We build elements and set text with textContent so stored
// or typed text is never treated as HTML (no innerHTML for data).

type Tag = keyof HTMLElementTagNameMap;

interface ElOptions {
  class?: string;
  text?: string;
  lang?: string;
  type?: string;
  attrs?: Record<string, string>;
}

export function el<K extends Tag>(
  tag: K,
  options: ElOptions = {},
  children: (Node | null | undefined)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (options.class) node.className = options.class;
  if (options.text != null) node.textContent = options.text;
  if (options.lang) node.setAttribute("lang", options.lang);
  if (options.type && "type" in node) (node as HTMLInputElement).type = options.type;
  if (options.attrs) {
    for (const [key, value] of Object.entries(options.attrs)) node.setAttribute(key, value);
  }
  for (const child of children) {
    if (child) node.append(child);
  }
  return node;
}

/** Clear a container and mount a single element into it. */
export function mount(container: HTMLElement, child: Node): void {
  container.replaceChildren(child);
}
