# BUGFIX LOG — XANAX Cinema

Ledger of found bugs, root causes, fix status. Update this file in the
same commit as every fix. Statuses:

- `fixed` — fixed in code, build/typecheck green
- `fixed · awaiting manual retest` — fixed in code; needs a real click/run
  in the desktop app to confirm (mpv surface can't be driven headlessly)
- `known limitation` — accepted risk, mitigation in place
- `open` — not fixed yet

| # | Bug (user symptom) | Root cause | Status |
|---|---|---|---|
| 1 | Pause HUD overlapped the persistent Play disc — garbled Pause+Play glyph (photo) | Transient HUD and persistent paused disc rendered simultaneously, both centered | `fixed` (v1.0.1): disc suppressed while any HUD visible (`PlayerSession`, `PlayerOverlayDock`) |
| 2 | PiP button doesn't expand mini-player back to full window | `togglePip` read `pipOn` state inside long-lived dock listener → stale closure re-ENTERED PiP instead of exiting | `fixed` (v1.0.2): ref-based toggle, synchronous flip, revert on error. Awaiting manual retest |
| 3 | Back from PiP exits player but window stays mini-sized | Stale re-entry (#2) overwrote `pipRestore` with mini geometry; restore faithfully restored mini | `fixed` (v1.0.2): ref fix prevents overwrite + sanity gate in `restorePipWindow` (geometry < app min 1120×720 logical → sane 1440×900 centered fallback). Awaiting manual retest |
| 4 | Night mode / volume compensation turns on, never off | `toggleNight` read stale `nightOn` in dock listener → computed `next=true` forever; web engine also never rolled back state | `fixed` (v1.0.2): ref-based, engine check first, rollback on error. Awaiting manual retest |
| 5 | Seek while paused auto-resumed playback (native) | `seek()` unpaused after mpv seek | `fixed` (v1.0.1) |
| 6 | Voice/quality switch while paused resumed playback; speed reset to 1× | Load effects forced `paused:false`, `playerSpeed(1)` | `fixed` (v1.0.1): preserve paused + speed across same-episode switches |
| 7 | Hotkeys dead in RU layout (K/M/F/N/S/J/L), Space strobe on hold | `event.key` layout-dependent; no key-repeat guard | `fixed` (v1.0.1): `event.code` + repeat guard for discrete keys |
| 8 | Esc closed player under open menus | No menu-ownership check | `fixed` (v1.0.1): `menuOpenRef` + update-modal gate |
| 9 | Ctrl+K focused search hidden behind player | Titlebar handler unaware of player | `fixed` (v1.0.1) |
| 10 | Global search showed movies only; genre/sort/year/rating dead in search; phantom pages | Catalog defaulted `type=movie`; TMDB `/search/multi` totals ignore client retention | `fixed` (v1.0.1): `type=all`, Rust filtered search over scanned pages with correct totals, anime genre AND |
| 11 | Home language pills wiped `audio_language`; feed didn't refresh; Continue hidden on TMDB outage | Pill wrote `audio_language=auto`; feed gated on success block | `fixed` (v1.0.1) |
| 12 | Play dead-end when selected source had no streams for episode | `playTarget` returned unconditionally | `fixed` (v1.0.1): fall through to autopick |
| 13 | Autopick splash hung minutes on dead providers; cancel didn't stop toasts | No per-candidate deadlines | `fixed` (v1.0.1): 12s/20s races (invoke itself unabortable) |
| 14 | `?play=1` re-autoplayed on Back | One-shot params never consumed | `fixed` (v1.0.1) |
| 15 | Deleted library title "resurrected" | Removal deleted library row but not progress; merged list re-synthesized | `fixed` (v1.0.1): delete both |
| 16 | Failed settings save looked applied until restart | Optimistic store, no rollback | `fixed` (v1.0.1): refresh-from-DB rollback |
| 17 | Empty TMDB key broke all metadata | `""` stored and used verbatim | `fixed` (v1.0.1): empty → built-in key (client, test, health) + UI guard |
| 18 | Overlay dock floated over other apps after minimize; zombie overlay window | Iconic sync bailed without hiding; CloseRequested intercepted overlay too | `fixed` (v1.0.1) |
| 19 | TorrServer orphan processes / stale PID kill risk | PID slot copied not taken; failed spawns left running | `fixed` (v1.0.1): `take()` + reap on spawn failure |
| 20 | Double-click play/pause flicker; no double-tap seek | click+dblclick pairing toggled twice | `fixed` (v1.0.1): `useTapZones` (single=toggle, side double=∓10s accumulating, center double=fullscreen) |
| 21 | mpv init/destroy races, lock-poison leak, unbounded join (Rust deep races) | Init not serialized; join before terminate | `known limitation` — mitigated by periodic progress save (5s ticker) + close-flush; full serialization is a larger refactor, not attempted blind |
| 22 | Tray-quit loses ≤5s of progress | Rust quit path bypasses frontend flush | `known limitation` — ticker bounds loss to ~5s |
| 23 | No single-instance guard (second launch = second process/tray/mpv) | Plugin absent | `open` — needs new dependency; decide separately |
| 24 | After switching to another app/screen and back, player dead: clicks anywhere ignored until taskbar icon clicked (reported in PiP) | Three-layer deadlock: (1) mpv surface is a STATIC child — its own proc answers HTCLIENT despite WS_EX_TRANSPARENT, eating all clicks when dock hidden; (2) dock auto-hid on focus loss even in PiP where it must float over other apps; (3) JS wake poke gated strictly on OS focus refs, which never regain focus from a surface-consumed click → dock never re-shown | `fixed` (v1.0.3): Rust subclass returns HTTRANSPARENT for WM_NCHITTECH; dock not hidden while main is always-on-top (PiP); click-in-window grants wake permission + mousedown force-poke. Awaiting manual retest |
| 25 | Manual next-episode click (also autoplay/jump) drops out of fullscreen back to a window; same remount flaw kills PiP on episode change | `PlayerSession` remounts per episode (overlay key includes season/episode); old instance unmount cleanup called `winSetFullscreen(false)` + restored PiP geometry on EVERY unmount — remount mistaken for close | `fixed` (v1.0.4): module-level `playerSessionClosing` flag — unmount only restores PiP/exits fullscreen on real close (close paths also exit fullscreen explicitly); remount re-syncs fullscreen from OS (`isFullscreen()`). Awaiting manual retest |
| 26 | Episode switch resets runtime volume/speed/night mode to defaults | New session inits `volume` from settings, `speed=1`, `nightOn=false`; native loader then force-applies those fresh defaults over mpv (which itself persists properties across loadfile) | `fixed` (v1.0.4): module-level last-runtime volume/speed/muted/night survive remount; init + loader apply them (night = absolute `af` set, idempotent); poll keeps them updated |
| 27 | Episode-nav races: spam N/dock-next fires parallel transitions; closing player during episode load gets it reopened by late `replace()` | `advance`/`jumpToEpisode`/`goPrev` had no in-flight guard and no disposed check before `usePlayerStore.replace()` | `fixed` (v1.0.4): advancing/jumping ref guards (shared) + disposed ref checked before every post-await replace/toast |
| 28 | "Next episode" button dead/missing for whole playback (embed providers, no provider context) | `next`/`prev`/`jumpTo` only attached when `jumpable` (provider+translation context, non-vidsrc); otherwise undefined → `canNext=false` forever | `fixed` (v1.0.4): search-based builder (`buildViaSearch`: fresh source search → autopick dub/streams for target episode) wired whenever series + neighbours exist |
| 29 | "Skip intro/outro" button never appears or appears at wrong timestamps | AniSkip queried with exactly our duration (other cuts → empty); timings used absolute with no scaling to our stream; chapters derived only from titled chapters | `fixed` (v1.0.4): multi-variant strategy — Rust probes our duration + common episode lengths, returns each result's reference episodeLength; frontend picks closest-length group, scales ±10% (absolute ≤20s delta, discard farther cuts); chapter derivation adds positional heuristic for untitled chapters; refetch when settled duration differs |
| 30 | Next-episode prefetch (last 3 min) could toast "no sources found" mid-playback and wipe sources-panel state | #28 fallback initially routed through `runSearch`, which resets statuses/streams/selection and toasts on empty results | `fixed` (v1.0.5): silent direct `providerSearch` in `buildViaSearch`, no panel state touched |
| 31 | Fullscreen mount-sync could override a manual Esc/F toggle made in the first moments of an episode | Async `isFullscreen()` snapshot applied unconditionally after resolve | `fixed` (v1.0.5): toggle sequence counter — sync result ignored if user toggled since mount |
| 32 | Seek-bar drag lands at wrong position (release at 12:12 → seeked to 2:18); fast click on bar doesn't seek at all | Commit paths (input pointerup + window pointerup effect) read stale React `drag` state from closures; two competing committers | `fixed` (v1.0.6): ref-mirrored drag updated synchronously, single commit path preferring release-pointer coordinate, ref cleared before seek prevents double-commit. Verified live by synthetic drag test |
| 33 | Space/K dead under char-only keyboard events (virtual keyboards/IME deliver no `code`) | Handlers switch strictly on `event.code`; synthesized/virtual events may carry only `key` | `fixed` (v1.0.6): char→code fallback map (incl. RU-layout letters on physical K/M/F/N/P/S/J/L positions) in both main and dock handlers. Verified: real-code Space/K already worked (scancode test); fallback covers char-only delivery |

## Improvement roadmap (wishlist, prioritized)

| # | Idea | Why | Status |
|---|---|---|---|
| R1 | `?` shortcuts-help overlay in player | Hotkeys are undiscoverable today | `idea` |
| R2 | Hardware media keys (play/pause/next) when app focused | Standard desktop expectation | `idea` — needs global-shortcut plugin |
| R3 | Screenshot button in player (mpv screenshot → clipboard/save) | Common ask for anime/film frames | `idea` |
| R4 | Ctrl+←/→ = ±60s jump, Shift+arrows = ±5s fine seek | Power-user seeking without slider | `idea` |
| R5 | PiP position memory (snap to corners, remember corner) | Re-entering PiP always bottom-right today | `idea` |
| R6 | Single-instance guard (#23) | Prevents duplicate mpv/tray/DB races | `idea` — plugin dependency |
| R7 | A-B repeat range in player | Studying scenes / language learning | `idea` |

## Live UI test round (2026-12-14, real clicks via synthetic input on the running 1.0.6 build)

Screenshot-verified on the actual desktop app:

- Home → Continue card → Details → «Продолжить» opens player, resume position correct; progress persists across restarts and player close (Esc).
- Pause/play: mouse click, Space/K (proper scancodes), Enter, SendKeys-space (char-fallback) — all toggle correctly; HUD flashes captured.
- Double-click sides seek ±10 with accumulating side HUD («−10 сек»/«+10 сек») ✓.
- Volume arrows HUD (115%), M mute/unmute (pill + bar icon), mute button ×4 consecutive toggles all correct.
- Night mode button toggles on/off (icon fill flips both ways).
- Seek bar: fast click seeks to click point; drag lands at release point (after #32 fix); HUD delta in seek() shows truthful clamped delta.
- Skip intro (anime, AniSkip): pill "Пропустить опенинг" appears through OP window, click jumps to OP end, pill reappears after seeking back in. Live-action chapterless rip (The Mentalist ТВ-3): no chapters + no AniSkip coverage → pill correctly absent (data limitation, not UI bug).
- Manual Next in fullscreen: episode changes, fullscreen survives (#25). Autoplay at EOF: ended banner + countdown + advance to next episode, same dub. N-spam ×3 = exactly one episode step (#27 guard).
- PiP: enter (560px corner), Alt+Tab away → PiP stays topmost; click video → immediate pause + controls wake (#24); PiP expand button → original 1496×949 geometry restored (#2/#3); Esc exits fullscreen to pre-fullscreen geometry.
- Search: typing shows live preview with anime results; genre filter applies in Catalog (20001 → 10033 titles for боевик); year dropdown opens, Esc closes dropdown only.
- Library: counters, tabs, cards, Favorites empty state all correct.
- Settings: switches toggle and persist (toast "Сохранено"), restored net-zero after test.

Synthetic-input artifacts identified (NOT app bugs): SendKeys char events under RU layout and scancode-less keybd_event deliver no `code`, which initially looked like dead Space/K (proven by scancode-correct test + now covered by #33 fallback). One drag-seek non-landing on a remote stream (#32 era) attributed to mpv/network seek stall; subsequent drags/clicks landed correctly.

## Verification

- Every release: `npm run typecheck`, `npm run build`, `cargo check`,
  `npm run app:build` must pass before publishing.
- HUD/PiP/night fixes (#1–#4) require MANUAL retest in the running app:
  pause flash, double-tap sides, PiP enter → PiP-button expand → window
  size restored, Back-from-PiP geometry, night toggle on/off twice.
  Headless checks cannot drive the mpv surface or dock window.
