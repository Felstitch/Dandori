# Mobile-first interface overhaul

Directive from the user, 2026-12-19. The desktop design language stays. The phone
is a different interaction environment, not a narrow monitor. Fix it with an
adaptive presentation layer on one shared core and one design system, not by
patching overflow one case at a time, and not with a separate mobile app.

Desktop Dandori is a development command centre; mobile Dandori is its handheld
control terminal. Both must clearly be the same product.

## 1. Immediate defects

| Defect | Severity | Fix |
|---|---|---|
| Overlapping IDE text and controls | Critical | Replace simultaneous desktop panes with independently accessible views |
| Horizontal page overflow | Critical | Remove unintended fixed and minimum widths |
| Configuration labels running off-screen | Critical | Rebuild forms as vertical layouts |
| Excess unused vertical space | High | Remove fixed heights and desktop sizing constraints |
| Inconsistent content widths | High | One consistent responsive page container |
| Cramped agent control toolbar | High | Secondary actions into menus and sheets |
| Desktop keyboard shortcut hints | High | Show only when relevant to the input device (`(hover: hover) and (pointer: fine)`) |
| Poor dropdown arrow contrast | High | Fix dark-theme form controls |
| Truncated session names | Medium | Wrap or expandable details |
| Very long history charts | Medium | Aggregate; expandable views |

The right-hand clock and connectivity area may belong to the device or display,
not Dandori. Verify before "fixing" it.

## 2. Mobile navigation

- Dedicated mobile shell with persistent bottom navigation, at most five
  destinations: Overview, Agents, Projects, History, More.
- Settings, analytics and rarely used features go under More.
- Frequent controls within thumb reach.
- Preserve navigation history and scroll position when switching tabs.
- Full-screen views for complex tasks; bottom sheets for contextual actions.
- Consistent back navigation; support the native back gesture (History API).

## 3. Responsive system (viewport width, never device detection)

| Width | Layout |
|---|---|
| 320–599px | Compact mobile, single pane |
| 600–839px | Expanded mobile or small tablet |
| 840–1199px | Tablet, optional dual pane |
| 1200px+ | Full desktop workspace |

Must adapt between folded and unfolded states of a foldable without reload.

- Grid and Flexbox with defined shrink behaviour; `min-width: 0` on flex/grid children.
- Fluid widths, not fixed pixels. Container queries for independently responsive components.
- Never clip global horizontal overflow to hide broken layouts.
- Portrait and landscape. Safe areas (`env(safe-area-inset-*)`). `dvh` where appropriate.
- Preserve app state when the viewport changes.
- Intentional horizontal scrolling only inside components that need it (code, wide tables).

## 4. Mobile IDE

- One primary pane at a time on compact widths: Files, Editor, Terminal, Agents as separate views.
- Editor fills the workspace. Terminal as its own view or expandable bottom sheet.
- Search is a full-screen interface. File operations in contextual menus.
- Long-press instead of right-click. No split editors on narrow widths.
- Editor tabs scroll horizontally. Optional code wrapping.
- Editor commands reachable from the command palette.
- Preserve open files, cursor positions and terminal state across pane switches.
- Feature parity, not layout parity.

## 5. Agent conversation

Header: keep agent name, project and status. Fresh session, rename, power and
other secondary actions go into a contextual menu. A settings sheet holds model,
effort, permissions, read-only, ultracode, auto-prod and working directory.

Conversation:
- Completed tool blocks collapsed by default; failed runs and pending approvals prominent.
- Tool calls expandable individually.
- Virtualise large histories.
- Never force-scroll to the bottom while the user reads earlier messages; add jump-to-latest.
- Wrap long Markdown and inline code.

Composer:
- Anchored above the software keyboard (`visualViewport`).
- No desktop shortcut hints on touch.
- Auto-grow up to a sensible maximum; full-screen composition for long directives.
- Send is the dominant action; destructive controls separated from it.
- Drafts preserved per agent. No duplicate submissions on poor connections.
- Clearly distinguish send now from queue.

## 6. Forms

Labels above inputs; full-width fields; helper text below the field; explicit
validation messages; no vertically centred checkboxes beside long paragraphs;
bottom sheets for complex selections; grouped sections; advanced settings
collapsed; explicit confirmation for risky permission changes; Save and Cancel
always reachable; warn before abandoning unsaved changes.

## 7. History and analytics

Compact summary metrics on top. Project cards become responsive expandable rows.
Chart ranges 7, 30, 90 days and all time. Legends and axis labels where needed.
Aggregate repeated session names. Replace the huge session timeline with a
filterable chronological list or grouped chart. Exact values on tap. Heatmaps
adapt to width. Sort by spend, activity, commits, session count. Distinguish
recorded from estimated spend.

## 8. Identity

Keep the Japanese industrial minimalism: charcoal and muted olive-grey surfaces,
vermilion accent, radii 2–6px, borders over shadows, no gradients or glass.
Sans-serif for prose and navigation; monospace only for code, paths, timings,
ids and technical values. Less uppercase and letter-spacing on narrow screens.
Project colours consistent everywhere. Semantic status colours always with text
or icons. Kanso, Ma, Seijaku: precise and ordered, not crowded.

## 9. Touch and type

| Element | Target |
|---|---|
| Touch target | 44–48px minimum |
| Button height | 44–48px |
| Page padding | 16px (compact 12px) |
| Related spacing | 8px |
| Section spacing | 24px |
| Body text | 16px |
| Secondary text | 13–14px |
| Page headings | 24–28px |
| Code and terminal | 13–15px |
| Bottom nav | 56–64px plus safe area |

Support larger system text; adequate contrast; nothing essential on hover;
never colour alone; buttons separated enough to avoid mis-taps; visible pressed,
selected, disabled and loading states; reduced motion; minimal animation.

## 10. Remote and connectivity

Unobtrusive connection status; automatic reconnect; restore agent states after
reconnecting; cache recent projects and conversations; mark stale data; keep
drafts through interruptions; pending approval notifications; notifications for
completed tasks, failed tasks and agents awaiting input, deep-linked to the agent;
configurable notification priorities; never silently lose instructions;
distinguish a disconnected client from a stopped agent.

## 11. Acceptance checklist (all must pass)

- [ ] No unintended horizontal page scrolling
- [ ] No overlapping or clipped controls
- [ ] Every desktop feature has an accessible mobile equivalent
- [ ] Important touch targets meet minimum size
- [ ] Keyboard never hides the composer
- [ ] Navigation preserves view and session state
- [ ] Fold and unfold need no reload
- [ ] Landscape works
- [ ] Long names, paths and prompts render correctly
- [ ] Large conversations stay fast
- [ ] Forms work with larger text sizes
- [ ] Connection loss does not destroy drafts
- [ ] Dark-mode controls have adequate contrast
- [ ] Desktop functionality and appearance intact
- [ ] Every major view visually tested at several widths

Test widths: 320, 360, 390, 430, 600, 768, 1024, 1440. Real iOS device testing
is the user's to do; agents test simulated viewports.

## 12. Phases

| Phase | Scope |
|---|---|
| P0 | Overflow, overlap, broken forms, viewport handling |
| P1 | Mobile navigation and app shell |
| P2 | Agent conversation and composer |
| P3 | Single-pane responsive IDE |
| P4 | History, analytics, project views |
| P5 | Touch accessibility, connectivity, performance |
| P6 | Full regression testing |
