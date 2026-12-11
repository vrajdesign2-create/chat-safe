# ChatSafe

A Chrome extension for claude.ai that does three things:

1. **Never loses a message.** Everything you type is saved as you type, exactly as written (line breaks, indentation, pasted code), along with attached files, sent messages and Claude's replies.
2. **Stops accidental sends.** Pressing Enter asks "Send this message?" first. Enter again sends, Esc cancels.
3. **Gives a TL;DR of Claude's replies**, using Chrome's on-device summarizer, an optional Anthropic API key, or a built-in quick extract.

Everything is stored on your computer. There is no telemetry and no cloud sync. The only network call the extension can ever make is the optional Anthropic API summary, and only when you turn that engine on.

## Install

You need Node.js 18 or newer.

```powershell
cd D:\chat-safe
npm install
npm run build
```

Then in Chrome:

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the `dist` folder.
3. Open or refresh any tab on https://claude.ai. You should see a small green button on the right edge of the page. That is the ChatSafe history button.

After you change code, run `npm run build`, click the reload arrow on the ChatSafe card in `chrome://extensions`, and refresh your claude.ai tabs. (`npm run watch` rebuilds on every save.)

### Incognito

ChatSafe is off in Incognito by default. To allow it: `chrome://extensions`, **Details** on ChatSafe, turn on **Allow in Incognito**. Data saved there is stored the same way as in a normal window.

## Using it

| What | How |
| --- | --- |
| Open the history panel | Click the floating button, or press **Alt+Shift+H** |
| Change the shortcut | `chrome://extensions/shortcuts` |
| Move the button | Drag it. The position is remembered |
| Find a message | Search box in the panel. It searches text, TL;DR text, chat titles and file names |
| Recover a half-typed message | Panel, **Drafts** tab, **Restore previous version** |
| Put a saved message back in the composer | **Re-insert** (text and files). **Copy** is always available as a fallback |
| Stop saving in one chat | **Pause saving in this chat** in the panel |
| Settings | ChatSafe card in `chrome://extensions`, **Details**, **Extension options** |

Send guard modes (Settings): **inline** (default, confirm bar), **swap** (Enter makes a new line, Ctrl or Cmd plus Enter sends), **off**.

TL;DR: a "TL;DR" button appears under long replies (800 characters or more by default). The summary walks through the whole reply: 6 to 10 bullets (or a 5 to 8 sentence paragraph if you pick that format in Settings), plus action items when there are any. The result is saved with the reply, so it is searchable and does not need to be generated again.

### Where TL;DR text comes from

In `auto` mode the order is: Anthropic API (only if you saved a key), then Chrome's on-device summarizer, then a quick extract of headings and first sentences (labelled "Quick extract"). The card always says which one produced the summary. Reply text is sent off your computer only when the Anthropic engine is the one in use.

The Anthropic key is stored in `chrome.storage.local` **unencrypted** on this machine. Use a key with a low spend limit.

### Backup

Settings has **Export** (JSON, with an option to include attachment files as base64) and **Import** (merges into what you have, newer copy wins, identical messages are not added twice). Import files above 400 MB are refused, so export without files if yours is large.

## Developing

```powershell
npm run typecheck   # strict TypeScript
npm test            # unit tests (Node's built-in test runner)
npm run harness     # fake claude.ai page at http://127.0.0.1:8766/ running the real dist/content.js
```

The harness (`test/harness`) mocks the Chrome extension APIs and routes database calls into the real code, so you can try typing, Enter, attachments, replies and the panel without claude.ai. It cannot tell you whether the selectors match the real site.

Layout:

- `src/content/adapter.ts`: the **only** file that knows claude.ai's page structure.
- `src/content/*`: draft capture, send guard, reply capture, TL;DR.
- `src/background/`: service worker (owns the database, alarms, Anthropic call, shortcut).
- `src/ui/`: panel, confirm bar, indicator, TL;DR card. All inside a closed Shadow DOM.
- `src/options/`: settings page.
- `src/shared/`: database, settings, search, export/import, summarizing logic.

