# UI Specification

## Source of truth

The supplied mockups remain the visual-language reference. The current product
surface is the macOS menu bar popover; the dashboard window is hidden by default
and used only for Settings. The generated transparent PNG app mark under
`apps/gui/public/app-mark.png` is the canonical visible logo asset.
The parameterized material and ownership contract for the popover is maintained in
[`visual-assets/tray-frosted-surface.md`](visual-assets/tray-frosted-surface.md).

## Shell

- Menu bar item: a monochrome template version of the existing quota curve with
  no purple tile, followed by the rounded current Codex remaining percentage. The
  popover selection never changes the menu bar source.
  Its native menu exposes `显示额度`, `设置`, and `退出`. `显示额度` opens
  the same popover anchored beneath the status item and is accessible through
  the native menu's AXPress action.
- Menu bar popover: 338px wide, frameless, translucent, flush with the menu bar, and
  hidden on blur. It follows a restrained Codex-style monochrome system: near-white in light
  appearance and near-black in dark appearance. The desktop softly shows through one frosted
  reading surface without ambient color fields, decorative glare, or colored chrome. The
  antialiased 18px perimeter has a subtle light material edge only: neither the native window nor
  CSS may draw a dark outer stroke, drop shadow, or halo, and pixels outside the rounded surface
  remain fully transparent.
