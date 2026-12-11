# ChatSafe: Chrome extension spec (for Claude Code)

## How to use this file
Put this file in an empty project folder, open Claude Code there, and paste:

> Read SPEC.md fully. Build the extension exactly as specified, in the phases listed at the end. After each phase, tell me how to test it in Chrome (load unpacked) and wait for my OK before the next phase. Where the spec says "verify", check current docs before coding. Do not use em dashes in any text you write for me.

(Rename this file to SPEC.md in the project folder.)

---

## 1. Goal
A Manifest V3 Chrome extension for **claude.ai** that:
1. **Never loses a message.** Continuously saves everything typed in the chat box, exactly as written, including line breaks, pasted code, and attached images/files. Sent messages and Claude's replies are saved too.
2. **Prevents accidental sends.** Pressing Enter asks for confirmation before sending (users often mean Shift+Enter).
3. **Gives a TL;DR of each Claude reply**, using Chrome's on-device summarizer by default, with an optional Anthropic API key for higher quality.

Everything is stored locally. No telemetry, no external calls except the optional Anthropic API call the user explicitly enables.

## 2. Non-goals
- No support for the Claude desktop or mobile apps.
- No other chat sites (claude.ai only). Keep site-specific code isolated in one adapter module so other sites could be added later.
- No cloud sync. Manual JSON export/import only.

## 3. Tech and structure
- Manifest V3. TypeScript, bundled with esbuild (or Vite) into `dist/`. User loads `dist/` via chrome://extensions > Load unpacked.
- Permissions: `storage`, `unlimitedStorage`, `offscreen` (only if needed for the summarizer, see 7). Host permissions: `https://claude.ai/*`. Optional host permission: `https://api.anthropic.com/*` (requested only when the user saves an API key).
- Parts:
  - `content/` content script on `https://claude.ai/*` at `document_idle`.
  - `content/adapter.ts`: the ONLY file that knows claude.ai's DOM (selectors, how to read composer text, how to find the send button, how to detect assistant messages and streaming state). Use resilient selectors (roles, aria-labels, data-testid, structure) with several fallbacks and a clear console warning, prefixed `[ChatSafe]`, when something is not found.
  - `background/service-worker.ts`: API-key summarization, cleanup alarms, messaging.
  - `ui/panel` : in-page history panel rendered in a **Shadow DOM** so claude.ai styles do not leak in or out.
  - `options/`: settings page.
  - `shared/db.ts`: IndexedDB wrapper (use the `idb` library or a small custom wrapper).
- Follow the page's light/dark mode automatically.

## 4. Data model (IndexedDB)
`messages`
- `id` (uuid), `convId` (from URL, or `"new"` for unsent new chats), `convUrl`, `convTitle` (best effort)
- `role`: `"user"` | `"assistant"`
- `status`: `"draft"` | `"sent"` | `"reply"`
- `text` (exact text, line breaks preserved, plain text)
- `versions`: array of `{ text, at }` (drafts only, max 20, see 5.2)
- `attachmentIds`: string[]
- `tldr`: `{ text, source: "chrome" | "anthropic" | "extractive", at } | null`
- `pinned`: boolean
- `createdAt`, `updatedAt`, `contentHash`

`attachments`
- `id`, `messageId`, `name`, `mime`, `size`, `blob`, `createdAt`

Settings live in `chrome.storage.local` (see 9).

## 5. Feature A: Never lose a message

### 5.1 Capturing the draft
- Find the composer (the rich text input). Attach `input` listeners; debounce 400 ms; also flush on `visibilitychange` (hidden), `pagehide`, and before navigation.
- Read text so that paragraph breaks and Shift+Enter line breaks are preserved exactly. Do not trim user whitespace.
- One live draft record per conversation (keyed by `convId`). Do not create a new record per keystroke.
- claude.ai is a single-page app: handle URL changes (History API patching or `navigation` events) and composer re-mounts with a MutationObserver that re-attaches listeners. Keep the observer scoped and cheap.
- Never save empty text unless attachments exist.

### 5.2 Versions (so a half-typed message never overwrites a better one)
- Push a snapshot into `versions` when: 30 seconds have passed since the last snapshot and text changed, OR the text length drops by more than 50% (a big delete), OR the composer is cleared. Max 20 versions per draft, drop oldest first.
- History panel shows "Restore previous version" for a draft.

### 5.3 Sent detection
- When the user confirms a send (see 6) or the composer is cleared right after the send button is triggered, mark the record `status: "sent"` and keep its text and attachments. Start a fresh draft record for the next message.
- If the composer becomes empty without a send (user pressed Delete, Cut, or the page cleared it), keep the last non-empty text as a recoverable draft (do not delete it).

