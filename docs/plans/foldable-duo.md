# Foldable and iPhone Duo directive

The user's directive, 2026-12-20, condensed from the original without dropping
requirements. Read with `docs/plans/mobile-overhaul.md` (the phone shell it builds
on), `DESIGN_SYSTEM.md` and `CLAUDE.md`.

## 1. Objective

First-class foldable support, optimised for the Apple iPhone Duo and compatible with
other foldables. Folded: a complete, polished mobile command centre. Unfolded: a
portable workstation with several panels at once, not an enlarged phone UI.
Unfolding is an advantage, never a requirement. One app, one component library, one
state, one backend; no separate foldable app and no duplicated business logic.

## 2. Design

Keep the dark Japanese industrial minimalism. Functional density and hierarchy;
restrained colour, subtle borders, purposeful type. No large cards, excess padding,
decoration or redundant headings. Same icons, interactions and component styles in
every configuration. More space shows more useful information, not bigger
components. Do not shrink desktop components to fit. Prefer simultaneous workflows
over single-purpose pages. Every visible control has a purpose.

Apple HIG: adopt the adaptive interaction principles, not Apple's look. No Liquid
Glass, translucency or floating ornaments.

## 3. Reference sizes (Safari, CSS px; reference only, never hard-coded rules)

| Configuration | Width | Height |
|---|---:|---:|
| Folded portrait | 382 | 580–618 |
| Folded landscape | 594 | 368–406 |
| Unfolded portrait | 669 | 867–902 |
| Unfolded landscape | 951 | 585–620 |
| Unfolded, two Safari windows | 385 | 571–609 |
| Folded portrait, keyboard up (visible) | ~382 | ~272 |
| Unfolded portrait, keyboard up (visible) | ~669 | ~449 |

Outer 5.4" 1398×2034, inner 7.6" 1878×2670, both 120 Hz. Browser chrome, text
size, scaling, orientation and standalone PWA mode change the usable space.
References: webkit.org/blog/18486 (Safari 27.1), support.apple.com/en-us/148588,
MDN Viewport segments API; Apple HIG "Designing for iPhone Duo", layout, split
views, sidebars; Apple tech talks 111466 and 111462.

## 4. Layout architecture

Configurations of shared components (not eight interfaces): compact phone, foldable
outer display, inner portrait, inner landscape, book posture, laptop posture,
tablet, desktop. Initial breakpoints: <600 compact; 600–799 expanded compact;
800–1099 compact desktop workspace; 1100–1439 desktop; 1440+ expanded desktop.
Refine with container queries, available height, aspect ratio and component
minimums. Never rely only on width or on user-agent strings.

## 5. Folded outer display: right-edge navigation rail (mandatory)

Replaces the bottom tab bar in foldable outer-display mode (the outer screen is
short and wide; a bottom bar costs scarce height).

- Right edge, persistent across primary views, ~48–56px, respects right/top/bottom
  safe areas; vertically stacked icons; selected, inactive, pressed, disabled states.
- Icon-only by default, accessible labels, labels on demand; notification and
  approval badges on the icons; high-frequency destinations within thumb reach;
  secondary ones behind More; graceful overflow on very short screens; no
  horizontal scrolling. Left edge allowed as a preference; right is the default.
- Destinations: Dandori's equivalents of Overview, Agents, Projects, Tasks, IDE,
  More (adapt; no duplicates).
- Distinct from content without margins, shadows or ornamental separators.
- Keyboard up: composer stays visible; the rail never covers composition controls;
  compact the rail or collapse secondary destinations when height is short; restore
  on close; never reset the destination or discard unsent text.
- HIG: vertical edge bars on the folded display and in unfolded landscape;
  horizontal allowed in unfolded portrait when better. Merge compatible navigation
  and contextual toolbar controls into one edge region instead of stacked bars.
  Keep control order and hierarchy when switching between horizontal and vertical.
  Contextual navigation and confirmation toward the top, persistent destinations
  toward the bottom. Adaptive overflow with explicit priorities (task-critical
  actions in task views, navigation in navigation views). Symbols in narrow bars;
  text where it carries information. Keyboard accessories stay with the composer.

## 6. Folded: functional requirements

Single pane by default; secondary panels as drawers, sheets, inline expansion or
full-screen views. Optimised for: monitoring agents, session progress, permission
requests, approving or rejecting changes, sending prompts, reading conversations,
task and project status, git changes, reading and editing files, terminal output,
notifications. Avoid: multi-column desktop layouts, nested horizontal scrolling,
tall headers, stacked toolbars, big persistent status panels, loose lists, anything
that requires unfolding. Keep ~44px touch targets even when compact.

## 7. Unfolded: modular workspace

