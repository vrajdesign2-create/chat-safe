// Styles for everything inside ChatSafe's Shadow DOM. They are applied with a constructable
// stylesheet, which page CSP rules for inline <style> do not block.
//
// Visual language: warm neutrals that sit well next to claude.ai, one violet accent used sparingly
// (focus, the summary sparkle), an ink-colored primary, soft hairline borders instead of heavy
// outlines, and motion only where it explains something (all of it off for reduced-motion users).
export const CSS = `
:host { all: initial; }

.cs {
  --bg: #ffffff;
  --surface: #fbfaf7;
  --sunken: #f1efe9;
  --fg: #1b1a18;
  --muted: #6a675f;
  --faint: #99958a;
  --line: rgba(27, 26, 24, 0.09);
  --line-strong: rgba(27, 26, 24, 0.18);
  --accent: #5b4bdb;
  --accent-soft: rgba(91, 75, 219, 0.1);
  --ink: #1b1a18;
  --ink-fg: #ffffff;
  --draft: #b45309;
  --sent: #0f7b5f;
  --reply: #5b4bdb;
  --danger: #c2352b;
  --danger-soft: rgba(194, 53, 43, 0.1);
  --grad: linear-gradient(135deg, #6d5efc 0%, #a15bff 52%, #ff8a5b 100%);
  --shadow-sm: 0 1px 2px rgba(20, 18, 14, 0.06), 0 2px 8px rgba(20, 18, 14, 0.05);
  --shadow-lg: 0 30px 70px -14px rgba(20, 18, 14, 0.32), 0 0 0 1px var(--line);
  --ease: cubic-bezier(0.2, 0.8, 0.2, 1);
  font: 13px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  letter-spacing: -0.003em;
  color: var(--fg);
  -webkit-font-smoothing: antialiased;
}
.cs[data-theme="dark"] {
  --bg: #242321;
  --surface: #2b2a27;
  --sunken: #1d1c1a;
  --fg: #f3f0e9;
  --muted: #aaa69b;
  --faint: #7d796f;
  --line: rgba(255, 255, 255, 0.09);
  --line-strong: rgba(255, 255, 255, 0.2);
  --accent: #a597ff;
  --accent-soft: rgba(165, 151, 255, 0.14);
  --ink: #f3f0e9;
  --ink-fg: #1b1a18;
  --draft: #f2b46d;
  --sent: #62d1ae;
  --reply: #a597ff;
  --danger: #ff9a92;
  --danger-soft: rgba(255, 154, 146, 0.14);
  --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.3), 0 2px 8px rgba(0, 0, 0, 0.25);
  --shadow-lg: 0 30px 70px -14px rgba(0, 0, 0, 0.7), 0 0 0 1px var(--line);
}

.cs *, .cs *::before, .cs *::after { box-sizing: border-box; }
.cs [hidden] { display: none !important; }
.cs :where(button) { font: inherit; color: inherit; cursor: pointer; letter-spacing: inherit; }
.cs svg { flex: none; }
.spark, .chev, .mark { display: inline-flex; align-items: center; justify-content: center; }
.cs :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

/* ---------- buttons ---------- */
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  padding: 5px 11px; border: 1px solid var(--line-strong); border-radius: 9px;
  background: var(--bg); font-size: 12.5px; font-weight: 500;
}
.btn:hover { background: var(--sunken); }
.btn.danger { color: var(--danger); }
.btn.link { border-color: transparent; background: transparent; color: var(--muted); padding: 2px 0; font-size: 12px; }
.btn.link:hover { color: var(--fg); background: transparent; }
.btn[disabled] { opacity: 0.55; cursor: not-allowed; }
.btn[aria-pressed="true"] { background: var(--sunken); }

.ib {
  display: inline-grid; place-items: center; gap: 4px; grid-auto-flow: column;
  min-width: 30px; height: 30px; padding: 0 7px; border: 0; border-radius: 9px;
  background: transparent; color: var(--muted); font-size: 12px; font-weight: 500;
}
.ib:hover { background: var(--sunken); color: var(--fg); }
.ib[aria-pressed="true"] { color: var(--accent); background: var(--accent-soft); }
.ib.ab { padding: 0 10px 0 8px; }
.ib.danger:hover { color: var(--danger); background: var(--danger-soft); }
.ib.confirm { color: var(--danger); background: var(--danger-soft); font-weight: 600; }
.ib[disabled] { opacity: 0.5; cursor: not-allowed; }
.ib.push { margin-left: auto; }

/* ---------- floating button ---------- */
.fab {
  position: fixed; right: 16px; bottom: 140px;
  width: 44px; height: 44px; padding: 0;
  display: grid; place-items: center;
  border-radius: 50%; border: 0;
  background: var(--ink); color: var(--ink-fg);
  box-shadow: 0 6px 20px rgba(20, 18, 14, 0.28), inset 0 0 0 1px rgba(255, 255, 255, 0.08);
  z-index: 2147483000; touch-action: none; cursor: grab;
}
.fab:active { cursor: grabbing; }
.fab::before {
  content: ""; position: absolute; inset: -3px; border-radius: 50%; z-index: -1;
  background: var(--grad); opacity: 0; filter: blur(7px);
}
.fab:hover::before { opacity: 0.55; }
.fab::after {
  content: ""; position: absolute; inset: 0; border-radius: 50%;
  border: 2px solid var(--sent); opacity: 0; pointer-events: none;
}
.fab.pulse::after { animation: cs-ripple 0.9s var(--ease); }

/* ---------- saved indicator ---------- */
.pill {
  position: fixed; z-index: 2147482999;
  max-width: min(520px, calc(100vw - 24px));
  display: inline-flex; align-items: center; gap: 7px;
  padding: 3px 11px 3px 9px; border-radius: 999px;
  font-size: 11.5px; font-weight: 500; line-height: 1.5;
  color: var(--muted); background: color-mix(in srgb, var(--bg) 88%, transparent); border: 1px solid var(--line);
  backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
  pointer-events: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.pill.error { color: var(--danger); background: var(--danger-soft); border-color: var(--danger); pointer-events: auto; white-space: normal; }
.pill .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--sent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--sent) 22%, transparent); }
.pill.paused .dot { background: var(--draft); box-shadow: 0 0 0 3px color-mix(in srgb, var(--draft) 22%, transparent); }
.pill.error .dot { background: var(--danger); box-shadow: none; }

/* ---------- send confirmation bar ---------- */
.bar {
  position: fixed; z-index: 2147483002;
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px;
  padding: 9px 10px 9px 15px; border-radius: 14px;
  background: var(--ink); color: var(--ink-fg);
  box-shadow: 0 18px 44px -10px rgba(20, 18, 14, 0.5), inset 0 0 0 1px rgba(255, 255, 255, 0.07);
}
.bar-msg { flex: 1 1 auto; font-size: 13px; }
.bar-msg strong { font-weight: 650; margin-right: 4px; }
.bar-count { opacity: 0.62; font-size: 12px; white-space: nowrap; }
.bar-actions { display: flex; gap: 6px; }
.bar kbd {
  display: inline-block; min-width: 20px; padding: 0 6px; text-align: center;
  border-radius: 6px; background: rgba(127, 127, 127, 0.28);
  box-shadow: inset 0 -1.5px 0 rgba(127, 127, 127, 0.35);
  font: 600 11px/18px ui-monospace, "SF Mono", Consolas, monospace;
}
.bar .btn { background: transparent; color: inherit; border-color: rgba(127, 127, 127, 0.45); }
.bar .btn:hover { background: rgba(127, 127, 127, 0.22); }
.bar .bar-send { background: var(--ink-fg); color: var(--ink); border-color: var(--ink-fg); font-weight: 650; }
.bar .bar-send:hover { background: var(--ink-fg); filter: brightness(0.92); }

/* ---------- history panel ---------- */
.panel {
  position: fixed; top: 12px; right: 12px; bottom: 12px; z-index: 2147483001;
  width: min(408px, calc(100vw - 24px));
  display: flex; flex-direction: column; overflow: hidden;
  background: var(--bg); border-radius: 18px; box-shadow: var(--shadow-lg);
}
.panel header { display: flex; align-items: center; gap: 10px; padding: 14px 14px 10px 16px; }
.brand { display: flex; align-items: center; gap: 9px; flex: 1; min-width: 0; }
.mark {
  width: 26px; height: 26px; display: grid; place-items: center; border-radius: 8px;
  background: var(--grad); color: #fff; box-shadow: 0 4px 12px -2px rgba(109, 94, 252, 0.5);
}
.panel h2 { margin: 0; font-size: 15px; font-weight: 650; letter-spacing: -0.015em; }
.state {
  display: inline-flex; align-items: center; gap: 7px; height: 28px; padding: 0 11px 0 9px;
  border: 1px solid var(--line); border-radius: 999px; background: var(--surface);
  font-size: 12px; font-weight: 500; color: var(--muted);
}
.state:hover { border-color: var(--line-strong); color: var(--fg); }
.state .sdot { width: 7px; height: 7px; border-radius: 50%; background: var(--sent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--sent) 22%, transparent); }
.state.off .sdot { background: var(--draft); box-shadow: 0 0 0 3px color-mix(in srgb, var(--draft) 22%, transparent); }
.state[disabled] { opacity: 0.55; cursor: not-allowed; }
.icon-btn {
  width: 30px; height: 30px; padding: 0; display: grid; place-items: center; position: relative;
  border: 0; border-radius: 9px; background: transparent; color: var(--muted);
}
.icon-btn:hover { background: var(--sunken); color: var(--fg); }
.icon-btn[aria-pressed="true"], .icon-btn[aria-expanded="true"] { background: var(--sunken); color: var(--fg); }
.icon-btn .badge { position: absolute; top: 5px; right: 5px; width: 7px; height: 7px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 2px var(--bg); }

/* tabs: a segmented control with a sliding thumb */
.seg { position: relative; display: flex; margin: 0 16px; padding: 3px; border-radius: 12px; background: var(--sunken); }
.seg-thumb { position: absolute; top: 3px; bottom: 3px; left: 0; width: 0; border-radius: 9px; background: var(--bg); box-shadow: var(--shadow-sm); }
.tab {
  position: relative; z-index: 1; flex: 1; padding: 5px 4px; border: 0; border-radius: 9px;
  background: transparent; color: var(--muted); font-size: 12.5px; font-weight: 500;
}
.tab:hover { color: var(--fg); }
.tab[aria-selected="true"] { color: var(--fg); font-weight: 600; }

/* search */
.toolbar { padding: 10px 16px 6px; }
.searchrow { display: flex; align-items: center; gap: 6px; }
.field { position: relative; flex: 1; min-width: 0; color: var(--faint); }
.field svg { position: absolute; left: 11px; top: 50%; transform: translateY(-50%); pointer-events: none; }
.search {
  width: 100%; height: 34px; padding: 0 12px 0 33px; border: 1px solid var(--line); border-radius: 11px;
  background: var(--surface); color: var(--fg); font: inherit; letter-spacing: inherit;
}
.search::placeholder { color: var(--faint); }
.search:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); background: var(--bg); }
.filters { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 8px; padding: 9px; border-radius: 12px; background: var(--sunken); color: var(--muted); font-size: 12px; }
.chipbtn { height: 26px; padding: 0 10px; border: 1px solid var(--line-strong); border-radius: 999px; background: var(--bg); font-size: 12px; font-weight: 500; }
.chipbtn[aria-pressed="true"] { background: var(--ink); color: var(--ink-fg); border-color: var(--ink); }
.dates { display: flex; align-items: center; gap: 6px; }
.date { height: 26px; padding: 0 6px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--bg); color: var(--fg); font: inherit; font-size: 12px; }

/* list */
.list { flex: 1; margin: 0; padding: 2px 12px 14px; overflow-y: auto; list-style: none; scrollbar-width: thin; scrollbar-color: var(--line-strong) transparent; }
.group { position: sticky; top: 0; z-index: 2; margin: 0 -12px; padding: 10px 16px 5px; background: var(--bg); color: var(--faint); font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; }
.empty, .loading { display: grid; justify-items: center; gap: 10px; padding: 44px 24px; text-align: center; color: var(--muted); }
.empty .ico { width: 44px; height: 44px; display: grid; place-items: center; border-radius: 14px; background: var(--sunken); color: var(--faint); }
.empty p { margin: 0; max-width: 270px; }

.item {
  margin: 0 0 8px; padding: 11px 12px 6px; border: 1px solid var(--line); border-radius: 14px;
  background: var(--surface);
}
.item:hover { border-color: var(--line-strong); box-shadow: var(--shadow-sm); }
.meta { display: flex; align-items: center; gap: 7px; margin-bottom: 6px; color: var(--faint); font-size: 11.5px; min-width: 0; }
.chip { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; font-weight: 600; white-space: nowrap; }
.chip::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.chip.draft { color: var(--draft); }
.chip.sent { color: var(--sent); }
.chip.reply { color: var(--reply); }
.chip.pin { color: var(--accent); }
.chip.pin::before { display: none; }
.conv { flex: 1; min-width: 0; color: var(--muted); text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.conv:hover { color: var(--fg); text-decoration: underline; }
.when { margin-left: auto; white-space: nowrap; }
.meta .conv + .when { margin-left: 0; }

.text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; font-size: 13px; line-height: 1.55; }
.text.clamp { display: -webkit-box; -webkit-line-clamp: 5; -webkit-box-orient: vertical; overflow: hidden; }

.actions { display: flex; align-items: center; flex-wrap: wrap; gap: 2px; margin: 8px -4px 0; padding-top: 6px; border-top: 1px solid var(--line); }
.item .btn.link { margin: 4px 0 0; }

.versions { margin: 6px 0 4px; padding: 0; list-style: none; border-radius: 10px; background: var(--sunken); }
.version { padding: 9px 11px; border-bottom: 1px solid var(--line); }
.version:last-child { border-bottom: 0; }
.version .vmeta { color: var(--faint); font-size: 11.5px; }
.version .vtext { margin: 2px 0 6px; white-space: pre-wrap; overflow-wrap: anywhere; }
.version .actions { margin: 0; padding: 0; border: 0; }

.files { margin: 9px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 5px; }
.file { display: flex; align-items: center; gap: 9px; padding: 5px 6px 5px 5px; border: 1px solid var(--line); border-radius: 10px; background: var(--bg); }
.file .thumb { width: 34px; height: 34px; flex: none; border-radius: 7px; object-fit: cover; background: var(--sunken); }
.file .glyph { width: 34px; height: 34px; flex: none; display: grid; place-items: center; border-radius: 7px; background: var(--sunken); color: var(--faint); font-size: 9.5px; font-weight: 700; text-transform: uppercase; }
.file .info { flex: 1; min-width: 0; font-size: 12px; }
.file .fname { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.file .fnote { display: block; color: var(--faint); font-size: 11.5px; }
.file.gone .fname { text-decoration: line-through; color: var(--muted); }
.note { margin: 8px 0 0; padding: 7px 10px; border-radius: 10px; background: var(--danger-soft); color: var(--danger); font-size: 12px; }

.more { margin: 2px 16px 14px; height: 34px; border: 1px solid var(--line-strong); border-radius: 11px; background: var(--bg); font-weight: 500; }
.more:hover { background: var(--sunken); }
.toast {
  position: absolute; left: 50%; bottom: 16px; max-width: calc(100% - 40px);
  transform: translateX(-50%); padding: 8px 14px; border-radius: 999px;
  background: var(--ink); color: var(--ink-fg); font-size: 12.5px; font-weight: 500;
  box-shadow: 0 10px 28px -8px rgba(20, 18, 14, 0.5); pointer-events: none; text-align: center;
}
.toast:empty { display: none; }

/* ---------- TL;DR (under a reply, and saved inside the panel) ---------- */
.tldr { max-width: 100%; }
.tldr-btn {
  display: inline-flex; align-items: center; gap: 7px; height: 30px; padding: 0 13px 0 10px;
  border: 1px solid var(--line-strong); border-radius: 999px; background: var(--bg);
  font-size: 12.5px; font-weight: 600; color: var(--fg); box-shadow: var(--shadow-sm);
}
.tldr-btn .spark { color: var(--accent); }
.tldr-btn:hover { background: var(--surface); border-color: var(--accent); }
.tldr-btn[disabled] { cursor: progress; border-color: var(--accent); }
.tldr-btn .chev { color: var(--faint); margin-left: -2px; }
.tldr-btn[aria-expanded="true"] .chev { transform: rotate(180deg); }

.tldr-card {
  position: relative; overflow: hidden; margin-top: 9px; padding: 15px 17px 12px;
  border: 1px solid var(--line); border-radius: 16px; background: var(--surface); color: var(--fg);
  box-shadow: var(--shadow-sm);
}
.tldr-card::before { content: ""; position: absolute; left: 0; right: 0; top: 0; height: 2px; background: var(--grad); }
.tldr-head { display: flex; align-items: center; gap: 8px; margin-bottom: 9px; color: var(--muted); font-size: 11.5px; }
.tldr-head strong { display: inline-flex; align-items: center; gap: 6px; color: var(--fg); font-size: 12.5px; font-weight: 650; }
.tldr-head .spark { color: var(--accent); }
.src { white-space: nowrap; padding: 1px 8px; border-radius: 999px; background: var(--sunken); color: var(--muted); font-size: 11px; font-weight: 500; }
.tldr-head .grow { flex: 1; }
.tldr-body { font-size: 14px; line-height: 1.62; }
.tldr-body p { margin: 0 0 6px; white-space: pre-wrap; overflow-wrap: anywhere; }
.tldr-body p:last-child { margin-bottom: 0; }
.tldr-body ul { margin: 0 0 8px; padding: 0; list-style: none; }
.tldr-body li { position: relative; margin: 0 0 6px; padding-left: 17px; overflow-wrap: anywhere; }
.tldr-body li::before { content: ""; position: absolute; left: 3px; top: 0.66em; width: 6px; height: 6px; border-radius: 50%; background: var(--grad); }
.tldr-body li strong { font-weight: 650; }
.tldr-body .label { margin: 10px 0 5px; color: var(--muted); font-size: 11px; font-weight: 650; letter-spacing: 0.06em; text-transform: uppercase; }
.tldr-foot { display: flex; align-items: center; gap: 4px; margin-top: 8px; padding-top: 7px; border-top: 1px solid var(--line); color: var(--faint); font-size: 11.5px; }
.tldr-foot .msg { flex: 1; min-width: 0; }
.tldr-error { margin: 0; color: var(--danger); font-size: 12.5px; }
.tldr-progress { display: block; margin-top: 10px; color: var(--muted); font-size: 12px; }
.sk { height: 10px; margin: 0 0 9px; border-radius: 6px; background: var(--sunken); }
.sk:nth-child(1) { width: 92%; } .sk:nth-child(2) { width: 100%; } .sk:nth-child(3) { width: 78%; } .sk:nth-child(4) { width: 88%; }

details.tldr-saved { margin: 9px 0 0; border-radius: 11px; background: var(--accent-soft); }
details.tldr-saved summary { display: flex; align-items: center; gap: 7px; padding: 7px 10px; list-style: none; cursor: pointer; font-size: 12px; font-weight: 600; color: var(--fg); }
details.tldr-saved summary::-webkit-details-marker { display: none; }
details.tldr-saved summary .spark { color: var(--accent); }
details.tldr-saved summary .src { margin-left: auto; background: transparent; }
details.tldr-saved summary .chev { color: var(--faint); }
details.tldr-saved[open] summary .chev { transform: rotate(180deg); }
details.tldr-saved .tldr-body { padding: 0 12px 10px; font-size: 12.5px; }

/* ---------- motion (skipped entirely when the user asks for reduced motion) ---------- */
@keyframes cs-ripple { from { opacity: 0.9; transform: scale(1); } to { opacity: 0; transform: scale(1.7); } }
@keyframes cs-panel-in { from { opacity: 0; transform: translateX(18px) scale(0.985); } to { opacity: 1; transform: none; } }
@keyframes cs-rise { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
@keyframes cs-pop { from { opacity: 0; transform: translateY(8px) scale(0.97); } to { opacity: 1; transform: none; } }
@keyframes cs-shimmer { from { background-position: 120% 0; } to { background-position: -120% 0; } }
@keyframes cs-toast { from { opacity: 0; transform: translate(-50%, 8px); } to { opacity: 1; transform: translate(-50%, 0); } }

@media (prefers-reduced-motion: no-preference) {
  .btn, .ib, .icon-btn, .tab, .chipbtn, .state, .search, .item, .tldr-btn { transition: background-color 0.14s, color 0.14s, border-color 0.14s, box-shadow 0.14s, transform 0.14s; }
  .fab { transition: transform 0.18s var(--ease); }
  .fab::before { transition: opacity 0.25s; }
  .fab:hover { transform: scale(1.07); }
  .fab:active { transform: scale(0.96); }
  .panel:not([hidden]) { animation: cs-panel-in 0.26s var(--ease); }
  .seg-thumb { transition: transform 0.28s var(--ease), width 0.28s var(--ease); }
  .list.enter .item { animation: cs-rise 0.28s var(--ease) both; }
  .bar:not([hidden]) { animation: cs-pop 0.18s var(--ease); }
  .tldr-card.fresh { animation: cs-rise 0.26s var(--ease); }
  .tldr-card.fresh .tldr-body li, .tldr-card.fresh .tldr-body .label { animation: cs-rise 0.34s var(--ease) both; animation-delay: calc(var(--i, 0) * 55ms + 90ms); }
  .sk { background: linear-gradient(90deg, var(--sunken) 30%, var(--line-strong) 50%, var(--sunken) 70%); background-size: 240% 100%; animation: cs-shimmer 1.3s linear infinite; }
  .toast:not(:empty) { animation: cs-toast 0.2s var(--ease); }
  .chev { transition: transform 0.2s var(--ease); }
}

@media (max-width: 480px) {
  .panel { top: 0; right: 0; bottom: 0; width: 100vw; border-radius: 0; }
}
`;