### 5.4 Attachments
- Capture files at the moment they are attached, in the capture phase: `paste` (clipboardData.files), `drop` (dataTransfer.files), and `change` on `input[type=file]` elements. Store the `File` blob in `attachments`, linked to the current draft.
- Files added from Google Drive, connectors, or "add from project" have no local file: store only the file name as a text reference and mark it `"reference only"` in the UI.
- If the user removes an attachment from the composer before sending, keep our copy until retention cleanup (they may have removed it by accident). Mark it as "removed before send".

### 5.5 Re-insert
Order of attempts, with graceful fallback:
1. Put text back into the composer in a way the editor registers (focus, then `document.execCommand('insertText')` or a synthetic `paste` event with a `DataTransfer` containing text/plain). Preserve line breaks.
2. Re-attach files by dispatching a `paste` event with a `DataTransfer` that contains the stored `File`s on the composer. If that fails, set `input.files` on the page's file input and dispatch `change`. If both fail, show "Could not re-attach automatically" with Download buttons for each file.
3. Always offer plain "Copy text" as a guaranteed fallback.

### 5.6 Replies
- Save Claude's replies too (`role: "assistant"`, `status: "reply"`). Detect a reply as complete only when streaming has finished (no stop/streaming indicator for 1 second). Dedupe by `contentHash`. Capture as readable plain text with line breaks and list structure (a simple HTML to markdown conversion is ideal).
- If an assistant message is regenerated or edited, keep the latest and do not create duplicates.

## 6. Feature B: Enter confirmation

Setting `sendGuard` with modes:
- `"inline"` (default): confirm before sending.
- `"swap"`: Enter inserts a new line; Cmd/Ctrl+Enter sends. No confirmation.
- `"off"`.

### Inline mode behaviour
- Listen for `keydown` on the composer in the **capture phase**. If key is Enter AND no Shift/Alt/Ctrl/Meta AND `!event.isComposing` (do not break IME input for Japanese, Chinese, Hindi, etc.), then `preventDefault()` and `stopImmediatePropagation()`.
- Show a small bar attached to the composer: "Send this message?  **Enter** to send, **Esc** to cancel". Focus stays in the composer. The bar shows a character count and, if present, the number of attachments.
- Enter again (within the bar being visible) confirms. Esc cancels. Typing any other character, or clicking elsewhere, dismisses the bar without sending. Auto-dismiss after 10 seconds (configurable).
- To actually send on confirm: click the page's send button (found via the adapter). Fallback: dispatch a synthetic Enter keydown marked with an internal flag so our own listener lets it through. Verify which works reliably.
- Optional settings:
  - `confirmOnSendButton` (default off): also guard clicks on the Send button.
  - `smartConfirm` (default off): only ask when the message looks unfinished, defined as shorter than N characters (default 40) OR not ending in `. ? ! ) " : ;` or a code fence. When off, always ask.
- Never confirm on empty composer.

## 7. Feature C: TL;DR of Claude's replies

### UI
- Inject a small "TL;DR" button under each completed Claude reply (inside Shadow DOM so it does not disturb layout). Click expands a collapsible card with the summary, a Copy button, and a "Regenerate" button.
- Setting `tldrMode`: `"click"` (default) or `"auto"` (auto-generate for replies above `tldrMinChars`, default 800). Short replies never show a button unless the user lowers the threshold.
- Format setting: `"bullets"` (default, key points plus action items if any) or `"short"` (2 to 3 sentences).
- Save each summary on the message record so it appears in the history panel and is searchable.

### Generation, in this order of preference
1. **Chrome built-in Summarizer API** (on-device, free). Verify the current API shape in Chrome docs, expected roughly: `Summarizer.availability()`, `Summarizer.create({ type: 'key-points' | 'tldr', format: 'markdown' | 'plain-text', length: 'short' | 'medium' | 'long', sharedContext, monitor })`, `summarizer.summarize(text)` and `summarizeStreaming`. It needs user activation and may require a one-time model download: show download progress in the card ("Downloading on-device model, 42%"). Verify whether it is exposed in content scripts; if not, run it from an extension page or an offscreen document and message the result back.
2. **Anthropic API** if the user has saved an API key in settings: call from the service worker with `POST https://api.anthropic.com/v1/messages`, headers `x-api-key`, `anthropic-version: 2023-06-01`, `content-type: application/json`, and `anthropic-dangerous-direct-browser-access: true`. Default model `claude-haiku-5-5` (editable in settings, verify the current model name). Short system prompt asking for a faithful summary with key points and any action items, no preamble. Store the key only in `chrome.storage.local` and show a clear warning that it is stored unencrypted on this machine. Add a "Test key" button.
3. **Extractive fallback** if neither is available: headings plus the first sentence of each section, capped at about 120 words. Label it "Quick extract".