Several independent panels at once. Panel types: agent session list, agent
conversation, project navigator, file explorer, code editor, git status, git diff,
terminal, task board, task inspector, project docs, agent activity log, approval
queue, build and test results, resource and usage monitor. Reuse desktop panel
infrastructure where practical.

Panels resize, collapse, expand to full screen temporarily, swap positions, change
content without rebuilding the workspace, keep independent scroll; related panels
optionally sync project/session/file/task; independent contexts when supervising
different projects; no single global selected agent forced on all panels; no fixed
widths that don't fit.

## 8. Unfolded portrait (~669×867)

Master-detail: narrow rail, collapsible session/project navigator, primary panel,
secondary tools without leaving it. Arrangements: agent supervision (sessions +
conversation), task management (list/board + details), code review (file or diff +
discussion), stacked (code over conversation) when side-by-side would be too
narrow. No forced three columns.

## 9. Unfolded landscape (~951×585)

The richest mobile configuration, a compact desktop IDE: ~48px rail, primary
~55–60% and secondary ~40–45% of the rest (adjustable), file explorer collapsed by
default unless space allows, terminal panel collapsed but one tap away.
Simultaneous workflows: code + conversation, diff + conversation, two
conversations, terminal + troubleshooting, board + task details, docs +
implementation session, build results + code, approval + relevant files/changes,
all without leaving the project.

## 10. Workspace presets

| Preset | Primary | Secondary |
|---|---|---|
| Agent supervision | Session list | Conversation |
| Development | Code editor | Conversation |
| Parallel agents | Agent A | Agent B |
| Code review | Git diff | Review conversation |
| Diagnostics | Terminal / build output | Conversation |
| Project management | Task board | Task details |
| Documentation | Docs viewer | Editor or conversation |
| Focus | Selected panel | none |

Sensible proportions; user can modify, save custom arrangements, restore defaults.
Remember the last arrangement separately for compact, unfolded portrait, unfolded
landscape and desktop.

## 11. Agent orchestration

Side-by-side independent conversations, fast switching, visible session states,
pending-approval and unread-output indicators, project identifiers, execution and
connectivity states, context use where available, task progress, interrupt and
resume. Two agents at once: each its own composer, scroll position and draft; each
clearly labelled with project and session; actions always hit the intended agent;
new output never steals focus from the other panel; permission requests
unmistakably tied to their session. Optional linked context for agents on the same
project, never silently merged.

## 12. Contextual approval and review

Show a request beside its context: affected files, git diff, session and project,
the command or operation. Inspect before answering, keep other sessions reachable.
Example: a code-change approval and its diff side by side.

## 13. Fold/unfold continuity (critical)

Rearrange without resetting. Preserve: project, agent, conversation history and
scroll, unsent prompts, active files, editor tabs, cursors and selections, undo
history, terminal state, pending approvals, tasks, git selections, panel scroll,
ongoing agent output, connections and subscriptions, auth, workspace preferences.
No reconnects or remounts because the layout changed. Folding keeps all panels in
state and shows the last focused (or chosen) one; unfolding restores the
arrangement. It should feel like the same workspace expanding and contracting.
Minimal movement: do not relocate familiar controls needlessly.

## 14. Fold-aware APIs (progressive enhancement)

Safari 27.1 has experimental Device Posture and Viewport Segments on iPhone Duo,
behind flags. Feature-detect `navigator.devicePosture(.type)`, `device-posture`
media queries, `horizontal-viewport-segments`, `vertical-viewport-segments`,
`window.viewport.segments`, segment env variables. "Continuous" posture does not
distinguish closed from fully open: use dimensions too. React to posture changes
without interrupting work. Where the fold is exposed: keep important controls off
it, align panels with segments, support horizontal and vertical segmentation; do
not assume the fold is a gap.

## 15. Book posture (two horizontal segments)

Optional: agent A | agent B; list | details; docs | conversation; changes | review.
Align panel boundaries with the fold; keep text, controls and cursors off the
crease. Not required for ordinary two-pane use.

## 16. Laptop posture (two vertical segments), lower priority

Upper: output, code, diff, terminal. Lower: composer, controls, the native keyboard,
approvals if room. No custom keyboard. Verify Safari's keyboard with segments
first; fall back when unreliable or too small.

## 17. Keyboard and text input (primary concern)

visualViewport for visible space; keyboard height changes must never trigger
device-layout switches. Composer reachable; Send and Stop visible; focused inputs
scroll into view; no stacked toolbars above the keyboard; history stays usable;
secondary workspace state kept; closing the keyboard restores the arrangement; no
layout jumps while typing. Handle selection, copy and paste of code, external
keyboards and pointers, dictation. Unfolded: expandable composer for long prompts.

