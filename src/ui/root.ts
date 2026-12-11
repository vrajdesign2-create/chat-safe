// One Shadow DOM host for all ChatSafe UI, so claude.ai styles never leak in or out.
import { isDarkMode, onThemeChange } from '../content/adapter';
import { CSS } from './styles';

export interface UiRoot {
  /** The shadow host element in the page. Events from inside the UI are retargeted to it. */
  host: HTMLElement;
  /** Mount point inside the shadow root. */
  container: HTMLElement;
}

let sharedSheet: CSSStyleSheet | null | undefined;

/** One stylesheet object shared by every shadow root (the main UI and each reply's TL;DR). */
function adoptStyles(shadow: ShadowRoot): void {
  if (sharedSheet === undefined) {
    try {
      sharedSheet = new CSSStyleSheet();
      sharedSheet.replaceSync(CSS);
    } catch {
      sharedSheet = null; // constructable stylesheets unavailable
    }
  }
  if (sharedSheet) {
    shadow.adoptedStyleSheets = [sharedSheet];
  } else {
    const style = document.createElement('style');
    style.textContent = CSS;
    shadow.appendChild(style);
  }
}

function build(host: HTMLElement): UiRoot {
  // Closed: page scripts cannot reach into the shadow tree, which later holds saved text.
  const shadow = host.attachShadow({ mode: 'closed' });
  adoptStyles(shadow);

  const container = document.createElement('div');
  container.className = 'cs';
  const applyTheme = (): void => {
    container.dataset.theme = isDarkMode() ? 'dark' : 'light';
  };
  applyTheme();
  onThemeChange(applyTheme);

  shadow.appendChild(container);
  return { host, container };
}

export function createRoot(): UiRoot {
  const host = document.createElement('div');
  host.id = 'chatsafe-root';
  const root = build(host);
  document.documentElement.appendChild(host);
  return root;
}

/** A root that is not attached yet: the caller places it (used for the TL;DR under each reply). */
export function createInlineRoot(): UiRoot {
  const host = document.createElement('div');
  host.style.cssText = 'display:block;margin:4px 0 12px;';
  return build(host);
}

/** Small DOM builder. Text goes in as text nodes, never as HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, string | boolean | undefined> = {},
  ...children: (Node | string | null | undefined)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (key === 'class') el.className = String(value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children) {
    if (child === null || child === undefined) continue;
    el.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return el;
}