## If claude.ai changes and something stops working

claude.ai's markup is not a public API, so selectors can break. All of them live at the top of [`src/content/adapter.ts`](src/content/adapter.ts). They were written from knowledge of the site and were **not** checked against the live page, so expect to adjust a few on first use.

1. Open claude.ai, press F12, and look at the Console. Filter by `[ChatSafe]`.
2. The `[ChatSafe] ready` line includes an `adapter` object: `composer`, `sendButton`, `fileInputs`, `replies`. A `false` or `0` shows what was not found. Lines starting `[ChatSafe] adapter: could not find ...` name the missing piece.
3. Right-click the thing in the page, choose **Inspect**, and find a stable attribute (`data-testid`, `aria-label`, `role`) rather than a generated class name.
4. Add that selector at the **start** of the matching list in `adapter.ts` and rebuild:

| Symptom | List to edit |
| --- | --- |
| Nothing is saved while typing | `COMPOSER_SELECTORS` |
| Enter is not intercepted, or confirming does not send | `COMPOSER_SELECTORS`, `SEND_BUTTON_SELECTORS` |
| Files are not captured or not shown as chips | `FILE_INPUT_SELECTORS`, `ATTACHMENT_CHIP_SELECTORS` |
| No TL;DR buttons, replies not saved | `REPLY_SELECTORS`, `STREAMING_SELECTORS`, `REPLY_NOISE_SELECTORS` |
| Chat id or title wrong | `getConversation()` |

The extension is built to degrade gracefully. If only Re-insert breaks, saving still works. If reply detection breaks, drafts and the send guard still work. A broken piece logs a warning and the rest keeps running.

Also check the on-device summarizer: if the TL;DR card says "Quick extract" when you expected the on-device model, Chrome's `Summarizer` is probably not available to the extension in your Chrome version or on your hardware (it needs Chrome 138 or newer, a supported desktop OS and enough free disk space). Quick extract keeps working either way.

## Known limitations

- **Selectors are unverified against the live site.** See above. This is the most likely thing to need a first fix.
- **Chrome's Summarizer in extensions is not confirmed.** Chrome's docs say it is available to top-level windows and do not mention extension content scripts. ChatSafe calls it from the content script and falls back to the quick extract (or your API key) when it is missing. If it turns out to be unavailable there, it can be moved to an offscreen document (this needs the `offscreen` permission and a small change). The one-time model download also needs a click, so the first on-device summary starts the download.
- **On-device summaries ask for English output.**
- **Re-insert stores a second copy of the files** with the new draft, so it uses extra storage until cleanup.
- **Two tabs editing the same chat draft at once** can overwrite each other's current text. The earlier text is kept as a version, so nothing is lost, but the live draft shows only the last writer's text.
- **Reference-only and "removed before send" detection depends on the attachment chip selectors.** Files added from Drive, connectors or projects are stored by name only, and the extension cannot always tell them apart from an unreadable local file.
- **Unsent drafts in a brand new chat** are stored under the id `new`. Drafts started on a project page share that id.
- **Paging ties:** the history list pages by last-updated time. If two items share the same millisecond exactly at a page boundary, one could be skipped in "Load more". Search or a date filter will still find it.
- **Very large files:** each attachment is moved as base64 chunks of 3 MiB through extension messaging, so files in the hundreds of megabytes are slow. Files over the size cap are listed by name only.
- **No encryption at rest.** Messages, files and the API key are in Chrome's local storage and IndexedDB, readable by anyone with access to your Chrome profile.
- **Desktop Chrome only.** No other browsers, no claude.ai mobile or desktop apps.

## Privacy

- No telemetry, no analytics, no remote code.
- Host permission is `https://claude.ai/*` only. `https://api.anthropic.com/*` is an optional permission that Chrome asks for when you save an API key.
- To check: open DevTools, Network tab, use claude.ai normally with the Anthropic engine off. ChatSafe makes no requests of its own.
- **Delete all data** in Settings removes every message, file, version and summary.