- The popover uses one continuous frosted HUD inside 12px content insets, followed by one
  borderless Token section. A 1px divider appears only when the quota row stack is
  non-empty and relies on the surrounding 8px stack gap without extra vertical margins;
  the resulting provider-to-Token spacing remains 17px. Codex renders only when its first snapshot window has a finite used
  percentage; ZCode, Qoder CN, and Antigravity render only when enabled and their available
  provider response contains at least one finite remaining percentage. ZCode renders its
  account-level `5小时` and `每周` Credit windows, including used/total points and reset duration. Empty, disabled, loading,
  error, and all-N/A providers are omitted rather than replaced by status copy.
  The native window resizes to the measured stack plus the fixed Token
  section. The initial 338×500 window is only a safe startup size. The calendar uses
  20px blocks with 2px gaps; its usual 14-column layout occupies 306px, so all seven
  rows remain visible without horizontal scrolling.
  All finite quota rows use a two-tier rhythm. Codex and Qoder place the tool name at the left and supporting countdown or quota metadata at the right of one header row, followed by a meter row. Each Antigravity model window places its window label and refresh duration on the first line, then its meter on the second line. Every meter row keeps the 4px progress track and fixed-width percentage on one baseline. Quantifiable finite values use a 4px rounded progress track with a flat neutral track and crisp solid data fill; data marks use no gradient, glow, blur, or inset highlight. Unavailable values are omitted and never use a fabricated fill. Codex, Qoder 国内版, and every weekly window use cerulean (`#0b67e8` light, `#58a9ff` dark); every five-hour window uses orange (`#c9471c` light, `#ffb23f` dark). Matching percentages and labels use the same cadence color, while low-quota warning and danger retain amber/coral semantics. Provider status icons and versions are not
  shown. Provider and pool names use 14px type, supporting quota metadata stays at 10.5px, and all percentages use 14px type (today's Token total uses 22px).
  Codex shows "Codex" plus a compact countdown such as "4小时18分"; omit "后重置", reset-card count/expiry, and used/remaining prose.
  ZCode and Antigravity must render through the same quota-window row component and therefore
  share identical label-to-meter spacing, percentage alignment, typography, and row gaps.
  Every provider group orders known windows as `5小时` first and `每周` second; unknown windows
  follow without being dropped.
  ZCode uses the same compact two-line window rhythm as Antigravity: `每周` is cerulean and
  `5小时` is orange, while each row shows the account's used/total Credit metadata and the
  reset duration returned by the provider. Percentages continue to mean remaining quota, so
  ZCode's provider `percentage` (used) is converted to `100 - percentage` before display.
  Qoder shows "Qoder 国内版", with no invented reset time, and aligns the actual "used / total · plan" metadata to the right of the same header row only when present; its track and percent share the following meter row. Omit expiry and labels.
  Antigravity groups finite windows by the actual AGY source family: `AGY · Google` contains the Gemini model windows, while `AGY · Claude` contains the Claude/GPT model windows. Each item contains compact `每周` and `5小时` rows when present. The weekly cerulean and five-hour orange palettes supplement the visible `每周` and `5小时` labels; color is never the only encoding. Token activity uses its configured main color, defaulting to purple. Unknown window names remain as visible rows in their model group. Place the compact refresh duration after the window label: durations of at least one day use days and hours (for example `6天23小时`), while shorter durations use hours and minutes. Then place the track on the following line; the fixed right percentage spans both lines and centers vertically against the identity/track pair. Keep 8px between adjacent window rows. Omit "后刷新" and fallback prose. Do not fabricate missing durations.
  CLI reads are bounded, never send a
  model prompt, and quota rows are rendered only from current finite values. Tray
  quota reads for enabled Qoder CN and Antigravity providers run on initial display, tray focus, and a five-minute fallback; an
  in-flight refresh keeps the current rows until its response atomically replaces
  them. A successful provider result replaces its previous value, an explicit
  `unavailable` result clears that provider, and a transient `error` retains the most
  recent successful value instead of collapsing the tray to Codex-only. When no
  successful value has ever been collected, no provider row is fabricated. The
  popover does not render a quota trend chart.
- Token activity: the borderless section below quota groups today's Token total and its source breakdown in one summary above the history heatmap. The `今日 Token 来源` label and the total share one header row; the total uses a readable shade derived from the heatmap main color (purple by default) and tabular monospace digits. Provider rows follow directly beneath that header, then one separator introduces the calendar, so all month labels remain visible. The section keeps 12px above the summary, matching the 12px inset below the final heatmap row. The
  dashboard rebuilds this visible provider/model completed-request total from
  model rows, so storage-only account buckets are not rendered and no model rows
  means zero. A continuous 90-local-day `react-activity-calendar` heatmap fills missing days with zero and encodes completed-request total
  Tokens with a square-root intensity scale. The default uses the existing purple palette; a selected main color generates four ordered levels by OKLab interpolation toward theme-specific neutral backgrounds, with a neutral zero level.
  Hovering a day shows its date and provider subtotals, without repeating the daily Token total. The date uses a distinct header treatment. Provider rows align the provider name on the left and a split numeric value plus unit on the right; the numeric column uses tabular monospace digits while the unit occupies the fixed rightmost column. Each value and unit uses a separate readable ordered scale relative to that day's largest provider subtotal: higher values are brighter and lower values are darker, but the lowest tooltip level retains sufficient contrast against the opaque tooltip surface. The darker heatmap colors are not reused for tooltip text.
  Provider groups keep the fixed Codex, ZCode, Claude CLI, Qoder CN, and Antigravity order, and only providers
  with a positive value for that day are shown; model identifiers are not displayed. When provider
  details exist, their subtotals reconcile to the daily total; otherwise the tooltip keeps an
  explicit no-detail state. The compact two-column source grid within the `今日 Token 来源`
  summary uses each model row's current-day total, so it shares the same period as the primary
  metric and today's tooltip. Known Token-only providers such as Claude CLI and ZCode remain
  visible with `0` when they have no completed request today. The Token section permits
  the tooltip to cross its section; the portal-rendered tooltip uses explicit tray colors and a bounded
  width with readable type and line height so it remains readable over the heatmap without an
  unnecessary scrollbar.
  The outer tray surface still clips to the native window radius. The heatmap also exposes a text
  summary plus an offscreen structured list of active-day details that does not require pointer hover.
  Only the calendar graphic owns `role="img"`; the current-day total and provider `dl` remain outside
  that role so assistive technology retains their native list semantics. The rolling-window phrase `最近 90 天` is not rendered as visible copy; month labels directly introduce the calendar grid.
- The heatmap shows exactly the latest 90 contiguous local calendar days, including zero-filled days. Today's Token and heatmap
  intensity use the unified provider/model completed-request total Tokens; ZCode uses its recorded `computed_total_tokens`, including cache-read input. The tooltip does not repeat that daily total. Account totals remain data-only and are not
  exposed as an additional UI metric.
- Visible popover copy, labels, tooltips, and accessibility names use Chinese. Every visible Tray glyph uses one system monospace stack (`ui-monospace`, SF Mono, Menlo, compatible CJK fallback, `monospace`); weight and size provide hierarchy while numeric columns retain tabular alignment.
- The native window and its content clip to an 18px continuous corner radius.

## Tokens

| Role | Light | Dark |
| --- | --- | --- |
| canvas | `#ececef` | `#1c1c1e` |
| panel | `#f7f7f7` | `#101010` |
| text | `#1d1d1f` | `#f5f5f7` |
| secondary | `#6e6e73` | `#aeaeb2` |
| border | system separator 14% | system separator 13% |
| accent | `#007aff` | `#0a84ff` |
| danger | `#ff3b30` | `#ff453a` |
| success | `#34c759` | `#30d158` |

Settings typography uses the macOS system stack. Tray typography uses the system monospace stack
throughout, and numeric metrics use tabular figures.
Icons use Phosphor's regular outline weight; the app mark is a transparent PNG.
Window, panel, and control radii are respectively 18px for the tray, 12px for Settings,
10–12px for panels, and 9px for controls.

The tray and Settings share system-aware light and dark appearances. The Tray follows the saved `light`, `dark`, or live macOS `system` appearance without restart. Its translucent black-and-white container keeps quota and warning semantics independent from the shell. System blue remains
available to Settings and active controls; the tray shell remains monochrome while quota fills,
matching labels/percentages, Token total, heatmap cells, and Tooltip values retain the data palettes described above. The
layout follows a compact native-menu rhythm: 8px between tray groups, 12px internal
content insets, 6px dense text spacing, and 16px between Settings groups.

## Components

- `TrayPopover`: the primary product surface and owner of the finite-source
  provider rows, quota visibility, dynamic window height, and reset timing. It uses one continuous system-aware frosted HUD
  and has no empty/unavailable placeholders, quota trend, branded toolbar,
  decorative traffic-light strip, or popover pointer.
- `TokenActivityCard`: a `react-activity-calendar` heatmap backed by Rust/SQLite daily
  model aggregates plus the read-only local ZCode usage database. React owns the rolling
  90-day data mapping, provider-summary Chinese tooltip text, and labels; the library owns
  week layout and tooltip collision handling. No additional chart backend or client-side
  persistence is introduced.
- `SettingsRoute`: the only on-demand main-window route.
  It uses a 520×580 single-column preferences window with a restrained native titlebar.
  The empty 32px titlebar calls Tauri's explicit start-dragging API on primary-button
  press; the traffic-light area remains clear and interactive controls remain below it.
  Codex uses a persisted legacy `codexPath` override when present, then is
  discovered automatically by the same resolver used by the collector; its
  connection state and version are read-only status, never an editable setting, and
  executable paths stay internal rather than appearing in the cards.
  A Models & Tools group lists the fixed Codex, ZCode, Claude CLI, Qoder CN, and Antigravity
  catalog in one compact column with local version/probe status. Each card uses two
  non-overlapping rows: name/version plus the primary-source label or enable toggle,
  followed by one merged connection/capability sentence. Status icons and executable
  paths are not shown. Codex is labelled as the persistent quota collector, ZCode as a
  local context-quota and Token source, Claude CLI as a Token source, and Qoder CN/Antigravity as local CLI quota sources.
  Theme selection is a normal row in the General group. Compact Chinese-only
  groups cover general behavior and data storage. Data storage shows only the
  retention period and total disk usage;
  supporting descriptions appear only when they add actionable information
  such as reclaimable disk space.
  Software version and update actions appear as the final settings item rather
  than occupying the native titlebar.
  Collection intervals are limited to practical fallback cadences of 15, 30,
  and 60 minutes;
  event-driven quota updates still refresh immediately. The persisted trend-range
  field remains an internal compatibility detail and is not exposed in Settings.
  Group headings sit outside softly filled cards. Cards use inset system separators,
  compact 44px rows, 28px controls, and matching icon/caret weights. Auto-save confirmation appears briefly in the
  otherwise unused native titlebar area rather than covering destructive actions.
- `UpdateControl`: a compact native-titlebar utility aligned to the upper right of
  Settings. It shows the installed version locally, then exposes one progressive
  action for check, download/install, and restart. Checking and installing use a
  spinner; available, ready, latest, and error states reuse existing semantic tokens.

## Component, icon, and motion ownership

- `TrayPopover` owns the menu-bar reading surface and quota/Token composition;
  `AppShell` owns the Settings surface. Shared controls keep generic interaction and
  accessibility responsibilities, while provider data, native window lifecycle, and
  persistence stay in their existing Rust/Tauri owners.
- Phosphor regular-outline icons remain the ordinary interface icon owner. Do not
  migrate to Lucide merely to match a cross-project default. The app mark and
  monochrome tray-template image are product assets, not members of the control icon
  family. Icon-only controls keep their accessible name on the owning button.
- CSS owns the current hover, focus, loading, and state transitions. No JavaScript
  animation engine is required for this compact utility surface. Each transitioned
  property has one CSS owner, and the global reduced-motion rule suppresses
  nonessential animation without hiding state.
- Visible provider names, React/component symbols, Tauri window labels, provider IDs,
  and deep-link/query identifiers are distinct contracts. Copy changes must not rename
  stable identifiers unless that behavior is separately approved.

## Responsive behavior

- The tray surface uses a fixed 338px width and a 500px startup preset, then follows
  the measured visible quota stack plus Token activity section. It is not treated as
  a mobile page, and no empty quota rows are reserved.
- Chart labels and plot margins are sized to remain fully visible at that width.
- The Settings surface is fixed to a compact 520px width. Its native titlebar
  area is left clear for macOS traffic lights and supports window dragging, while
  all controls flow in one scrollable column.

## Interaction states

Settings and Quit are functional. The dashboard, collector pause/resume, CSV export,
directory, manual cleanup, and destructive reset entries are intentionally absent.
The Settings data section offers fixed retention choices of 7, 14, 30, and 90
days plus long-term storage, alongside live SQLite disk-size reporting.
Every control has hover, focus-visible, disabled, selected, and pressed states.
Settings selects have explicit accessible names and auto-save changes are announced
through a polite status region.
The update control is manual rather than interruptive: it never checks on launch,
keeps status in a polite live region, disables repeat input while busy, and exposes
retry after network or signature failures.
Reduced-motion users receive no animated chart/ring entrance.

## Tailwind and Tauri rules

- Tailwind owns shared spacing, typography, grids, and state variants; product
  geometry and theme colors are named CSS tokens.
- Avoid arbitrary values for ordinary spacing. Reference-specific geometry may
  use a named component class backed by tokens.
- Tauri commands return typed DTOs; the React layer never imports storage logic.
- Window labels are `main` and `tray`. `main` starts hidden; `tray` is frameless,
  transparent, shadowless, always on top, hidden on blur, and toggled from the tray
  icon with a left click. A right click opens a native context menu containing
  Settings and Quit; quota display has no intermediate menu item. The tray window is transparent to ensure `.tray-popover` rounded corners and
  glass translucency are properly rendered without exposing black or opaque corner
  artifacts. The `.tray-popover` component provides its own theme-aware frosted glass
  background (`rgba(26, 26, 30, 0.86)` with blur in dark mode, `rgba(250, 250, 252, 0.82)`
  with blur in light mode) and 18px border radius. It must not use an outer CSS
  `box-shadow`; a restrained inset highlight is allowed because it cannot spill into
  the transparent corner channel.
- On macOS, the tray enables Tauri's `macos-private-api` transparency path and sets
  the tray window/WebView background to transparent RGBA. This local menu-bar app is
  not distributed through the Mac App Store. Native HUD `windowEffects` remain absent;
  the CSS surface owns the tint and blur.
- The tray WebView is created once at application startup and reused. Showing the
  tray never waits for dashboard or provider collection; cached or loading content
  paints first, and fresh data replaces it asynchronously. Native background
  throttling is disabled for this one hidden tray WebView so WebKit does not suspend
  or unload it after several minutes; frontend data polling still pauses while the
  document is hidden. Dashboard refreshes are single-flight and run only on initial
  load, visible focus/show, or a bounded 30-second visible fallback. Each refresh
  requests Codex collection and waits up to 20 seconds for its completion before
  reading the dashboard. A failed refresh keeps the last available dashboard.
  Provider quotas refresh on show/focus and every 30 seconds while visible;
  their hidden background fallback remains five minutes. Quota headers and
  tooltips show reset countdowns and failure/stale status without fetch timestamps.
  Successful background collection publishes the same persisted Codex snapshot to
  the menu title and both WebViews, including while the tray is hidden. Opening
  the tray republishes the latest local snapshot. Older dashboard responses cannot
  overwrite a newer quota snapshot; Token aggregation does not gate quota rendering.
  Today's Token summary, provider subtotals and heatmap update together from the
  background Token stream while the tray is hidden or visible. Opening requests
  a fresh local scan. The serial scanner's fallback wait is 15 seconds; scan
  duration and provider source availability remain separate from that interval.
- On macOS the bundle declares `LSUIElement` and configures accessory activation
  policy before the event loop starts. The app stays out of the Dock and Cmd-Tab
  switcher, including while Settings is open; its menu bar entry remains available.

## Token heatmap width amendment — 2026-08-11

- The existing Token contract remains exactly 90 contiguous local calendar days,
  including today, with missing days represented as zero; no additional day or
  client-side persistence is introduced.
- At the fixed 338px tray width and 12px content insets (about 314px usable
  content), the calendar uses the existing library's 14-week layout with 20px
  blocks and 2px gaps: `14 × (20 + 2) − 2 = 306px`. Seven rows remain visible;
  the 152px row band plus the 18px month-label band gives a 170px calendar box.
  This fits without a horizontal scroll owner, while the tray continues to
  measure the Token section's natural height.
- Native macOS compositing and final visual geometry remain `Not verified` until
  a current tray-window capture is available.
