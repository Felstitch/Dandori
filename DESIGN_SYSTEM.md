# Dandori design system

This document describes the interface system of Dandori: the tokens, components and rules that every screen is built from. It is the reference for anyone, human or agent, who adds or changes interface code.

- Tokens live in [`public/tokens.css`](public/tokens.css). It is the single source of truth for colour, type, spacing, radii, motion and appearance preferences.
- Components live in [`public/style.css`](public/style.css). They use only tokens.
- Icons come from [`public/icons.js`](public/icons.js) (generated). The mark and 段取り come from [`public/brand.js`](public/brand.js) (generated).

If this document and the CSS disagree, the CSS is what ships. Fix whichever one is wrong in the same change (see [Kaizen](#kaizen-how-this-document-evolves)).

---

## 1. Philosophy

Dandori is a control room for many Claude Code agents. People keep it open for hours, glance at it between other work, and need to spot the one agent that needs them. The interface should read like precision equipment: industrial instrumentation, professional camera bodies, high-end audio gear, a control room, an engineering workstation. Dark materials, exact alignment, quiet labels, one restrained accent.

The principles below are applied in the structure of the interface, not as decoration. There is no Japanese imagery in the UI.

| Principle | What it means here |
|---|---|
| **Kanso** 簡素, simplicity | Each screen does one job. Remove a control before adding one. No ornament. |
| **Ma** 間, deliberate space | Space separates groups; it is never filler. Spacing comes from the 4px scale, and dense data stays dense. |
| **Shibui** 渋い, restraint | Muted materials, one accent, quiet type. Colour is spent only where attention is needed. |
| **Seiri** 整理, sort | Show what matters now; move the rest behind a tab, a disclosure or the command palette. |
| **Seiton** 整頓, set in order | Everything has a fixed place: the sidebar index, the top bar, the page head, the same panel layouts everywhere. Lists keep a stable order so items do not jump. |
| **Seisō** 清掃, clean | No stale states, no dead controls, no leftover debug UI. Empty states say what to do next. |
| **Seiketsu** 清潔, standardise | One token set, one component set, one icon set. New screens reuse existing classes. |
| **Shitsuke** 躾, discipline | The rules in this document are followed in every change, and the document is kept current. |
| **Kaizen** 改善, continuous improvement | Small, frequent improvements. Each one leaves the system a little more consistent. |
| **Monozukuri** ものづくり, craftsmanship | Pixel alignment, tabular numerals, correct truncation, honest states, keyboard access. Details are the product. |

Two further rules come from the product itself:

- **Never invent telemetry.** If a value is unknown, show `—` or say "unknown". Do not fake progress, estimates or activity.
- **Optional features stay out of the way.** IDE mode (the Workspace view) and project Lead agents are switchable. When they are off, nothing of them shows: no nav item, no badge, no empty panel. The IDE badge in the top bar (`.idebadge`) and the Workspace nav item (`#navWorkspace`) are `hidden` unless IDE mode is on.

---

## 2. Colour

### 2.1 Palette

Surfaces are layered by luminance: deeper is darker. Never use shadows or gradients to separate layers; use the next surface step and a 1px border.

| Token | Name | Kanji | Hex | Use |
|---|---|---|---|---|
| `--bg-recessed` | Shikkoku | 漆黒 | `#0B0C0B` | Wells: terminals, inputs, code blocks, the current-action line, gauge tracks |
| `--bg-primary` | Sumi | 墨 | `#101210` | Application background (`html`, `body`, `#view`) |
| `--bg-secondary` | Kurogane | 黒鉄 | `#191C18` | Sidebar, top bar, panels, kanban columns, agent panels, modals |
| `--bg-surface` | Tetsu | 鉄 | `#242923` | Raised and interactive surfaces: buttons, tags, task cards, toasts |
| `--bg-hover` | | | `#2D332C` | Hover on rows, buttons and nav items |
| `--bg-selected` | | | `#30372F` | Selected nav item, `.btn.on`, palette selection |
| `--border-subtle` | | | `#2B302A` | Dividers inside and between panels |
| `--border-default` | Hagane | 鋼 | `#3E453C` | Control borders, modal edge, table header rule (lifted from `#30342F` for readability) |
| `--border-strong` | | | `#5A6257` | Hover borders, switch outline |
| `--text-primary` | Kinari | 生成り | `#ECECE3` | Primary text, values, headings |
| `--text-secondary` | Nezumi | 鼠 | `#B4BAAE` | Secondary text, descriptions, inactive nav. Also instructions and field help: anything the user needs to read |
| `--text-tertiary` | | | `#959C90` | Metadata: section labels, timestamps, ids. Incidental only, never instructions. Passes AA on every surface except selected, where components lift it |
| `--text-disabled` | | | `#666D63` | Disabled text only |
| `--border-control` | | | `#737B6F` | The edge of a field, switch or checkbox: 3:1 or better on the surfaces fields sit on |
| `--focus-ring` | | | `#EE8F7B` | Keyboard focus outline (2px, offset 1px) on every interactive element |
| `--status-error-fill` / `-hover` | | | `#A33F3D` | Fill of `.btn.destroy` only |
| `--accent-primary` | Shu | 朱 | `#BD503B` | Primary button fill, active nav bar, active tab rule, focus border, the mark |
| `--accent-hover` | | | `#D1654F` | Hover of accent fills; focus outline |
| `--accent-pressed` | | | `#A74330` | Pressed accent fill |
| `--accent-text` | | | `#EE8F7B` | Vermilion used as small text on dark (meets AA) |
| `--on-accent` | | | `#FFF6F1` | Text on accent fills |

**Vermilion budget.** Shu should cover roughly 5% of visible UI: one primary button per view, the active nav bar, the active tab underline, focus, the mark, and the `.pill` counter for items needing the user. If a screen looks red, something is wrong. Use `--accent-text`, not `--accent-primary`, for vermilion text.

**Project identification colours.** Each project has a user-chosen colour. It is passed as the custom property `--c` (or `--pc` on `.tile`) and used for the `.sq` square, the thin `.pbar` progress line, the top rule of an `.apanel`, and similar small marks. Keep these colours exactly as chosen; they are identity, not decoration. Never use them for large fills.

### 2.2 Semantic status colours

All status colours are muted. Bright colour is reserved for things that need attention.

| Token | Hex | Meaning |
|---|---|---|
| `--status-success` | `#7FA58A` | Completed, passing, connected (sage) |
| `--status-working` | `#C2A462` | Executing, in progress (restrained amber) |
| `--status-attention` | `#DBAC52` | Awaiting the user: approval or input (amber-gold, the brightest status) |
| `--status-blocked` | `#C4845B` | Blocked, waiting on a dependency (muted copper) |
| `--status-info` | `#86A0B2` | Reviewing, informational, links (desaturated blue) |
| `--status-verified` | `#7DA3A2` | Tested, independently verified |
| `--status-error` | `#CB5C5A` | Failed (muted red) |
| `--status-idle` | `#7C847B` | Idle, unknown (muted grey) |

### 2.3 Agent states

Every state is shown with a **text label** as well as colour (`.state`/`.badge`, a `.flagrow`, or a tooltip on a dot). Colour alone is never the only signal.

| State | Token | Label | Notes |
|---|---|---|---|
| Idle | `--status-idle` | Idle | Finished its turn, waiting for a prompt |
| Working | `--status-working` | Working | Running a turn. `.led` blinks with a stepped animation (off under reduced motion) |
| Awaiting approval | `--status-attention` | Awaiting approval | A permission request is open. Show a `.flagrow.perm` and a `.permcard`; short flag `APPROVE` |
| Awaiting input | `--status-attention` | Awaiting input | A question or plan approval is open; short flag `INPUT` |
| Blocked | `--status-blocked` | Blocked | Waiting on a dependency or another agent |
| Reviewing | `--status-info` | Reviewing | Under review |
| Completed | `--status-success` | Completed | |
| Failed | `--status-error` | Failed | Always with the error text nearby |
| Asleep | `--status-idle` | Asleep | Idle for more than 24 hours; panel dimmed (`.apanel.asleep`), sorted last |
| Stopped | `--text-disabled` (dot); label text lifted by `.state` | Stopped | Not running; can be resumed |
| Disconnected | `--status-idle` | Disconnected | Lost contact. Always label it; do not show stale data as live |
| Unknown | `--status-idle` | Unknown / `—` | No data. Never guess |

**In background** (info colour, flashing dot like Working): the agent's turn has ended but a background task it started (a build, a test run, a long command) is still running, so it is not idle. Read from the transcript: a tool result "running in background with ID …" or "moved to the background (ID …)" opens a task; a `<task-notification>` with that id and a final status, or "Successfully stopped task", closes it; entries older than 2.5 hours are dropped. Cards say "Running <task>"; the Working filter includes these agents; they are never auto-prodded; "finished" notifications fire when the background task ends.

### 2.4 Board stages

Kanban stages map onto the status scale. Use the stage tokens, not the status tokens, for anything that represents a stage, so the mapping can change in one place.

| Stage | Token | Resolves to |
|---|---|---|
| To do | `--stage-todo` | `--status-idle` |
| In progress | `--stage-in_progress` | `--status-working` |
| Implemented | `--stage-implemented` | `--status-info` |
| Tested | `--stage-tested` | `--status-verified` |
| Validated | `--stage-validated` | `--status-success` |

Task cards carry two flags that override nothing but add a 2px left rule and a text flag line: `.task.blocked` (`--status-blocked`) and `.task.needsyou` (`--status-attention`).

### 2.5 Legacy aliases

`tokens.css` keeps short aliases for older rules: `--bg`, `--panel`, `--panel-2`, `--panel-3`, `--line`, `--line-2`, `--text`, `--muted`, `--faint`, `--accent`, `--busy`, `--idle`, `--warn`, `--err`, `--info`, `--s-<stage>`, `--mono`, `--radius`. **New code uses the full names.** Note that the alias `--idle` resolves to `--status-success` (green), not to `--status-idle`; this is a trap, which is another reason to avoid the aliases.

---

## 3. Typography

| Token | Value |
|---|---|
| `--font-sans` | `"IBM Plex Sans", "Segoe UI", system-ui, -apple-system, sans-serif` |
| `--font-mono` | `"IBM Plex Mono", "Cascadia Code", Consolas, ui-monospace, monospace` |
| `--font-jp` | `"Noto Sans JP", "Yu Gothic UI", "Meiryo", sans-serif` |
| `--lh` | `1.5` |

IBM Plex Sans (400, 500, 600) and IBM Plex Mono (400, 500) are bundled from `@fontsource` and imported at the top of `tokens.css`, so the app looks the same offline.

- **Sans** for all UI text.
- **Mono** for code, terminal output, timestamps, ids, paths, metrics, counts and keyboard keys. Numbers that change or line up use tabular numerals: `.num`, or `font-variant-numeric: tabular-nums`.
- **Japanese** appears only as 段取り in branding, and it is drawn as vector paths from `brand.js`. No Japanese font is shipped or loaded at runtime. `--font-jp` exists only as a fallback.

### Scale

| Role | Token | Size | Weight | Where |
|---|---|---|---|---|
| Page heading | `--fs-page` | 24px (21 / 26; 19px on phone) | 600 | `.head h1` |
| Section heading | `--fs-section` | 16px (15 / 18) | 600 | `h2`, modal `h3`, chat title |
| Panel title | `--fs-panel` | 14.5px (13.5 / 15.5) | 500 | `.apanel .an`, `.prow .nm`, `.empty b` |
| Body | `--fs-body` | 14px (13 / 15) | 400 | Default text, buttons, inputs, tables |
| Navigation | `--fs-nav` | 13.5px (13 / 14) | 400, 500 when selected | Sidebar items |
| Metadata | `--fs-meta` | 12.5px (12 / 13) | 400 | Descriptions, timestamps, hints, small buttons |
| Status label | `--fs-label` | 11px (11 / 11.5) | 500, uppercase, `letter-spacing: .1em` | `.navsec`, `table.t th`, `.kpi .l`, `.state` |
| Counter | `--fs-micro` | 11px (11 / 11.5) | 500 mono | `.pill`, `kbd` |
| Terminal | `--fs-term` | 12.5px | 400 mono | Code blocks, terminal |
| Metric | `--fs-metric` | 26px (23 / 30) | 400 mono, tabular | `.kpi .v` |

Sizes are for Standard density, with (Compact / Comfortable) in brackets.

Rules:

- **Sentence case** everywhere ("New agent", not "New Agent"). Uppercase only for section labels and status labels, which the CSS applies; write the source text in sentence case.
- A page has one `h1` at `--fs-page`. Sections inside it are `h2` at `--fs-section` in sentence case and primary text. Uppercase labels are for status, table headers and the sidebar groups, not for headings.
- A few one-off sizes exist in `style.css` (9.5px micro labels in `.amet`, `.strip .sl`, `.je .jw`; 14px reading text in `.ma` and composers; 18–22px readouts in `.prow .pv`, `.station .sh b`). Do not add more; use a token, or add a token and document it here.

---

## 4. Spacing

The unit is **4px** (`--space-unit`).

| Token | Value |
|---|---|
| `--s1` | 4px |
| `--s2` | 8px |
| `--s3` | 12px |
| `--s4` | 16px |
| `--s5` | 20px |
| `--s6` | 24px |
| `--s8` | 32px |

| Size token | Value | Use |
|---|---|---|
| `--control-h` | 30px (26 compact) | Buttons, inputs, selects |
| `--control-h-sm` | 24px (22 compact) | `.btn.sm`, controls in strips and drawers |
| `--sidebar-w` | 236px | Sidebar |
| `--sidebar-w-collapsed` | 52px | Collapsed sidebar |
| `--titlebar-h` | 0px | Set by the desktop app if it draws its own title bar |

Odd values such as 5px, 6px and 7px appear in tight components (row padding, gaps between small chips). They are allowed only inside dense components to align text optically; layout spacing uses the tokens.

High information density is the goal. Prefer tighter rows and more visible data over generous padding. Use the 1px-gap grid pattern (`.mongrid`, `.tiles`: `gap: 1px` on a `--border-subtle` background) to divide dense panels without double borders.

---

## 5. Geometry

| Element | Radius | Token |
|---|---|---|
| Primary panels (`.panel`, `.apanel`, `.kpis`, `.kcol`, `.xpanel`, `.plist`, `.attn`) | 0 | `--radius-none` |
| Nav selection | 0 (2px accent bar on the left) | `--radius-none` |
| Progress bars and gauges | 0 | `--radius-none` |
| Status labels, tags, pills, kbd, switches | 2px | `--radius-small` |
| Small squares and LEDs (`.sq`, `.led`) | 1px | literal |
| Buttons, inputs, cards (`.task`), menus, composers | 4px | `--radius-medium` |
| Modals and the command palette | 6px | `--radius-large` |

- **Borders are 1px.** 2px is used only as an indicator: the nav selection bar, the active tab underline, kanban column top rule, task flag rule, agent panel top rule, `.note`/`.permcard` left rule.
- **Shadows** only for floating layers that sit over content: `#modal .box`, `#palette .pbox`, the phone nav drawer. Nothing else casts a shadow.
- No circles for status. Dots and LEDs are small squares with a 1px radius.

---

## 6. Iconography

- **Lucide only** (ISC licence), outlined, `stroke-width="1.75"`, colour inherited from text (`currentColor`).
- Sizes: **16px** in navigation, **14–16px** in actions and buttons, 12px inline with metadata.
- Every icon-only control has a `title` (tooltip) and, where it is a button without text, an `aria-label`. Icons rendered by `ic()` are `aria-hidden="true"`.
- **No emoji** and no Unicode pictographs as icons (✉, ⏻, ✓, ✕, ＋, ✦ and similar). Use the Lucide equivalent: `mail`, `power`, `check`, `x`, `plus`.

### Using an icon

```js
ic('bot')              // 16px
ic('play', 14)         // 14px action
ic('chevron-down', 12, 'chev')  // extra class
```

`ic(name, size = 16, cls = '')` returns an inline `<svg class="ic ...">`. An unknown name returns an empty string, so check the list if an icon does not appear.

### Adding an icon

1. Find the name on [lucide.dev](https://lucide.dev).
2. Add it to the `NAMES` array in `scripts/build-icons.js`.
3. Run `node scripts/build-icons.js`. This rewrites `public/icons.js` from `node_modules/lucide-static`. It prints `missing icon <name>` if the name is wrong.
4. Never edit `public/icons.js` by hand, and never paste raw SVG into components.

---

## 7. Branding

| Item | Rule |
|---|---|
| Formal name | **Dandori** (in prose, the window title, the installer) |
| Wordmark | lowercase **dandori**, IBM Plex Sans 500, 15px, `letter-spacing: .02em` (`.brand .wm`) |
| Mark | Geometric kanban mark in vermilion, `BRAND.mark(size, color)` |
| Kanji | 段取り, `BRAND.kanji(height, color)`, only on About, splash and branding surfaces |
| Licence | AGPL-3.0-only |

### The mark

Three kanban columns of square cards on a 24×24 grid, stepping down from left to right: three cards, then two, then one. It reads as work flowing towards done. Each card is 5.5×5.5 with 1.75 gaps, starting at 2,2:

```
column x = 2      cards at y = 2, 9.25, 16.5
column x = 9.25   cards at y = 2, 9.25
column x = 16.5   card  at y = 2
```

- Fill is `var(--accent-primary)` by default. On light or unusual backgrounds pass another token, never a raw hex.
- Sizes used: 18px in the sidebar brand, 16px collapsed. Do not stretch, rotate, outline, add effects, or round the squares.
- Keep clear space of at least one card width (5.5 units) around the mark.

### 段取り

The three glyphs are extracted from Noto Sans JP 500 (SIL OFL 1.1) by `scripts/build-brand.js` and written as one SVG path. It has `role="img"` and `aria-label="段取り"`. Use it only on the About section of Settings, a splash screen, or branding assets. Do not use Japanese text anywhere else in the UI.

### Regenerating brand assets

| Command | Output |
|---|---|
| `node scripts/build-brand.js` | `public/brand.js` and `scripts/mark.svg` |
| `npx electron scripts/make-icon.js` | `electron/icon.png` (512px tile: `#161816` rounded square, `#30342F` edge, vermilion mark) and `electron/tray.png` (64px bare mark) |
| `npx electron scripts/make-pwa-icons.js` | `public/icons/icon-192.png`, `icon-512.png`, `apple-touch-icon.png` from `electron/icon.png` |

`npm run icons` runs the last two in order. The icon scripts contain raw hex values because they render outside the app, where CSS variables are not available; those values must match the tokens (`--bg-secondary`, `--border-default`, `--accent-primary`). Change both together. Never edit `public/brand.js` by hand.

---

## 8. Motion

| Token | Duration | Use |
|---|---|---|
| `--dur-hover` | 80ms | Hover colour and border changes |
| `--dur-press` | 70ms | Button press (`translateY(.5px)`) |
| `--dur-menu` | 120ms | Dropdowns, modal and palette fade, toast |
| `--dur-panel` | 150ms | Sidebar collapse, switch thumb, disclosure chevrons |
| `--dur-page` | 120ms | View change (`pagein`, opacity .4 to 1) |
| `--dur-card` | 150ms | Kanban card movement |
| `--ease` | `cubic-bezier(.2, 0, 0, 1)` | All transitions |

- Motion is functional: it confirms an action or shows a change of state. No bounce, elastic, overshoot, glow or decorative loops.
- Blinking status indicators (`blink`, working LEDs) use `steps(2, jump-none)`, an on/off step, not a smooth pulse.
- Animate only `opacity`, `transform`, colours and borders. Do not animate layout properties on large areas.
- Never animate while the user is typing, selecting or dragging. The app avoids re-rendering in those cases; keep it that way.

### Reduced motion

All duration tokens become `0ms` when either:

- the system requests it (`@media (prefers-reduced-motion: reduce)`), or
- the user picks it in Settings, which adds `html.reduce-motion`.

Any new animation must use the duration tokens so it follows this. Keyframe animations that loop (for example `blink`) must also be disabled under both conditions; if you add one, add it to the reduced-motion rules.

---

## 9. Accessibility

Requirements for every screen:

1. **Contrast.** Body and small text meet WCAG AA, 4.5:1. Large text (18.66px bold or 24px regular and up) and essential non-text graphics (status marks, focus indicators, control boundaries) meet 3:1.
2. **Never colour alone.** Every status has a text label, an icon, or both. Tooltips alone are not enough for critical states (approval, failed, disconnected).
3. **Keyboard.** Every action is reachable by keyboard. Focus is visible: `:focus-visible` draws a 2px `--focus-ring` outline; fields also change their border. Do not remove it. Custom controls built with `all: unset` must still be `<button>` or `<a>` elements.
4. **Labels.** Icon-only buttons have `title` and `aria-label`. Inputs have a visible `<label>`. The toast is `role="status" aria-live="polite"`.
5. **Reduced motion** as in §8.
6. **Text size.** Do not go below 10.5px for anything that must be read. 9.5px is for short uppercase micro labels only.
7. **Honest states.** Unknown is shown as unknown; loading is shown as loading; disconnected is labelled.

### Contrast table

Computed with the WCAG 2.x relative luminance formula from the hex values in `tokens.css` (default theme). **Bold** marks ratios below 4.5:1.

| Foreground | on recessed `#0B0C0B` | on primary `#101210` | on secondary `#191C18` | on surface `#242923` | on hover `#2D332C` | on selected `#30372F` |
|---|---|---|---|---|---|---|
| `--text-primary` `#ECECE3` | 16.49 | 15.84 | 14.48 | 12.48 | 10.90 | 10.32 |
| `--text-secondary` `#B4BAAE` | 9.87 | 9.48 | 8.66 | 7.47 | 6.52 | 6.17 |
| `--text-tertiary` `#959C90` | 6.94 | 6.66 | 6.09 | 5.25 | 4.59 | **4.34** |
| `--text-disabled` `#666D63` | **3.67** | **3.52** | **3.22** | **2.78** | **2.43** | **2.30** |
| `--accent-text` `#EE8F7B` | 8.26 | 7.93 | 7.25 | 6.25 | 5.46 | 5.17 |
| `--accent-primary` `#BD503B` | **4.08** | **3.92** | **3.58** | **3.09** | **2.70** | **2.55** |
| `--status-success` `#7FA58A` | 7.14 | 6.86 | 6.27 | 5.40 | 4.72 | **4.47** |
| `--status-working` `#C2A462` | 8.19 | 7.87 | 7.19 | 6.20 | 5.42 | 5.13 |
| `--status-attention` `#DBAC52` | 9.36 | 8.99 | 8.22 | 7.08 | 6.19 | 5.86 |
| `--status-blocked` `#C4845B` | 6.34 | 6.09 | 5.57 | 4.80 | **4.19** | **3.97** |
| `--status-info` `#86A0B2` | 7.17 | 6.89 | 6.30 | 5.43 | 4.74 | **4.49** |
| `--status-verified` `#7DA3A2` | 7.12 | 6.84 | 6.25 | 5.39 | 4.71 | **4.46** |
| `--status-error` `#CB5C5A` | 4.87 | 4.68 | **4.27** | **3.68** | **3.22** | **3.05** |
| `--status-error-text` `#E07F7A` | 6.99 | 6.71 | 6.13 | 5.29 | 4.62 | **4.37** |
| `--status-blocked-text` `#D29670` | 7.78 | 7.47 | 6.83 | 5.89 | 5.14 | 4.87 |
| `--status-idle` `#7C847B` | 5.08 | 4.88 | **4.46** | **3.84** | **3.36** | **3.18** |
| `--border-control` `#737B6F` | **4.47** | **4.29** | **3.93** | **3.38** | **2.96** | **2.80** |

| Text on fill | Ratio |
|---|---|
| `--on-accent` on `--accent-primary` | 4.50 (passes, with no margin) |
| `--on-accent` on `--accent-hover` | **3.47** (no longer used for filled controls) |
| `--on-accent` on `--accent-fill-hover` `#B04834` | 5.15 |
| `--on-accent` on `--accent-pressed` | 5.65 |
| `--on-accent` on `accent-low` `#9E4A39` / hover `#B0563F` | 5.64 / 4.64 |
| `--bg-recessed` on `--status-attention` (`.necktag`) | 8.38 |

Graphite theme surfaces give near-identical ratios (text-tertiary is lowest at 4.46 on selected).

Non-text: `--border-default` is 1.90:1 against `--bg-primary` and `--border-strong` is 2.97:1. Fields, switches and checkboxes use `--border-control`, which reaches 3:1 on recessed, primary, secondary and surface backgrounds. Panel and button edges are below 3:1 and rely on the fill step as well.

### Contrast decisions (December 2026)

| Issue found | Resolution |
|---|---|
| Grey text too faint in practice (user testing, Dec 2026) | Secondary raised to `#A5A99F`, tertiary to `#858B81` (originally `#70776F`), borders to `#343932`. Tertiary now passes AA everywhere but hover, where components switch it to secondary. Small type also moved up a step (`--fs-meta` 12px, `--fs-label` 11px, nothing readable below 10.5px). |
| Status labels in idle grey were unreadable | `.state` text mixes its status colour 70% with primary text; the border and tint keep the pure status colour. |
| `--status-error` as small text (3.27–4.46) | Added `--status-error-text` `#D46A66` for text (`.sev.critical`, `.riskflag`, `.btn.danger`, `.live.down`, error output). `--status-error` stays for fills, bars and large metric values. |
| `--status-blocked` on surface (4.45) | Added `--status-blocked-text` `#C4845B` for the blocked flag on task cards. |
| Label on hovered filled buttons (3.47) | Filled controls (`.btn.pri`, `.launch`) darken on hover to `--accent-fill-hover` `#B04834` (5.15). `--accent-hover` remains for borders and graphics. |
| `--accent-primary` as text | Not used for text; `--accent-text` is (7.07). |
| `--status-idle` | Graphic only, always paired with a text label. |
| Borders below 3:1 | Accepted: controls are also distinguished by fill and focus ring; revisit if a control relies on its border alone. |

| D25 pass (22 December 2026) | Canvas, panel, raised and selected surfaces moved further apart; text, status and border colours lifted a step; focus ring 2px in `--accent-text`; progress bars `--bar-h` (4 / 5 / 6px) on a `--track` that differs from the panel. |

The rows above keep the values that applied when each decision was made; the table is current. When a pair changes, recompute it and update both tables in the same change.

---

### Sidebar: a lead's team

A project lead's team agents (`role: team` with the lead's `leadOf`) are listed under the lead in the sidebar and the agents peek panel (`.navteam`: indented, with a 1px `--border-default` rule, like `.navnest`; a smaller indent inside a project's nested list). They keep the lead's order (needs you, working, then the rest). Pinned team agents stay with the pins, and a team agent whose lead isn't in the same list stays in its normal place.

### Kill switch and the held state

- **Stop everything** (`.killbtn`, `#killBtn` in the top bar, `#mKill` in the phone bar, also in the command palette) is the one control that ends every agent and everything they run. It uses the error colour as an outline with `--status-error-text` text and the `octagon-x` icon, always with its label on desktop. It always asks first, through the danger confirmation, and says what will happen and that conversations are kept.
- While held, `#haltbar` (role `alert`) sits where the budget and offline strips do, tinted with `--status-error`, with the time the switch was pressed and a **Resume** button. It replaces the budget strip while shown (`body.halted`). Resume opens a dialog that can tell the stopped agents what happened; nothing resumes without that explicit step.

### Usage budget

Settings > Usage budget paces each account's weekly limit (`lib/budget.js`, no model involved): by the end of day d of the weekly window an account may have used d × the daily share (default 14.3%, an even seventh) plus a buffer (default 5%), cumulative, never more than 100%. Each weekly limit is paced separately: Antigravity's Gemini and Claude & GPT groups pause independently, and an agent is judged by the group its model belongs to (Claude and GPT models: Claude & GPT; anything else, including no model chosen: Gemini). Over pace, Dandori refuses new turns on that account or group (launches, prods, lead dispatch, resume notes); the user's own sends and launches ask "Go ahead anyway, just this once?". Running agents finish their turn unless *Interrupt running agents* is on (then they get a carry-on note when it lifts). It lifts by itself when a later day covers the usage. Per account: *Bypass until reset*. A master switch turns it off. While any account is paused, `#budgetbar` (attention colour, pause icon) says which and until when, and the attention feed carries it (so notifications fire). Usage is sampled every 5 minutes into `usage-history.jsonl` in the data folder (kept 180 days) for the History charts.

### Plan usage history

History > Plan usage, under the summary metrics, follows the History range. Per account (and per Antigravity group): a column for each day with the share of the weekly limit used that day (info colour, attention colour above the daily pace), a dashed line at the daily pace share, and the last six weeks' peaks as small bars. Each column is a button; the line under the chart gives its exact value (no hover needed). Data comes from the budget's samples, so it starts when sampling began and says so.

### Resume after a usage limit

In a conversation's header (the actions sheet on phones), **Resume after limit** (rotate-ccw icon, pressed state when on) is a per-agent switch. When the agent's account reaches 100% of a 5-hour or weekly limit, or the agent stops with a usage-limit error, Dandori waits until that limit resets and sends it one note to carry on; the status line says "out of usage: resumes when the limit resets" meanwhile. It stays on for next time. Logic: `lib/refill.js` (tested in `test/refill.test.js`).

### Setup: use Dandori on your phone

Setup opens with seven numbered steps for Tailscale and pairing, written for someone who has never used it: install and sign in on the computer, install and sign in on the phone with the same account, turn on phone access, pair with the camera, and optionally add to the home screen. A step shows a tick instead of its number once Dandori can see it is done (Tailscale installed and signed in here, phone access on, a phone paired or on the Tailscale network). The detailed guide with troubleshooting stays in docs/TAILSCALE.md.

### Agent host restarts

Setup > Agent host offers **Restart host** when no Dandori agents are running, and **Restart when idle** otherwise: Dandori waits until no agent is mid-step or waiting on an approval (two checks 5 seconds apart, for up to 2 hours), stops them, restarts the host and sends each a short note to carry on. The page shows who it is waiting for, and the result.

## 10. Appearance preferences

Settings → Appearance stores choices in `localStorage.db_appearance`. An inline script in `index.html` applies them as classes on `<html>` **before first paint**, so there is no flash of the wrong layout. Each class only overrides tokens (or one layout variable); components need no special cases.

| Class | Effect |
|---|---|
| `nav-collapsed` | Sidebar shows icons only (`--sidebar-w-collapsed`); labels, counts, gauges hidden |
| `density-compact` | Smaller type, controls (26/22px), spacing and bars (see §3) |
| `density-comfortable` | Larger type, controls (34/28px), spacing and bars. No density hides content |
| `--sidebar-w` (inline) | Sidebar width dragged by the user, 200 to 420px (`a.sidebar`; 0 = default) |
| `reduce-motion` | All `--dur-*` become 0ms |
| `accent-low` | Dimmer vermilion: `#9E4A39`, hover `#B0563F`, text `#D27A66` |
| `theme-graphite` | Neutral grey surfaces and borders in place of the green-black iron |
| `grid-dense` / `grid-wide` | Agent grid minimum panel width 250px / 420px (default 320px via `--panel-min`) |
| `app-chrome` | Set automatically in Electron; reserves room in the top bar for window controls |

Interface scale (`a.scale`) is applied as `zoom` on `<html>`.

To add a preference: add a key to the `db_appearance` object, apply it in the `index.html` boot script as a class, implement it in `tokens.css` as token overrides, add the control in Settings, and add a row to this table.

---

## 11. Layout

### Shell

```
┌──────────────────────────── #topbar (36px, --bg-secondary) ─────────────────────────┐
│ .crumbs                         .cmdk (command palette)                  .idebadge │
├──────────────┬──────────────────────────────────────────────────────────────────────┤
│ #nav         │ #view  (--bg-primary, padding 20px 24px 32px)                        │
│ .brand       │   .head  h1 + .sub + actions                                         │
│ nav#mainNav  │   content                                                            │
│ .navsec      │                                                                      │
│ nav.projnav  │                                                                      │
│ nav.agentnav │                                                                      │
│ .navfoot     │                                                                      │
└──────────────┴──────────────────────────────────────────────────────────────────────┘
```

- `body` is a two-column grid: sidebar (`auto`) and view (`minmax(0, 1fr)`); rows are the top bar and the view.
- **Top bar** (`#topbar`): breadcrumbs, the command palette trigger, and the IDE badge when IDE mode is on. In the desktop app it doubles as the draggable title bar; interactive children set `-webkit-app-region: no-drag`.
- **Sidebar** (`#nav`) is an index, not a menu: main views, then Projects (`.projnav`: identity square, name, count, thin progress line), then Agents (`.agentnav`: LED, name, last activity or a `.pill` when it needs the user). The footer holds usage gauges, the New agent button (`.launch`, the one vermilion fill in the sidebar), connection status (`.live`) and settings.
- Selected nav item: `--bg-selected`, a full-height 3px vermilion bar, and primary text at weight 500. No pill backgrounds.
- **Sidebar tools.** `.navfilter` filters projects and agents (Esc clears, Enter opens the first). Projects: pinned first, then named groups (`meta.group`, set in project settings) as `.navgrp` disclosures, then the rest. Agents: pinned, then running, then **Asleep** and **Stopped** groups that start closed. The button beside "Agents" nests running agents under their projects (`.navnest`). `#navResize` is a focusable separator: drag, arrow keys, Home or double-click to reset. The Usage footer folds on its own and then shows the highest figure. Open groups are kept in `db_navopen`, nesting in `db_navnest`, on this device.
- **LED shapes** repeat the state: solid = active, outline = idle, dash = asleep or stopped. A `shield-alert` icon marks an agent without permission checks. A stopped agent is only ever called Stopped: the host cannot tell a finished agent from a failed one, so the interface does not guess.
- **Breadcrumbs** are links except the last, which is where you are. "Settings" is for all of Dandori; a project's are "Project settings".
- **View** scrolls independently. Each page starts with `.head` (one `h1`, a mono `.sub`, actions on the right).
- Overlays: `#modal` (dialogs), `#drawer` (right side panel, 560px), `#palette` (command palette), `#toast`.

### Responsive layout

Layouts follow the **viewport width**, never device detection. Touch sizing follows the **pointer**, not the width.

| Width | Class | Layout |
|---|---|---|
| < 600px | compact | phone shell, single pane, 12px page padding |
| 600–839px | expanded | phone shell, single pane, 16px page padding |
| 840–1199px | tablet | desktop shell; optional dual pane (IDE) |
| 1200px+ | desktop | full workspace |

In CSS use `@media (max-width: 839.98px)` for the phone shell and `(max-width: 599.98px)` for compact; in JS use `isMobile()` and listen to `MQ_MOBILE`'s `change` event. Crossing 840px (a foldable folding or unfolding) must not reload: `app.js` re-renders in place and keeps the scroll position.

Rules:
- Grid and flex children that hold text get `min-width: 0`; single-column grids use `minmax(0, 1fr)`, not `1fr`.
- No global `overflow-x: hidden` to hide broken layouts. Wide tables scroll inside their panel (`.panel:has(> table.t)`); code and terminals scroll inside their own box.
- Fixed elements respect `env(safe-area-inset-*)`; full-height views use `dvh`.
- `scripts/_qa/mobile.js` screenshots every page in `shots.json` at 320–1440px and lists any element that overflows the viewport. Run it for every interface change.

### Layout profiles

`public/layout.js` puts exactly one profile class on `<html>` from the layout viewport (never the visual viewport, so the keyboard cannot switch it), the pointer, the fold APIs and the device-local override (`localStorage.db_layout`: auto, phone, foldable, tablet, desktop; set on Device info). No user-agent checks. Profiles: `lay-compact` (narrow and tall), `lay-rail` (compact but short for its width: a foldable's outer display, landscape phones), `lay-wide` (600+ wide and tall enough for two panes: unfolded portrait), `lay-wide-land` (landscape, 800+, touch: unfolded landscape), `lay-desktop`. Derived: `shell-phone` (every profile but desktop) and `shell-rail` (rail and wide-land), plus `seg-h2`/`seg-v2`/`posture-*` when reported. Test cases for the Duo matrix: `test/layout.test.js`. In CSS write phone-shell rules as `html.shell-phone …` (not width media queries); in JS use `isMobile()`, `LAYOUT.current` and `LAYOUT.on(fn)`.

### Edge rail

In rail profiles the bottom tabs become a vertical rail on the right edge (`--rail-w` 52px plus the safe area; left edge as a preference, `html.rail-left`). Top group: Back (not on top-level pages), the agents panel button with its count (panel-right-open icon; the robot is reserved for the Agents section), Assistant, New agent, the offline marker. Bottom group: Overview, Agents, Projects, History, More as icons with badges and a 2px vermilion bar on the selected one. The top bar is hidden in rail profiles. When the device reserves a column on the rail's edge (a right safe-area inset of 40px or more, as on the iPhone Duo's outer display, whose clock and signal sit in a right-hand strip), the rail moves into that column (`html.rail-inset`), starting `--rail-top` (156px) down to clear the status items, and the content keeps the width the rail used to take. While typing the rail follows the visible area and keeps Back, agents, Overview and Agents; under 420px tall it drops Assistant and New agent.

### Phone shell (below 840px)

- **Top bar** `#mbar` (52px plus safe area): Back (`#mBack`, hidden on the five top-level pages), the title (the wordmark on top-level pages, otherwise the page, project or agent name), an offline marker `#mConn` when the server can't be reached, Assistant, and New agent.
- **Bottom tabs** `#tabbar` (58px plus safe area): Overview, Agents, Projects, History, More. Each tab remembers where it was left (page and scroll); tapping the current tab goes to its top level, or scrolls to the top if already there. Badges: attention count on Overview, agents awaiting you on Agents, `!` on More when Integrations needs attention. The selected tab has a 2px vermilion top rule and primary text.
- **Back** goes up within the current tab (each tab keeps its own trail); the system back gesture follows browser history.
- **Full-screen tasks** (a conversation, the IDE) set `body.immersive`, which hides the tabs.
- The sidebar is not used; **More** (`#/more`) lists what it offered: Assistant, Pipeline, Workspace (IDE mode only), plan usage, Settings, Setup. **Projects** (`#/projects`) lists projects.
- Page headers (`.head`): the title takes the full width; actions wrap below it. Secondary actions carry `.sec` and move into a **More actions** sheet (`moreBtn(title)` adds the button). The primary action stays visible.
- Type scales up: body 15px, page heading 24px, section labels with less letter spacing. Inputs are 16px so iOS does not zoom.
- Modals are full screen; `.form .two`, `.split`, `.ov2` collapse to one column; `.kpis` becomes two columns; the kanban scrolls one column (84vw) at a time.

### Pinned agents

Any agent can be pinned to a fixed place at the top of the sidebar's agent list (and the agents panel), in the order pinned, regardless of state; a thin divider separates them from the rest, which keep sorting by what needs you. Each row has a pin toggle (shown on hover, always shown in the accent colour when pinned; Enter and Space work on it); on phones, pin and unpin from a conversation's actions menu. Pins are stored on the PC (session notes), so every device sees the same order.

### Agents peek (phones)

A tab on the right edge (`#peekBtn`, a dedicated button in the edge rail in rail profiles, 30px wide, bot icon plus the number of agents working, or needing you in the attention colour) opens `#peek`: a panel sliding in from the right with the same agent list as the desktop sidebar (state light, name, LEAD flag, time, APPROVE/INPUT flags) and a link to all agents. Tapping an agent opens its conversation; Back or the backdrop closes the panel. The tab hides while typing, in sheets and dialogs.

### Composing on phones

While the conversation's message box has focus (`body.composing`), the header, status line, plan, suggestions and notes are hidden so the history and the box fit above the software keyboard; they return when it closes. `--mbarvis` reserves only the part of the top bar that is still on screen.

### Touch

With a coarse pointer or below 840px: `--control-h` is 44px, `--control-h-sm` 36px, icon buttons at least 40px, checkboxes 20px. Keyboard shortcut hints (`kbd`, `.kbdhint`) are shown only with `(hover: hover)` and a fine pointer; mark any new hint text `.kbdhint`.

### Workspace (IDE mode) by width

`public/workspace.js` sets a width class on `.ws` from the viewport width (the same breakpoints as the shell) and switches it live when the width changes, so folding or unfolding a phone keeps open files, cursors, terminals and the search. The desktop layout (1200px and up) is unchanged; the persisted panel layout is the desktop one and the narrower classes never overwrite it.

| Class | Width | Layout |
|---|---|---|
| (none) | 1200+ | Explorer, editor groups with the bottom panel, agents panel; resizable splitters |
| `.ws.tab` | 840–1199 | Explorer and editor (with the bottom panel). The agents panel opens over the editor from its toggle and starts closed |
| `.ws.cmp` | below 840 | One pane at a time; `data-mp` on `.ws` says which: `files`, `editor`, `terminal`, `agents`, or `search` |

Compact (`.ws.cmp`) rules:

- **Pane switcher** (`.ws-seg`, `.ws-segb`): Files, Editor, Terminal, Agents at the bottom, within thumb reach (56px plus safe area; 44px with icon and label side by side on short screens). Same look as the app's bottom tabs: tertiary text, primary and a 2px vermilion bar when selected. `.ws-segn` is a count (live agents, terminals beyond one); `.ws-segdot` marks unsaved changes, with screen-reader text. Switching panes only hides the others: editors, models, terminals and scroll positions stay alive.
- **Top bar**: project switcher, Go to file, then Search in files outside the editor or Undo, Redo and Save (disabled when there is nothing to save) in the editor, then More. More opens a sheet with All commands (the palette), the editor's keyboard-only commands (Find, Replace, Go to line, Send selection to an agent, Compare with HEAD, Close file) and settings (Word wrap, Auto save).
- **Menus become sheets.** Every workspace context menu (file tree, editor tabs, project switcher, More) opens as an app bottom sheet with `.srow` rows; separators are `.ws-msep`. Long-press (480ms, touch or pen) opens the menu of a tree row or tab, standing in for right-click; the click that ends the press is swallowed. Tree rows are not draggable on compact widths; the file menu has **Move to folder…** instead.
- **No split editors**: a second editor group is joined into the first on entry (tabs, cursors and the tab on screen kept); Split and Open to the side are not offered.
- **Editor tabs** are 40px and scroll horizontally without a scrollbar. Only the shown tab (and unsaved ones) show the close button; the rest close from the long-press menu. Monaco drops the minimap, folding, glyph margin and sticky scroll to give the code the width; comparisons render inline.
- **Search and Go to file are full-screen layers** with a back arrow. Each adds a history entry, so the app's Back button and the system back gesture close it. Results are 44px rows.
- **Terminal pane** is the bottom panel at full size (Terminal and Output tabs). Terminal chips scroll on their own; New and Kill stay on screen. A terminal is focused only when tapped, so the software keyboard does not cover it unasked.
- **Keyboard**: the workspace follows `visualViewport`; while the software keyboard is up (`.ws.kb`) the switcher and status line hide.
- **Touch sizes**: tree rows 40px, icon buttons 40px, sheet rows 48px, result rows 44px. Section labels are sentence case without tracking.
- The status line shows branch, line and column, and line endings only, and only in the editor pane.
- Utility classes in `workspace.css`: `.ws-nocmp` (hidden on compact widths), `.ws-cmp-only` (only there), `.ws-edonly` and `.ws-noed` (compact top bar, by pane), `.ws-sx` (status items left out on compact widths), `.ws-sr` (screen-reader only text).
- Word wrap (`prefs.wrap`, off by default) applies at every width; it is in the More menu and the palette (Toggle word wrap).
- Interaction QA: `npx electron scripts/_qa/ide-mobile.js <outdir> <port> <projectId> <file> <search text>` on a sandbox.

---

## 12. Component catalogue

All examples use real classes from `style.css`. Pass dynamic colours through the `--c` custom property set to a token (`style="--c:var(--status-working)"`), never a hex value.

### Page head and section labels

```html
<div class="head">
  <div><h1>Agents</h1><div class="sub">3 working · 1 waiting · 4 idle</div></div>
  <div class="grow"></div>
  <button class="btn pri">${ic('plus', 14)}New agent</button>
</div>
<h2>Recent activity <span class="cnt">12</span><span class="act"><button class="btn sm ghost">View all</button></span></h2>
```

### Buttons

| Class | Use |
|---|---|
| `.btn` | Default action on `--bg-surface` |
| `.btn.pri` | The primary action of a view or dialog. At most one per view |
| `.btn.ghost` | Low-emphasis actions, toolbars, filters |
| `.btn.sm` | 24px height, metadata size |
| `.btn.danger` | Opens a destructive action (red text; always confirms) |
| `.btn.destroy` | The confirm step of something that cannot be undone (filled red). `confirmBox(..., true)` uses it |
| `.btn.warnb` | Interrupts something but can be recovered from: a new connector address, resetting the layout (attention colour) |
| `.btn.on` | Toggled on |
| `[disabled]` / `.btn.disabled` | 55% opacity, no pointer events |
| `.iconbtn` (`.gear`, `.mini`) | 24px icon-only button. Needs `title` and `aria-label`. `.iconbtn.danger` turns red on hover |
| `.seg` | Segmented control: a row of `.btn` inside one border; `.btn.on` marks the choice |

```html
<button class="btn pri">Launch</button>
<button class="btn">Cancel</button>
<button class="btn sm ghost">${ic('refresh-cw', 14)}Refresh</button>
<button class="btn sm danger">${ic('trash-2', 14)}Delete</button>
<button class="iconbtn" title="Shut down" aria-label="Shut down">${ic('power', 14)}</button>
<div class="seg"><button class="btn sm on">Board</button><button class="btn sm">List</button></div>
```

### Fields

Inputs, selects and textareas are styled globally: recessed fill, 1px border, 4px radius, accent border on focus.

```html
<form class="form">
  <label>Name<input></label>
  <div class="two"><label>Project<select>…</select></label><label>Model<select>…</select></label></div>
  <label>Brief<textarea></textarea><span class="hint">Shown to the agent as its first message.</span></label>
  <label class="chk"><input type="checkbox"> Use a separate worktree</label>
  <div class="acts"><button type="button" class="btn left">Cancel</button><button class="btn pri">Start</button></div>
</form>
```

Switch (a styled checkbox; the `<i>` draws track and thumb):

```html
<label class="switch" title="Desktop notifications"><input type="checkbox" checked><i></i></label>
```

Settings rows:

```html
<div class="panel"><div class="srow"><div class="lbl"><b>Desktop notifications</b><div>Windows notifications for agents that need you.</div></div>
  <label class="switch"><input type="checkbox"><i></i></label></div></div>
```

### Surfaces

```html
<div class="panel">…</div>                       <!-- flat, 0 radius, --bg-secondary -->
<div class="grid">…panels…</div>                  <!-- auto-fill, min 340px; .grid.sm min 240px -->
<div class="note">Optional context or a tip.</div> <!-- info rule on the left -->
<div class="empty"><b>No agents running</b>Start one with New agent, or open a session in the Claude app.</div>
```

Empty states name what is missing and the next step. `.empty.small` for inside panels.

### Labels: tags, states, pills

```html
<span class="tag">frontend</span>
<span class="tag c" style="--c:var(--stage-implemented)">Implemented</span>
<span class="state" style="--c:var(--status-working)">Working</span>
<span class="badge" style="--c:var(--status-attention)">Needs approval</span>
<span class="id">T142</span>
<b class="pill">3</b>             <!-- vermilion: items needing the user -->
<b class="pill busy">5</b>        <!-- working count -->
<b class="pill warn">1</b>        <!-- setup warning -->
```

`.state` and `.badge` are the same component: uppercase mono label, 2px radius, tinted border and fill from `--c`. Use them for status, not for decoration. Do not add a badge where plain text works.

### Permission modes and secrets

- Names come from `PERM_MODE` in `app.js`; do not write a mode's raw id in the interface. `permFlag(agent)` returns the `.riskflag` for an agent that runs without permission checks (`permFlag(agent, true)` is the short form for tiles). Show it wherever an agent's state is shown. `.riskbadge` in the top bar counts them and links to Settings → Permissions and security.
- A secret (the connector address) is masked by default. The server's status never contains it; Reveal and Copy fetch it on purpose, it is hidden again after a minute, on leaving the page and when the window is hidden, and it never goes into a toast, log or diagnostics. Say plainly that a revealed secret shows up in screenshots.

### Settings pages

`.setwrap` is `.setnav` (search and categories, a `select` on phones) beside `.settings` (at most 760px wide). Categories are `SET_CATS` in `app.js`, one shown at a time at `#/settings/<id>`. Add a setting as an `srow` in the right entry of `secs` in `viewSettings`; search picks it up by its text.

Project settings keep edits as a draft (`S.projDraft`) with an "Unsaved changes" note, Discard and Save. A field's problem is a `.fielderr` under it plus `aria-invalid`. Removing a project sits in its own `.danger-zone` panel, away from Save, and asks for the project's name.

### Metric strip

Instrument readouts: label, value, context. Values are mono with tabular numerals.

```html
<div class="kpis">
  <div class="kpi"><div class="l">Working</div><div class="v work">3</div><div class="s">1 waiting · 4 idle</div></div>
  <div class="kpi"><div class="l">Open bugs</div><div class="v alert">2</div><div class="s">5 debt items</div></div>
  <div class="kpi"><div class="l">Merge conflicts</div><div class="v">—</div><div class="s">git unavailable</div></div>
</div>
```

Value modifiers: `.v.work`, `.v.attn`, `.v.alert`. Colour a value only when it needs attention; zero is plain.

### Usage gauges

```html
<div class="gauge warning">
  <span>Session</span><span class="gt"><i style="width:72%"></i></span><span class="gv">72%</span>
  <span class="gr">resets in 1 h 40 m</span>
</div>
```

States: default (success fill), `.warning` (attention), `.critical` (error fill and value). Inside Settings use the `.ubig` wrapper for the large variant. If usage is unknown, show `.uerr` text, not an empty bar.

### Multi-account usage meter

`usageMeter({ wide })` renders one row per account from `GET /api/usage/accounts` (refreshed every minute): the account name on the left, then the **5-hour** and **weekly** bars side by side in two columns (thin bar plus percentage; warning and critical colours follow the usage settings). Pay-per-use accounts (OpenRouter) replace the bars with spend: last 5 hours, last week, and total. Unknown values are an em dash; an account with an error or stale figures shows `!` after its name. Every name is a button that opens the exact figures, reset times and any error in a sheet, so nothing depends on hover. Used in the sidebar footer, on Overview and on More; the older single-account gauges remain as a fallback.

### Accounts

Settings > Accounts lists every account (this computer's Claude sign-in first), with provider, folder, whether a key is stored, whether it can run agents, and any usage error. Add opens a form whose fields follow the provider: a folder for Claude and Codex, an API key for OpenRouter (PC only; stored encrypted and never shown again). The New agent dialog shows an Account picker only when more than one account can run agents. Grok and xAI are refused with a plain message.


**Signing in.** Each account row shows its sign-in state from the provider's own tool (signed in, not signed in, key saved, or unknown with the reason), with **Sign in** (primary when not signed in) and **Check**. Sign in opens a PowerShell window on the PC running the provider's sign-in with the account's folder set (`claude auth login`, `codex login`, `agy login`); a browser page opens there. It is not offered from a phone. OpenRouter uses its key instead. Setup > Other providers walks through Codex, Antigravity (with an Install agy button that runs Google's installer in a window), OpenRouter and a second Claude account, with live status.
### Models and effort per provider

Model and effort lists come from the account's provider (`GET /api/accounts/:id/models`, cached 10 minutes); Claude-based accounts fall back to Claude's list, other providers to Default only, and nothing lists a model the provider does not offer. New agent shows **Account** whenever there is more than one, and its Model and Effort lists follow it; Ultracode is for Claude-based accounts only. A running agent's settings (strip and phone sheet) show its account and let you change model and effort; a change is reported only when the server confirms it. Claude model ids read as "Opus 5.5"; other providers' ids are shown as they are. When an account needs a newer agent host, the dialog says so before launching.

### Project lead: accounts and team

The project lead panel (`public/lead.js`, styles embedded there under `.leadp`) is part of the optional Lead feature.

- **Accounts row** (`.leadp .accts`): a `.k` label, one line saying which accounts the lead may start agents on ("any available account", or the chosen labels, plus the default), and a Change button (`sliders-horizontal`). It appears only when more than one account can run agents or the user has made a choice. Chosen accounts that can't run show below it as a `.note.attn` with the reason; if none can run, a `.note.err` says the lead can't start agents. Below 520px of panel width the text wraps under the label instead of truncating, so it reads without hover.
- **Accounts dialog** (`#leadAcc`, also inside the Appoint dialog when more than one account can run agents): a two-way `.seg` (Any available, Chosen accounts), a list of `label.chk` checkboxes (accounts that can't run are disabled with the reason in `.why`), and a Default account select whose options outside the chosen set are disabled. The choice is strict: the lead is refused any other account.
- **Team rows**: under each agent's call-sign, a mono `.pm` line gives provider, model and effort ("OpenAI Codex · gpt-5-codex · high"); unknown values read "default model" or "unknown provider", never a guess. It shows at every width.

### Tabs

```html
<div class="tabs"><a class="on" href="#/p/x">Board <b>24</b></a><a href="#/p/x/git">Git</a><a href="#/p/x/history">History</a></div>
```

### Tables

```html
<table class="t">
  <tr><th>Task</th><th>Stage</th><th>Agent</th></tr>
  <tr class="click"><td><span class="id">T12</span> <b>Retry failed hooks</b></td>
    <td><span class="tag c" style="--c:var(--stage-in_progress)">In progress</span></td><td>agent-3</td></tr>
</table>
```

Severity text: `.sev.critical`, `.sev.high`, `.sev.medium`, `.sev.low`.

### Agent monitoring panel

Each agent in the monitoring grid. Panels sit in `.mongrid` (1px dividers). The 2px top rule carries the project colour via `--c`.

```html
<div class="mongrid">
  <div class="apanel" style="--c:var(--project-color)">
    <div class="ah"><span class="ix">01</span><span class="led"></span>
      <span class="state" style="--c:var(--status-working)">Working</span></div>
    <a class="an" href="#/chat/abc">api-refactor</a>
    <div class="ap">~/src/shop · opus</div>
    <div class="obj"><b>TASK</b>Split the order service into read and write paths</div>
    <div class="now"><span class="tool">Edit</span><span class="det">lib/orders/write.js</span><span class="ago">12s</span></div>
    <div class="amet">
      <div><span>Context</span><b>41%</b><div class="cbar med"><i style="width:41%"></i></div></div>
      <div><span>Turns</span><b>18</b></div><div><span>Cost</span><b>$1.20</b></div><div><span>Files</span><b>6</b></div>
    </div>
    <a class="flagrow perm" href="#/chat/abc"><b>Approval</b><span>Bash: npm test</span>${ic('chevron-right', 14)}</a>
    <div class="afoot"><span>started 14:02</span><span class="acts"><button class="iconbtn" title="Message" aria-label="Message">${ic('mail', 14)}</button></span></div>
  </div>
</div>
```

`--project-color` above stands for the project's identity colour passed in at render time. Modifiers: `.apanel.idle`, `.apanel.asleep` (dimmed), `.apanel.attn` (faint attention tint). `.now` is the current-action line: tool in `--c`, detail truncated, age in tertiary. Context bars: `.cbar` default, `.med`, `.high`. Health chips: `.hchip`, `.hchip.med`, `.hchip.high`, `.hchip.info`. `.flagrow.perm` for a pending approval, `.flagrow.fresh` for informational flags. If a metric is unknown, print `—`.

### Kanban

```html
<div class="kanban">
  <div class="kcol" style="--sc:var(--stage-in_progress)">
    <div class="kh">In progress<span class="n">3 · 6 h</span></div>
    <div class="kcards">
      <div class="task">
        <div class="t">Retry failed hooks</div>
        <div class="meta"><span class="id">T12</span><span class="tag">hooks</span><span class="est">2 h</span></div>
      </div>
      <div class="task blocked"><div class="flagline">Blocked by T9</div><div class="t">Ship installer</div></div>
      <div class="task needsyou"><div class="flagline">Needs you</div><div class="t">Approve schema change</div></div>
    </div>
  </div>
</div>
```

`.kcol.drop` while dragging over; `.dropmark` shows the insertion line; `.task.dragging` dims the dragged card; `.task.flash` and `.task.aflash` briefly mark a moved or agent-updated card. `.board-compact` hides tags and actions.

Lanes scroll on their own (`.kcards`), so one long lane never hides the others. `.kanban.one` shows a single stage as a grid of cards. `.swim` wraps one kanban per group under a `.dischd` header. Lanes show at most 40 cards (6 in a swimlane) and then a "Show more" button.

### Operations views (`public/ops.js`, `public/ops.css`)

Overview, Attention Centre (`#/attention`), validation queue (`#/validation/<project>/<task>`), project overview, board, bugs, pipelines and worktrees.

| Component | Use |
|---|---|
| `a.kpi` | A metric that opens the list behind it. Give it a `title` that says exactly what is counted |
| `.fchips` | Filter chips with counts. The chosen one is `.btn.on` with `aria-pressed`; empty categories are left out |
| `.disc`, `.dischd`, `.discbd` | Disclosure. Its open state is kept across re-renders |
| `.attn.attnl` | Attention items: severity word, text, reason, category, project, age, actions. `.l-high`, `.l-med`, `.l-low`, `.ackd` |
| `.mk`, `.dstep` | Labelled state mark: `.ok` check, `.wait` clock, `.bad` cross, `.run` loader, `.info` arrow, `.na` hollow circle. The words always say what the state is |
| `.vlist`, `.vrow`, `.vdet`, `.vact` | Validation queue, review pane and its sticky actions |
| `.rdy` | A readiness row: label with explanation, bar, figure, scope |
| `.nexts` | The one next step for a project, coloured by `--c` |
| `.reach` | How many tasks ever reached each stage. Never mixed with how many are there now |
| `.cbox`, `.cbox.bad` | A group of conflicts; `.bad` when a base branch is involved |
| `.mrw`, `.kv`, `.dfp` | Compact record row; term and value list; diff text |

```html
<span class="mk ok"><i>${ic('check', 10)}</i>Passed · 4m ago</span>
<span class="mk na"><i></i>No test command</span>
```

**Counting.** A *record* is one underlying fact (one conflicting pair, one tested task). An *item* is what is listed, and may group many records of one kind in one project. The sidebar number is urgent items not acknowledged. Agents waiting for an answer and tasks to validate are always counted apart. Counts come from `lib/attention.js`; do not count again in the page.

**Acknowledge and dismiss.** Acknowledging stops an item counting and moves it to the Acknowledged filter until the problem is gone. A record key must not contain text that counts up (minutes, ages), or the acknowledgement is lost. Dismissing hides it. Neither may be worded as solving it. Waiting agents and tasks to validate cannot be dismissed.

**Evidence.** "Passed" appears only for a test run Dandori made on the current commit. A stage set by an agent is "reported". "No test command", "not run" and "could not run" are separate states and never look like a pass.

**Validation.** One task at a time, from the review pane, on the version that was shown. There is no bulk approval. Validating a task that never reached Tested needs a written reason, which is recorded.

**Scrolling areas** inside a view carry `data-keep="<key>"` so they keep their position when the view is rebuilt.

### Execution panels (tool calls)

```html
<div class="xpanel">
  <div class="xhead">Tools<span class="xs run">running</span></div>
  <div class="tline run"><div class="th"><i></i><b>Bash</b><span>npm test</span><em>4s</em><em class="st">…</em></div></div>
  <div class="tline ok"><div class="th"><i></i><b>Read</b><span>lib/store.js</span><em>0.1s</em><em class="st">ok</em></div>
    <div class="xbody"><div class="tl3">Output</div><pre>…</pre></div></div>
  <div class="tline err"><div class="th"><i></i><b>Edit</b><span>server.js</span><em>0.2s</em><em class="st">failed</em></div></div>
</div>
```

### Conversation: journal entries, composer, control strip, permission card

```html
<div class="strip">
  <span class="sl">Model</span><select>…</select><span class="sep"></span>
  <span class="sl">Permissions</span><select class="danger-mode">…</select>
  <span class="riskflag">${ic('shield-alert', 12)}Bypass on</span>
</div>

<div class="clog">
  <div class="je user"><div class="jm"><span class="jw">YOU</span><span class="jt">14:02</span></div><div class="jb">Run the tests.</div></div>
  <div class="je"><div class="jm"><span class="jw">AGENT</span><span class="jt">14:02</span></div><div class="jb ma"><p>Running them now.</p></div></div>
</div>

<div class="permcard">
  <div class="ph"><b>Run a command</b><span class="id">Bash</span></div>
  <div class="pd">npm test</div>
  <div class="pa"><button class="btn sm pri">Allow</button><button class="btn sm">Deny</button><input class="pmsg" placeholder="Reason (optional)"></div>
</div>

<div class="cin">
  <textarea placeholder="Message the agent"></textarea>
  <div class="cbtns"><span class="lead"><button class="iconbtn" title="Attach image" aria-label="Attach image">${ic('paperclip', 14)}</button></span>
    <span class="hint">Enter to send</span><button class="btn sm pri">${ic('send', 14)}Send</button></div>
</div>
```

`.je.user.pending` marks a message not yet delivered. `.riskflag` is the only red label in the strip; use it for genuinely risky modes (bypassed permissions), with text.

### Conversation behaviour (all widths)

- **Tool runs**: a completed group folds to its header (`N steps · Completed`, chevron); a running group shows its latest three steps; a group with failures stays open showing the failed steps first. Each step expands on its own.
- **Reading earlier messages is never interrupted**: new entries only scroll the log when you are already at the bottom. Away from the bottom, `#cjump` ("Latest", or "N new") sits above the composer.
- **Long histories**: entries older than the last 30 use `content-visibility: auto`; earlier pages load on demand ("Load earlier entries").
- **Sending**: Send is the dominant control; it reads **Queue** while the agent is mid-step (delivered when the step finishes) and **Sending** while a request is in flight, when it is disabled. Each message carries a client id; the server ignores a repeat within 10 minutes, so a retry on a bad connection never sends twice. A failed send puts the text back in the box. Drafts are kept per conversation on the device.
- **Phones**: the conversation is fixed to the visible area and follows `window.visualViewport` (`--vvh`, `--vvtop`), so the composer stays above the software keyboard. Stop moves out of the composer into the header's actions sheet; the expand button opens full-screen composition.

### Voice input

A mic icon button sits just left of Send in every conversation composer. Pressing it opens a recording bar above the buttons: cancel (x), a live waveform (2px bars in the accent text colour, from the microphone level), a timer, the engine name as a small button (tap to swap engines), and done (check). The mic turns vermilion while recording. Text is inserted at the cursor and never sent automatically. Engines, chosen per device in Settings > Voice input (Automatic, Browser speech recognition, Transcribe on this PC): the browser's own recognition shows words live (Safari on iPhone, Chrome, Edge; not available in the desktop app), and "This PC" records 16 kHz mono WAV in the page and has the PC transcribe it with whisper.cpp (MIT licence, downloaded once into the data folder with its model and checked against published SHA-256 checksums; nothing leaves the PC). Recordings stop at ten minutes.

### Command palette

```html
<div id="palette"><div class="pbox">
  <input placeholder="Search or run a command">
  <div class="plist2">
    <div class="pgrp">Agents</div>
    <div class="pi on">${ic('bot')}<span class="pl">api-refactor<em>shop</em></span><span class="pk">Open</span></div>
  </div>
  <div class="pfoot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> run</span><span><kbd>Esc</kbd> close</span></div>
</div></div>
```

Opened from the top bar `.cmdk` or Ctrl+Shift+P. Every new action should also be reachable from the palette.

### Connection and notifications

- **Offline**: when this device can't reach the server, `#mConn` (phone top bar) and `#stale` (a strip under the top bar) say so and from when, and that agents keep running on the PC. A disconnected client is never shown as stopped agents. Polling retries every few seconds and clears both on reconnect.
- **Offline copy**: `public/sw.js` (browsers on https or localhost; not the desktop app) is network first for everything, so an online device always gets current code and data. When the network fails it serves the last copy of the app, `/api/state`, projects, conversations and history, marked with `x-dandori-cache`; the page then shows the stale strip.
- **Notifications outside the desktop app**: Settings > Notifications > *Notifications on this device* (per device). The same categories as the desktop app (needs you, finished, problems) plus agents that stopped with an error. In view: a `#notice` banner with **Open**. In the background: a system notification if the browser allows it. Both open the agent they are about. iPhone needs Dandori added to the Home Screen for system notifications.
- **Text size**: below 840px the type tokens are in `rem` and, on iOS, the root follows Dynamic Type, so larger system text sizes apply. Layouts are checked at 131% text.

### Bottom sheet

`openSheet(title, html)` / `closeSheet()` in `app.js`, rendered into `#sheet`. On phones it rises from the bottom (grab handle, up to 82dvh, safe area padding); on wide screens it is a small centred menu. Contents are ordinary links and `[data-act]` buttons: the sheet closes, then runs them. It adds a history entry, so the back gesture closes it. Rows use `.shrow` (48px, icon plus label; `.danger` gets a divider above). Use it for contextual actions and settings, not for navigation between sections.

### Vertical form

For phones and sheets: `.csform` holds `.ff` fields (label `.fl` above a full-width control, help `.fh` below, read-only values `.fv`), and toggles as `.ft` rows inside a bordered `.fgroup` (checkbox top-aligned with its label, description below). Never put a checkbox beside a long paragraph vertically centred. Changes that restart an agent ask for confirmation first.

### Agent settings on phones

The conversation header is a single line: project, folder and model (the name only on rail layouts, which have no top bar), the role and state tags, More actions, and an icon-only **Configure** whose tooltip carries the settings summary (`.csum`: permissions · effort · read-only · ultracode). Reply suggestions sit in one sideways-scrolling row, and the usage budget strip keeps to one line. **Configure** opens the settings as a vertical form in a sheet: model, permissions, effort, read-only, ultracode, automatic prompting, working directory and extra folders. The wide control strip (`.strip`) is hidden below 840px. Rename, Fresh session and Shut down move into the header's More actions sheet.

### Record views: Directives, Systems, Commits, Activity

Code in `public/records.js`, styles in `public/records.css`. These views use `data-r` (actions, table `RACT`) and `data-rf` (filter fields, `RFIELD`) and redraw with `recRender()`, which keeps focus and scroll; an element with `data-keep` keeps its own scroll position.

- **Filter bar** (`.recbar`): search (`.recq`), selects, dates (`.recd`). On phones the filters sit behind a Filters button (`.recf`).
- **Rows and links**: `.linkl` with `.lrow` for a list of linked items, `.lnkb` for a text button, `.hash` for a commit id that copies on click, `.rech` for a small sentence-case heading.
- **Directives** (`.dirs`): the tree on the left, one document on the right with Document, Requirements, Linked work and Versions. Below 900px one pane shows at a time. Coverage lists requirements and work with nothing linked; it reports links, not quality.
- **System graph** (`.sgwrap`, `.sgraph`): one meaning for arrows at a time, written in the legend. Selecting a system shows what it needs (`--status-info`) and what depends on it (`--status-verified`), each node also says so in words. Blocked links are dashed. The critical path is always labelled estimated.
- **Commits** (`.crow2`): merges and rebased copies are listed, tagged and not counted. The author is the git identity; the agent filter uses the linked task's assignee and says so.
- **Activity** (`.ev`): the timeline shows short titles by category; the audit log has the exact records. Times are in the viewer's time zone.
- **Diff** (`.diffv`): added and removed lines carry a + or - as well as a tint.

### Organisation view and session details

Code in `public/crew.js`.

- **Organisation** (`.orgt`, `.orgtree`, `.onode`): a lead and the agents it started, only from recorded lead and team data. An agent marked as a lead with no team record, and agents without a lead, get their own flat groups. Never infer a relationship from a name.
- **Session details** (`.insp`): docked beside the conversation from 1180px, a bottom sheet below that. Rows are `.ir`; an unknown value is `—` or says why. CPU is measured for all agents together and labelled so.
- **Senders** (`.je.user.from-lead`, `.from-sys`): messages from the lead or from Dandori itself are never labelled as yours. A message not delivered yet is `.pending.queued`, a failed one `.pending.failed` with the reason and a Dismiss button (its text goes back to the composer when that is empty).

### Workspace scope and worktree guard

- `.ws-scope` in the workspace bar names the copy being edited and opens the worktree list (`.ws-wt`), grouped into the main folder, worktrees with a running agent, and the rest.
- A file inside a worktree where an agent is running opens read only, with a banner naming the agent and an Allow editing button (kept until the workspace closes).

### History and analytics

The History page (`viewHistory()` in `app.js`, section "History and analytics" in `style.css`). Rules that apply to any chart added later:

- **One filter row above everything it scopes** (`.hfilters`: range `.seg` with 7 days / 30 days / 90 days / All time, then the project select). Every metric, chart and list below uses the same slice. The heat map is the one exception and says its own span in its label ("last 31 weeks").
- **Metrics first**: a `.kpis` strip (sessions, prompts, commits, estimated cost). Unknown values print `—` with the reason in the sub line ("no git data").
- **Cost is not money paid.** Claude Code's cost record per session is what the work would cost at API prices, so it is labelled "Estimated cost", with coverage ("for 19 of 73 sessions"). Keep it apart from subscription allowance (Plan usage) and from what a pay-per-use provider reports it charged (shown with that account). Money paid is unknown and never shown. A session without a record shows `—`.
- **Days are local days** of the computer Dandori runs on, named in the page head. Use `h.today` and each commit's `day`; `hDay(t)` turns a moment into a day. Never bucket by UTC.
- **Partial data is said first** (`.covw`, above the metrics): missing git data, the commit window, sessions without a cost record, sessions still being re-read.
- **Output and effort** (`.effg`, `lib/efficiency.js`): every figure has a tag, Measured, Estimate or Not known, and a sentence with its sample. A figure without a sound record is `—` with the reason, never zero.
- **Column chart** (`.hchart`): one measure at a time (`.seg` Prompts / Tool calls / Commits), one y axis (`.hy`, top and middle ticks, hairline grid `.hg`), x labels counted back from the newest bin (`.hx`). Bins are days, weeks or months, whichever keeps a column at least 10px wide. Stacks by project with the project's identity colour, at most six named projects and one "Other" series, 2px surface gap between segments, 4px rounded top, columns capped at 24px. A `.legend` names the series when there are two or more.
- **Exact values on tap, not hover.** Each column is a `<button class="hcol">` (one tab stop; arrow keys, Home, End move); the readout under the chart (`.hread`, `aria-live`) shows the value, the other measures and the per-project split. A Table toggle swaps the chart for `table.t` with every bin.
- **Heat map** (`.hheat`): weeks are columns, Monday first; it shows as many weeks as fit the width (up to 53) and redraws when the width changes. Five steps of `--accent-primary` mixed into `--bg-surface` (`.l0`–`.l4`, square-root scale), with a key giving each step's range (`.hkey`). Tap a day for its value (`.hday`).
- **Expandable rows** (`.hprow` with a `.hph` button, `aria-expanded`; details in `.hpd` / `.hdl`): on wide screens every metric is a column with its label; below 840px only the metric being sorted by stays in the row. Sort with a `.seg` (Activity, Spend, Commits, Sessions).
- **Session list** (`.hsess`): chronological, with local-day headers (`.hsday`), a text filter that filters in place, a sort select, and "Group repeated names", which folds sessions sharing a name within a project into one expandable row (`.hsg`) with a count tag. Rows (`.hsr`) are 44px minimum, 52px on phones; long names wrap.

### Other components in `style.css`

`.tiles`/`.tile` (overview agent mini-panels), `.attn` (Needs attention feed, levels `.lv.high/.med/.low`), `.plist`/`.prow` (project list), `.sbar` and `.legend` (stage distribution), `.prog`, `.dtree`/`.dir` (directives), `.sysrow`, `.stations`/`.station`/`.pipe` (pipeline), `.dprow`/`.dstep` (delivery pipeline), `.tl` (activity timeline), `#drawer`, `#toast` (`.on`, `.err`), `.setup .step`, `.pairbox` (phone pairing QR), `.about`, `.assist`/`.acompose`/`.chip` (Assistant), `.av` (agent avatar chip), `kbd`.

---

## 13. Do and don't

| Do | Don't |
|---|---|
| Use tokens: `var(--status-error)` | Write `#c45555`, `red`, `rgb(...)` in a component or in JS |
| Pass colours as `style="--c:var(--token)"` | Set `style="color:#..."` or `background:hsl(...)` |
| Colour SVG with `style="fill:var(--x)"` or `currentColor` | Put hex values in SVG markup |
| Use `ic('name')` for every icon | Use emoji or Unicode symbols as icons |
| Label every status in text | Rely on a coloured dot alone |
| Show `—` or "unknown" when there is no data | Show a zero, a spinner, or an estimate you made up |
| Reuse `.panel`, `.btn`, `.state`, `.tag` | Create a new card style for one screen |
| Keep one `.btn.pri` per view | Make every action vermilion |
| Use `h2` section labels inside a page | Add large headings or hero banners |
| Keep lists in a stable order | Re-sort live lists on every refresh |
| Put rarely used actions in the palette or a menu | Crowd every panel with buttons |
| Write sentence case, plain English | Write Title Case, marketing copy or exclamation marks |
| Hide optional features completely when off | Show disabled IDE or Lead UI to users who did not opt in |

---

## 14. Prohibited patterns

- Glassmorphism, frosted blur, translucency used as decoration
- Neumorphism, embossed or soft-extruded surfaces
- Purple-blue gradients, any decorative gradient
- Neon, cyberpunk, glowing borders, outer glows, coloured shadows
- Very rounded cards (radius above 6px), gratuitous pill shapes
- Oversized headings, hero sections, decorative illustrations, decorative charts
- Unnecessary badges, counters or "new" markers
- Emoji, including in navigation, buttons, toasts and empty states
- Excessive card nesting (a card in a card in a card)
- Random or unassigned colours, including hues generated from ids
- Extraneous Japanese text; cherry blossoms, torii, waves, brush strokes or any cultural motif
- Fake paper, metal, wood or noise textures
- Low-contrast text chosen for looks
- Wasteful whitespace that pushes data below the fold
- Social-media styling (avatars, likes, feeds with reactions) or generic AI-SaaS styling (sparkles, gradient "AI" buttons)
- Animation that slows work down: long transitions, staggered list entrances, bouncing, attention loops on things that do not need attention

---

## 15. How to extend

### Checklist: a new screen or component

1. **Read this document** and look for an existing component that fits. Most new screens are `.head` + `.kpis` + `.panel`/`table.t`/`.grid`.
2. **Use tokens only.** No raw colours, sizes off the scale, or new font families. If a value is truly missing, add a token to `tokens.css` (with a comment), and add it to the right table here.
3. **Put new CSS in `style.css`** in the section it belongs to (base, shell, primitives, views, phone), named after what it is, not how it looks. Optional features may keep their CSS in their own file (for example `workspace.css`), still using only tokens.
4. **Icons** via `ic()`. Add missing ones through `scripts/build-icons.js`.
5. **States.** Design idle, loading, empty, error, unknown and disconnected. Each has text.
6. **Status colour** from §2. Attention colour only for things the user must act on.
7. **Keyboard and labels.** Real buttons and links, visible focus, `title` and `aria-label` on icon-only controls, a palette entry for new actions.
8. **Motion** with the duration tokens only; check with `html.reduce-motion`.
9. **Appearance.** Check with `density-compact`, `nav-collapsed`, `theme-graphite`, `accent-low`, and at every width class with `scripts/_qa/mobile.js` (320 to 1440px).
10. **Contrast.** Any new text/background pair meets §9. Add it to the contrast table if it is new.
11. **Optional features.** If the screen belongs to IDE mode or Lead agents, gate every entry point on the setting and verify that nothing shows when it is off.
12. **Update this document** in the same change: the token tables, the catalogue entry with an example, and any new rule.

### Rendering rules (front-end performance)

Views are HTML strings that `render()` writes into `#view` when the string changes. It runs after every `/api/state` poll (2.5 s) and on a once-a-second clock tick. To keep that cheap and keep focus, hover and tooltips stable:

- **Relative times go through `ago()` or `resetIn()`** (`public/time.js`). They note in `CLOCK.next` when their text next changes, and the clock tick redraws only once that moment has passed (seconds-level labels still update every second). A view that computes its own relative text from `Date.now()` will not update between polls; add a helper to `time.js` that calls `clockAt()` instead.
- **Write shell and partial markup with `setHtml(el, html)`**, never `if (el.innerHTML !== html) el.innerHTML = html`. The browser serialises differently from our escaped source, so that comparison is always unequal and rebuilt the element every render (the sidebar lost keyboard focus every second). Pass `force` when the write must reset form controls the user changed.
- **Nothing draws while the page is hidden** (`document.hidden`); it is drawn again on `visibilitychange`. Polling and notifications continue.
- **A project's data is not parsed again when its body is unchanged** (`loadProject` keeps the raw text). Do not edit `S.proj[id]` in place; replace it.
- Timings and request counts: `npx electron scripts/_qa/render-perf.js <out.json> <port> [seconds]` against the mock sandbox (`scripts/_qa/mock/run.js`).

---

## Kaizen: how this document evolves

- This document changes **in the same commit** as the interface change that needs it. A UI change that adds a token, component, state or rule without updating this file is incomplete.
- Prefer small corrections over rewrites. When you find the CSS and this document disagree, fix the one that is wrong and note why in the commit message.
- When a one-off value proves useful twice, promote it to a token. When a component is used once and duplicates another, merge it.
- Known gaps are recorded here until fixed, so they are not forgotten.

### Known gaps (December 2026)

- `public/app.js` and `style.css` still accept the legacy alias tokens (`--busy`, `--warn`, `--err`, `--idle`, `--faint`, `--panel*`, `--line*`) for older rules. New code uses the semantic names. Note `--idle` aliases the *success* colour for historical reasons; for the idle state use `--status-idle`.
- Scrims use the `--overlay` token. Accepted literals: the phone menu backdrop `rgba(0, 0, 0, .5)`, the drop-target veil `rgba(11, 12, 11, .85)`, modal and palette shadows using `#000`, and the white `.pairbox .qr` background that QR scanners need.
- Looping animations (`blink`, `flash`, `aflash`) are switched off entirely by `prefers-reduced-motion` and `html.reduce-motion` (see `style.css`).
