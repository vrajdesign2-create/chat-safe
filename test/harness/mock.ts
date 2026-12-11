// Test harness only. Mocks the chrome APIs the content script uses and routes database calls
// straight into the real db.ts, so the REAL dist/content.js can run against a fake claude.ai page.
// Messages are JSON round-tripped on purpose, because real extension messaging is JSON.
import * as adapter from '../../src/content/adapter';
import * as dbmod from '../../src/shared/db';
import * as handler from '../../src/background/handler';
import * as exim from '../../src/shared/export-import';
import * as messaging from '../../src/shared/messaging';
import type { Request } from '../../src/shared/messaging';

const store: Record<string, unknown> = {};
const changeListeners: ((changes: Record<string, unknown>, area: string) => void)[] = [];
const messageListeners: ((m: unknown, sender: { id?: string }) => void)[] = [];
const clone = <T,>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

const channel = new BroadcastChannel('chatsafe-mock-storage');
async function applySet(o: Record<string, unknown>): Promise<void> {
  const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
  for (const [k, v] of Object.entries(o)) changes[k] = { oldValue: store[k], newValue: v };
  Object.assign(store, o);
  for (const cb of changeListeners) cb(clone(changes), 'local');
}
channel.onmessage = (e) => void applySet(e.data as Record<string, unknown>);

(globalThis as unknown as { chrome: unknown }).chrome = {
  runtime: {
    id: 'mock',
    // The same request handler the real service worker uses, behind a JSON round trip like real messaging.
    async sendMessage(raw: unknown) {
      return clone(await handler.handleRequest(clone(raw) as Request));
    },
    // Tests push messages (like the keyboard shortcut) through window.__runtimeMessage(msg).
    onMessage: {
      addListener(cb: (m: unknown, sender: { id?: string }) => void) {
        messageListeners.push(cb);
      },
    },
  },
  storage: {
    local: {
      async get(k: string) {
        return k ? { [k]: store[k] } : { ...store };
      },
      async set(o: Record<string, unknown>) {
        // Like Chrome, other tabs of the same extension hear about the change.
        channel.postMessage(clone(o));
        await applySet(o);
      },
    },
    onChanged: {
      addListener(cb: (c: Record<string, unknown>, area: string) => void) {
        changeListeners.push(cb);
      },
    },
  },
};

Object.assign(window, { __runtimeMessage: (m: unknown) => messageListeners.forEach((cb) => cb(m, { id: 'mock' })), __db: dbmod, __adapter: adapter, __handler: handler, __msg: messaging, __exim: exim });
