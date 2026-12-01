# Yazdah 2D Match Visual Engine

## Product direction

Build a polished, lightweight 2D football broadcast experience for the Telegram Mini App. The visual layer is a deterministic presentation of authoritative match data; it must never calculate, alter, or predict match outcomes.

## Architecture

- **Authoritative simulation:** existing API/game engine and persisted match timeline.
- **Presentation adapter:** converts persisted events into visual cues (actor, team, minute, event type, positions, outcome).
- **Renderer:** PixiJS 8, loaded client-side only. React owns controls, accessibility, score, event list, and loading/error states.
- **Fallback:** retain a lightweight DOM/CSS pitch if WebGL/canvas initialization fails or reduced-motion mode is requested.
- **Shared use:** the same renderer/adapter will be reusable by pyramid leagues, local leagues, and future competition modes.

## Delivery phases

### Phase 1 — 2D renderer foundation
- Add PixiJS as a Mini App dependency.
- Replace the CSS-only pitch in match replay with a responsive PixiJS pitch.
- Draw pitch markings, goals, team-colored player markers, and ball.
- Bind ball movement to the selected persisted event.
- Keep a DOM fallback and the existing replay controls/event list.
- Verify CI, typecheck, lint, build, and staging deployment.

### Phase 2 — Event choreography
- Normalize the persisted event contract and validate it at the API boundary.
- Add deterministic event keyframes for kickoff, possession, pass, carry, shot, save, goal, foul, restart, half-time, and full-time.
- Animate the ball along interpolated paths; animate involved players and goalkeeper reactions.
- Use only positions and outcomes supported by the saved event payload. Unknown event details use a neutral transition.

### Phase 3 — Broadcast presentation
- Add camera framing/zoom, scorebug, clock, event callouts, goal celebration, and replay of key moments.
- Add team kit colors and club/player identity assets with neutral fallbacks.
- Synchronize commentary, event list, clock, and animation timeline with one playback clock.

### Phase 4 — Reuse across competitions
- Extract a competition-agnostic match replay shell.
- Connect pyramid league, local league, and other match sources through adapters.
- Preserve the same event schema and visual behavior regardless of competition type.

### Phase 5 — Performance and accessibility
- Cap renderer resolution on high-density screens and use low-power rendering defaults.
- Pause ticker when the view is hidden or playback is paused.
- Respect prefers-reduced-motion; provide a static event-by-event mode.
- Test on narrow Telegram WebView screens and low-end mobile devices.
- Keep all essential match information available as accessible DOM text.

## Event presentation contract

The visual adapter should consume a stable event model containing:
- id, minute, and stable sequence/order;
- type and display text;
- optional team/player identifiers and names;
- optional normalized pitch coordinates (x, y in 0..1);
- optional ball path/keyframes and involved player positions;
- authoritative outcome flags such as goal or saved.

Coordinates and keyframes are presentation metadata only. The server remains the sole authority for score, match status, and outcome. Missing optional fields must never block the replay.

## Acceptance criteria

1. A completed match opens with its persisted score and event list.
2. Selecting an event moves the visual state to that event; playback advances through the same ordered timeline.
3. Goal/save animations match the persisted outcome exactly.
4. Replaying, seeking, and pausing do not issue game mutations.
5. The same renderer can be mounted by each competition without competition-specific rendering forks.
6. If PixiJS initialization fails, users still see the score, timeline, and a usable fallback pitch.
7. CI checks and Cloudflare staging deployment pass before considering a phase delivered.