## 18. Code editor

Readable mono type, adjustable font size, reliable selection, native copy/paste,
horizontal scroll inside the editor only, optional wrap, accessible find/replace,
collapsible minimap and gutter, file switching without the navigator, searchable
explorer, touch-accessible actions, external keyboard shortcuts, no low-value chrome,
editor can expand to full width.

## 19. Terminal

Adjustable font size, optional wrap, easy copy, quick session access, clear
distinction from the agent prompt, expandable, keyboard-aware sizing, touch
scrolling, external keyboards; unfolded: beside a conversation or editor; no
excess toolbars.

## 20. Device diagnostics (Settings or More)

Report: screen size, layout and visual viewport, DPR, orientation, aspect ratio,
safe areas, posture, fold API availability, segment count and rectangles, browser
vs standalone PWA, touch, pointer and hover, current breakpoint, workspace
configuration, layout override, keyboard-induced reduction. Copyable report. Lets
the user test every configuration without code changes. Nothing collected or sent.

## 21. Layout overrides (device-local, Settings > Appearance)

Automatic, Standard phone, Foldable, Tablet, Desktop. Foldable options: right or
left rail, compact rail, default unfolded portrait and landscape arrangements,
experimental posture layouts, remember last workspace, restore default workspace.

## 22. Implementation standards

Grid, flexbox, container queries, media queries, ResizeObserver, dynamic viewport
units, safe-area env, feature detection, visualViewport. Avoid UA-based layout,
fixed resolutions, hard-coded Duo sizes, duplicate component trees, rebuilding state
on layout change, JS layout where CSS suffices, hover-only interactions, global
horizontal overflow, conflicting scroll containers. Tokens for rail width, panel
minimum width, panel spacing, header and toolbar height, divider thickness, touch
targets, responsive type, workspace density. Don't double-reserve safe areas or
browser chrome; measure the real viewport before giving space to a rail. Test
Safari and standalone PWA separately; translate SwiftUI/UIKit behaviour to web
equivalents rather than assuming it.

## 23. Performance

Virtualise long conversations, file trees and task lists; don't render hidden heavy
panels; keep state when hiding; no duplicate subscriptions; throttle resize work;
streamed output must not re-render the workspace; smooth scrolling; no layout
thrashing; little animation on viewport changes; reduced motion; lazy-load heavy
modules.

## 24. Accessibility

Labels on icon-only controls, ~44px targets, contrast, keyboard navigation, logical
focus order after rearranging, text scaling, reduced motion, no colour-only status,
visible focus, accessible alternative to resizing and rearranging, no focus trapped
in hidden panels.

## 25. Test matrix

382×580, 382×618, 382×272 (keyboard), 594×368, 594×406, 669×867, 669×902, 669×449
(keyboard), 951×585, 951×620, 385×571, plus existing phone, tablet and desktop
sizes. For each: navigation, streaming, composing, approvals, agent and project
switching, files, editing, terminal, git review, tasks, panel resize and restore,
orientation, keyboard, network loss and reconnect, PWA and browser, accessibility.
Repeated fold/unfold while: an agent streams, a prompt is half written, an approval
is pending, a file has unsaved changes, a terminal is printing, several projects
are open, the user has scrolled into history. No state loss is acceptable.

## 26. Phases

1. Architectural audit: layout, navigation, state ownership, session lifecycle,
   panels, breakpoints, reuse, remount sources, mobile defects. Don't replace
   working architecture needlessly.
2. Compact foldable: right rail, foldable compact layout, keyboard, safe areas,
   density, device-local overrides.
3. Expanded workspace: unfolded portrait and landscape, multi-pane, resizable and
   collapsible panels, independent contexts, presets.
4. State continuity: fold/unfold, transitions, restoration, drafts, editor and
   terminal persistence, uninterrupted connections. Designed in from phase 1.
5. Fold-aware: posture, segments, book, experimental laptop, fold-aware placement.
6. QA: regressions everywhere; fix visual, interaction, state and performance
   defects; verify on real iPhone Duo hardware using the user's diagnostics.

## 27. Done when

Folded Duo is fully functional with right-edge navigation by default; unfolded Duo
shows materially more at once; panels are independent, resizable and
interchangeable; several agents supervised at once; code, conversations, diffs and
terminals side by side; fold/unfold keeps all state; the keyboard never hides
essential controls; fold APIs enhance but are not required; phone, tablet and
desktop still work; the identity is intact; layouts can be overridden manually; no
ordinary function needs unfolding.

**Make the extra space change what the user can do**: unfolding turns Dandori from
a capable mobile agent manager into a portable development workstation, without
compromising either configuration.

## Audit and plan (F1, T52, 2026-12-20)