A `tldrEngine` setting lets the user force `"auto" | "chrome" | "anthropic" | "extractive"`. In `auto`, prefer the Anthropic API if a key is saved, otherwise Chrome built-in, otherwise extractive.
- Never send reply text anywhere unless the Anthropic engine is active.
- Handle very long replies by chunking and summarizing the summaries.

## 8. History panel
- A small floating button on claude.ai (draggable, position remembered) and a keyboard shortcut (default `Alt+Shift+H`, configurable via `chrome://extensions/shortcuts` through the `commands` API) toggles a side panel.
- Tabs: **All**, **Drafts**, **Sent**, **Replies**, **Pinned**.
- Search box: instant substring search across text, TL;DR, and attachment names. Filters: this conversation, date range.
- Each item shows: time, status chip, conversation title (link back to the chat), first lines of text, image thumbnails, file name chips, TL;DR if present.
- Actions per item: **Copy**, **Re-insert**, **Restore previous version** (drafts), **Download attachments**, **Pin**, **Delete**, **Pause saving for this conversation**.
- Items load in pages of 50 (virtualized or paginated) so a large history stays fast.
- Empty states and a small "Saved just now" indicator near the composer so the user can trust that saving is working.

## 9. Settings (options page)
- Send guard mode, confirm timeout, confirm on Send button, smart confirm and threshold.
- TL;DR mode, engine, format, min length, API key, model.
- Retention: keep text forever (default) with option to prune after N days; attachments: keep for N days (default 30) AND a max total size (default 500 MB). Pinned items are exempt. Cleanup runs on a daily `chrome.alarms` alarm and when the cap is exceeded. Show current storage usage.
- Privacy: "Pause saving", "Do not save in Incognito" (default: extension is not enabled in Incognito; mention how to allow), per-conversation exclude list, "Delete all data".
- Export: JSON file with all messages (attachments as base64, optional toggle). Import: merge, dedupe by id/hash.

## 10. Edge cases to handle
- Page navigation and refresh mid-typing (draft must survive).
- Multiple tabs open on claude.ai (use `BroadcastChannel` or storage events so panels stay in sync; avoid duplicate records).
- Composer unmount/remount, new chat vs existing chat, Projects pages.
- IME composition (never intercept Enter while composing).
- Extremely long pasted text (store it fully, truncate only in previews).
- Storage errors or quota: show a visible, non-blocking warning, never fail silently.
- claude.ai DOM changes: adapter logs which selector failed; the extension degrades gracefully (for example, saving still works even if Re-insert does not).
- Performance: no heavy work on every keystroke; MutationObservers scoped to the chat container; idle-time work for summaries and cleanup.
- Accessibility: all UI keyboard reachable, ARIA labels, sufficient contrast, respects `prefers-reduced-motion`.

## 11. Acceptance criteria
1. Type a multi-line message with Shift+Enter, reload the page: the text is in History as a draft, exact, including line breaks.
2. Paste a screenshot and a PDF, send the message: both appear in History with a thumbnail and file chip, and can be downloaded.
3. Press Enter on a half-written message: nothing is sent, the confirm bar shows, Esc cancels and the text is untouched.
4. Press Enter, then Enter again: the message sends and is marked `sent`.
5. Typing Japanese or Hindi with an IME: Enter to pick a candidate does not trigger the confirm bar.
6. Clear the composer by accident (select all, delete): the previous text is recoverable via "Restore previous version".
7. Re-insert on a saved message restores text and re-attaches at least images; if file re-attach fails, the user sees a clear fallback with downloads.
8. A long Claude reply shows a TL;DR button; clicking it produces a summary via Chrome's on-device model (with download progress the first time) or the configured fallback.
9. History search finds a message by a word in its TL;DR.
10. With attachments over the size cap, the oldest unpinned attachments are removed first and the user is informed in settings.
11. No network requests are made unless the Anthropic engine is enabled (verify in DevTools Network tab).

## 12. Build phases
1. **Scaffold and storage.** Manifest, esbuild setup, IndexedDB layer, settings, adapter stub, options page shell.
2. **Draft saving and versions.** Composer capture, debounce, flush, SPA handling, sent detection. Minimal History panel (list, copy, delete).
3. **Send guard.** Inline confirm, swap mode, IME safety, settings.
4. **Attachments.** Capture, storage, thumbnails, download, re-insert with fallbacks, cleanup and caps.
5. **Replies and TL;DR.** Reply capture, TL;DR button and card, Chrome summarizer, extractive fallback, Anthropic engine.
6. **Panel polish.** Search, filters, tabs, pinning, export/import, multi-tab sync, shortcuts.
7. **Hardening.** Edge cases from section 10, acceptance tests from section 11, short README with install steps, known limitations, and how to fix selectors in `adapter.ts` if claude.ai changes.

Keep each phase small and testable. Ask me before adding any dependency beyond esbuild/Vite, TypeScript, and `idb`.