### What exists

- **Shell** (`public/app.js`, `public/style.css`): one route at a time (`S.route` from the hash) rendered into
  `#view` by string view functions (`viewOverview()`, `viewAgents()`, `viewProject()`, ...), re-rendered on poll
  when the HTML changes. Below 840px the phone shell: `#mbar`, bottom `#tabbar`, per-tab trails and scroll memory,
  `body.immersive` for full-screen tasks, `openSheet()`, `#peek` agents panel, `body.composing` keyboard mode.
  At 840px and up: desktop shell with the 236px (or 52px collapsed) sidebar. `MQ_MOBILE` re-renders in place on
  crossing 840px (no reload).
- **Conversation**: a single engine (`const C`, `openChat`, `chatFetch`, `drawChatLog`, `drawChatChrome`) bound to
  fixed ids (`#clog`, `#chead`, `#cbtns`, ...). Drafts are already per session (localStorage). Only one
  conversation can be on screen.
- **IDE** (`public/workspace.js`): mounts into any element (`WS.mount(el, { projectId })`) and has its own
  compact single-pane mode (T39), but the router unmounts it whenever the route leaves the workspace, which drops
  editors and terminals.
- **Layout signals today**: width only (`max-width: 839.98px`), `pointer: coarse` for touch sizing,
  `visualViewport` (`--vvh`, `--vvtop`, `--mbarvis`) for the keyboard.

### Gaps against the directive

1. No notion of a layout *profile* (short-wide outer display, unfolded portrait, unfolded landscape, postures):
   only "phone or desktop" by width.
2. No panel host: one view per screen; the conversation and the IDE cannot coexist with other views.
3. Continuity: views are rebuilt from strings on navigation; the IDE is unmounted; only the URL, scroll and
   drafts survive a layout change.
4. No diagnostics, no device-local layout override, no posture or segment detection.

### Design

- **Layout profile** (`public/layout.js`, new): one function computes the profile from the layout viewport
  (`innerWidth`/`innerHeight`, never the visual viewport, so the keyboard never changes it), pointer, segments,
  posture and the device-local override, and sets classes on `<html>`:
  `lay-compact` (narrow and tall: today's phone shell), `lay-rail` (compact but short for its width, e.g. aspect
  below ~1.8, or landscape phones: right-edge rail instead of bottom tabs), `lay-wide` (≥600 wide and tall enough
  for two panes: unfolded portrait), `lay-wide-land` (landscape with ≥800 width and a coarse pointer: unfolded
  landscape, compact desktop workspace with a 48px rail), `lay-desktop` (today's desktop shell; fine pointers keep
  the sidebar at 800–1099), plus `seg-h2` / `seg-v2` and `posture-*` when the APIs report them. Hysteresis: a
  height change while a text field has focus never switches profile. A `change` event lets components react.
  Tokens: `--rail-w`, `--pane-min`, `--pane-gap`, `--divider`, `--toolbar-h`.
- **Edge rail** (F3): the phone shell's tab destinations rendered as a vertical rail when `lay-rail` or
  `lay-wide-land` (right edge by default, left by preference): contextual actions (Back, primary action) at the
  top, destinations at the bottom, More last; badges as on the tabs; it collapses to destinations-only when the
  keyboard is up. Same trail and scroll logic as the tabs.
- **Panel host** (F4): `#view` becomes a pane container. Each pane has its own route (the same hash grammar:
  `#/chat/<sid>`, `#/p/<id>/tasks`, `#/workspace/<id>`, ...), its own scroll and focus. The primary pane follows
  `location.hash`; secondary panes are held in state per profile (`localStorage` per device). View functions take
  the pane's route instead of reading `S.route`. The conversation engine becomes a `ChatPane` instance (state and
  DOM scoped to its pane), so two conversations can run side by side with their own composers, drafts, scroll and
  approvals. The IDE mounts into its pane once and stays mounted while hidden.
- **Continuity** (F5): changing profile only changes CSS and which panes are visible; panes are never destroyed
  by a layout change. Folding shows the last focused pane full screen and keeps the others mounted but hidden;
  unfolding shows the saved arrangement again.
- **Presets** (F4): named arrangements of pane routes and proportions, remembered per profile.
- **Postures** (F6): `layout.js` reads `navigator.devicePosture`, `window.viewport.segments` and the segment media
  queries when present; panes snap their divider to the fold; book and laptop arrangements are presets that become
  available only when segments are reported.

### Order

F2 (diagnostics and override, so the real Duo can be measured) and the layout profile come first; then F3 rail;
then the ChatPane refactor and panel host (F4) with continuity designed in (F5); F6 postures; F7 QA, then the
user's real device.
