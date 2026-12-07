# Launcher UI: decisions where the spec is silent

Source: `design/launcher/final/SPEC.md`. These are the choices made while building slice 1.

## Scope of slice 1

- Library: working. Converter: the designed empty state only, drop zone and button disabled, one honest line that conversion arrives in a later version. Settings: only switches that act (ask on close, pause under a full-screen window, typing rate, sound analysis).
- Omitted until they do something: autostart, restore after login, battery saver, language select, the "Soon" groups, file items, the kind filter, the file drop bar, export chip.
- No real thumbnails yet: a decorative glyph picture per theme (stable per id), labelled by position only. Themes have no preview image to show.

## Behaviour

- Window: undecorated; drag, double click maximise, minimise, maximise, close go through the app's own commands (no core window plugin permissions). Resizing at the edges, snap layouts and Win+arrows rely on the native window handling and are not verified without a human.
- Theme windows (`win-N`, native frame, resizable) and wallpapers (`wall-N`) are separate webview windows loading the same page; the page learns its role from `launch_info`.
- Run control arrows (Left/Right) only move focus; Enter or Space starts. Choosing by arrow would start a window or a wallpaper as a side effect.
- Enter and Shift+Enter act only when focus is on the list, an item or the page body; on a focused button Enter keeps its native meaning.
- Default theme at first start: `eye-photo`; afterwards the last selected one (id only, in `settings.json`).
- The drawer toggles (cursor, clicks, sound, typing, sensitivity) are global, not per theme. A row stays on for a theme that does not use that input; the info block strikes through what does not reach the running theme (not used by it, or switched off).
- Sound and typing rows show "Выключено в Настройках" and are inactive while the master switch in Settings is off. The keyboard and the audio device are not read at all while off (gated in Rust).
- Sensitivity 0..100, 50 = unchanged, gain `2^((v-50)/25)` (0.25 to 4), applied to level and bands, clamped to 1.
- The peek is one reused renderer: 84 columns, 12 fps, no live input (theme at rest), 200 ms delay, 60 ms when already open. It hides on leave, scroll, click, any key, blur, Esc, tab change, clean mode, pause. With reduced motion it shows one still frame ("кадр · анимация выключена").
- Esc order: dialog (as cancel), menu (a native list closes itself; not tracked), peek, search (clear, then leave), clean mode. Nothing else: Esc never goes back and never closes the app.
- A wallpaper started on a monitor replaces the theme that ran there only after the new one shows its first frame (Rust). A failed attach keeps the old state and shows the amber banner with "Повторить" / "В окне". A vanished monitor stops its wallpapers and the status bar says so (amber) until the next start; automatic return when the monitor comes back is not implemented.
- Closing the launcher: nothing running closes the app; only theme windows keep it in the tray-less "quit with the last window" mode; wallpapers ask (tray / stop and quit / cancel, "больше не показывать"), or follow the remembered answer.
- Tray (text in the interface language, `src-tauri/src/locale.rs`): caption "Обои идут: ..." (only while wallpapers run), "Открыть asci_render", "Остановить обои" (only while running), "Выйти"; double click opens. The caption uses the title the page passed (the id when started from the command line).

## Privacy copy

- Typing: "Измеряется только скорость набора. Сами клавиши не читаются и не сохраняются." (Settings adds "и никуда не отправляются".)
- Sound (drawer and Settings): "Анализируются только громкость и частотный баланс всего, что играет на компьютере, в том числе звонков. Звук не записывается, не сохраняется и никуда не отправляется."
- `settings.json` holds preferences and the last theme id only; never any input.

## Development preview

- `pnpm --filter @asci/launcher dev`, then `http://127.0.0.1:1420/?mock`. The IPC mock (`src/ipc-mock.ts`) is imported behind `import.meta.env.DEV` and is absent from the production bundle. Options: `monitors=1|2`, `fail=1`, `run=wallpaper|window`, `dialog=1`, `typing=off`.

## Fix round: defaults, mouse parity, information diet, motion

First start (product decision): sound and typing analysis are off; cursor and clicks are on. A four-step dialog (`ui/first-setup.ts`: welcome and language, what themes react to, start-up and look, the tray) is shown while `setupDone` is false; the cross and Esc finish it. Every choice applies at once through the same settings path as Settings, and the start-up rows are shared with Settings (`ui/startup-controls.ts`). With a switch off, the strip in the list and the drawer show the reaction as off.

Reading input is gated in Rust per switch: cursor position and mouse buttons are not read while Курсор / Клики are off; the key counter is frozen (not zeroed) while typing is off and the page restarts its baseline when typing is switched on, so there is no burst.

Settings are saved as patches (only the fields the page changed), merged field by field in Rust under one lock, so the close dialog's "do not ask again" cannot be overwritten by an older copy of the page.

Closing with wallpapers running: the page must acknowledge the request within about a second; otherwise the shell applies the saved close choice (tray by default).

Drawer, descriptions and strip show only what is true for the selected theme: reactions the theme does not declare are not listed, descriptions live in `copy.ts` keyed by theme id + reaction, an unknown theme gets no description line (never another theme's text). Thumbnails are one neutral placeholder for all themes.

### Shortcut and the visible control for it

| Shortcut               | Visible control                                                                                                                                      |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| F                      | "Чистый режим" button; double click on the preview                                                                                                   |
| Esc in clean mode      | "Выйти из чистого режима" button (shows on entry and on pointer move)                                                                                |
| Ctrl ]                 | "Реакции" button (pressed = open) and the cross in the drawer header                                                                                 |
| Ctrl F, /              | search field, always visible from 9 themes; with fewer there is nothing to search, so the shortcut has no control; the cross inside the field clears |
| Enter / Shift Enter    | "В окне" / "На обоях" segments                                                                                                                       |
| Ctrl Shift W           | red "Остановить обои" button in the title bar                                                                                                        |
| Esc in the dialog      | cross in the corner, "Отмена", click on the backdrop                                                                                                 |
| Esc in search          | cross inside the field                                                                                                                               |
| Arrow keys in the list | click on a row                                                                                                                                       |

Key hints are kept only in tooltips; the status bar shows state only.

### Removed text

| Was                                                         | Why removed                                                  |
| ----------------------------------------------------------- | ------------------------------------------------------------ |
| Long hint line under the run control (about 12 variants)    | repeated the selected segment and the status bar             |
| "Предпросмотр" badge, "тема" tag, "168 × 74" on the preview | explained nothing; the grid size is a tooltip on the preview |
| Reaction strip repeated as text in the info block           | the list strip and the drawer already say it                 |
| "живое · 12 к/с" under the hover preview                    | technical trivia                                             |
| Shortcut legend in the status bar, key chips on buttons     | tooltips only                                                |
| Eye-specific reaction hints for every theme                 | untrue for other themes; now per theme                       |
| Empty-library paragraph, converter drop zone wording        | the title and one action are enough                          |

### Motion

Tokens in `tokens.css`: `--t-hover-in` 120, `--t-hover-out` 200, `--t-press` 70, `--t-enter` 180, `--t-exit` 130, `--t-page` 140, `--t-move` 200, `--t-layout` 260 ms; curves `--ease-out`, `--ease-in-out`, `--ease-drawer`, `--ease-spring` (switch thumb only). Rules live in `styles/motion.css`; helpers in `ui/motion.ts`. One sliding indicator each for the run control, the tabs and the list selection; the drawer and clean mode move the preview by FLIP (the renderer is resized once, not per frame). Reduced motion: durations 1 ms and no transforms.

## Design review round

- One switch, one setting: Звук and Печать (and Курсор, Клики) are the same setting in the drawer, the first-start dialog and Settings; for sound and typing the toggle and the former master move together, so the places never disagree.
- Reactions a theme does not declare are not drawn anywhere (strip, drawer). A switched-off reaction is dimmed with the tooltip "Выключено". The list line "реагирует на: …" lists only reactions that are on and is dropped when it does not fit.
- When a theme's main reaction is off (Сигнал without sound, Дождь without typing) the info block says so once, with a "Включить" button.
- Run control: fixed-width segments; accent only while something runs; "Остановлено" is quiet; when idle "На обои" carries an accent outline. The monitor lives in the select and the status line.
- Thumbnails are real stills of each theme, rendered once on start-up in the background (one theme every ~150 ms) and kept in memory; a theme whose still fails has no thumbnail.
- Clean mode: panels fade as still copies while the preview does its FLIP; on exit they fade back in above it. The exit button is always faintly visible in the corner, full on entry and on pointer move; the active "Библиотека" tab also leaves clean mode.
- At 1100 px and narrower the open drawer replaces the list column.

## Time of day and PC load

- Two more global reactions, both on by default: «Время суток» (a clock read on the page, eased about once a second, never jumps, also not across midnight) and «Нагрузка ПК» (CPU, or the busier of CPU and GPU, smoothed in Rust, one number). They are in Settings under «Реакции на компьютер» and in the drawer only for themes that declare `time` / `load` in `reacts` (none yet). One short privacy line with «Подробнее»: only a clock and a load percentage, nothing about what the user does.
- Rust side: `sysload.rs` samples once a second, only while the page asks and the switch is on (it stops 4 s after the last request); `--no-load` (always available) turns it off. The GPU part uses the `GPU Engine` performance counters and is simply absent if they are missing. No process is started and nothing per process is read.
- Themes get `dayPhase` / `load` in `ThemeInput` only when the switch is on; `daylight(dayPhase)` in `@asci/themes` gives a night-to-day scalar. Mock: `?mock&day=0.8`; playground: `?day=` and `?load=` feed fixed values.

## Converter: how it is wired

- One screen, one renderer. `ui/converter/view.ts` (`ConverterView`) owns the screen; `createBackend()` in `convert/backend.ts` gives it the real backend (`tauri-backend.ts`) in the app and the mock only in a dev browser tab (`?mock`, `?mock=ui` for the designed test cases). The export renders through `ui/converter/frame-renderer.ts` (`createExportRenderer`), the only `FrameRenderer` implementation; the preview (`preview.ts`) and the export both take their look from `renderConfig(settings, frame, fit)` in `style-model.ts`, so palette, grid, effects, fit and background cannot drift apart. The renderer sizes itself with `normalizeSize` (an odd MP4 side is cut by one pixel), the same function the backend uses.
- Preview source: `SourceInfo.previewUrl` (custom `asciprev` protocol, Range and CORS headers from Rust, `crossOrigin = 'anonymous'` before the WebGL upload).
- Photo: formats `png` (transparent or flat) and `jpg`; the panel shows no frame rate, sound or trim. Targets: "Соцсети" (PNG), "Монтаж" (PNG with transparency), "JPG".
- Estimates: `estimate()` returns `bytes` plus `bytesLow` / `bytesHigh`; the button and the summary show a range ("≈ 30–80 МБ") when the spread is wide. From about 1 GB (high estimate) a warning shows the free space of the drive the save dialog opens on (`convert_free_space`); after the save dialog the exact drive is checked again and a too-small disk fails early with `no-space`.
- Error codes: every code in `ERROR_CODES` (`convert/spec.ts`) has `ex.err.<code>` in `copy.ts`; `copy-errors.test.ts` fails when one is missing.
- Closing during an export: the window cross and the tray's "Quit" open the "Идёт экспорт" dialog (wait / cancel the export and close / stay). Switching tabs never stops an export; the status bar shows it. A wallpaper keeps running.
- Layout: the export box is one row of targets plus a collapsed "Размер, кадры, звук" disclosure, so palette, detail, symbols and weight stay visible at 1280×800 without scrolling (at 960×600 the style list scrolls).

## Converter: checks

- Unit tests: `pnpm test` (format, targets, estimate, error copy, state machine).
- Screens: start `pnpm --filter @asci/launcher dev` and open `http://localhost:1420/?mock=ui&tab=converter&cv=ready|exporting|done|failed&case=photo|worst&free=<GB>&dialog=export`.
- Unattended end to end: `scripts/build-convert-check.ps1` (spike exe, own target dir), then `scripts/convert-check.ps1 -Exe <exe> [-Scenario formats|edge|cancel|exit|kill|folder|source|preview|screen|all]`. The `screen` scenario mounts the real `ConverterView` inside the check window, takes the source and output from the check command instead of the native dialogs, clicks a palette and a target, exports, and compares the exported PNG byte for byte with the preview's pixels for the same size (`Preview.captureAt`). Nothing captures the screen.

## Converter: needs a human

- The native open/save dialogs, drag and drop of a file onto the window, and Explorer's "show in folder".
- How the ASCII looks (preview and file) on a real photo and a real clip; the checks prove that the pictures agree and are not blank, not that they are good.
- The close dialog with a real export running (the logic is tested, the native close event is not driven unattended).

## Own photos and videos in the library

- "Добавить своё…" (list footer, Ctrl Shift O) opens the native picker; the file becomes a card with a real thumbnail, runs like any theme (preview, "В окне", "На обои"). The path is stored only in `settings.json` (`own`, written by Rust, never sent to a page; pages get `OwnView`s with a `missing` flag). `own_open` makes a pinned source token from the stored path, served by the `asciprev` protocol to the launcher and to theme windows alike.
- A card has a cross (remove, with "Вернуть" for 8 s) and, when the file is gone, "нет файла": the preview shows a banner with "Найти файл…" / "Убрать из библиотеки"; running is disabled until relinked.
- The look (palette, density, symbols, weight, fit) is edited in the drawer ("Вид") and saved per entry. A running theme window or wallpaper picks a changed look up at its next start.
- Reactions are an editable list of links, see "Reaction links" below (replaces the former fixed mapping). Video loops muted; sound is never played.

## Reaction links (own photos and videos)

- A link is `{ id, source, target, amount -1..1, smooth 0..3 s, enabled }` (`model/reactions.ts`, pure). Sources: pointer X / Y, click (impulse falling over 0.7 s), sound, bass / mid / treble (bands 0-7 / 8-21 / 22-31, level when no spectrum), typing, daylight, PC load, battery. Targets: shift X / Y, zoom, brightness, detail, glitch (impulse), tear, split, scan, night tint, grid density (steps of x1.25, hysteresis). Evaluation per frame: contribution per link (negative amount inverts: `1 - v`, or `-v` for the pointer), critically damped smoothing, sum per target, clamp. No links = the plain picture.
- Glitch is an impulse: it fires when its input rises 0.25 above its slow average (min 0.3, 0.15 s apart), then plays the engine's 0.7 s burst. A steady loud level or a falling click never re-fires.
- Stored per entry in `settings.json` (`links`, `null` = never edited, validated field by field in Rust, damaged = reset to `null`). `null` reads as the "Живой" list = the old fixed mapping, so nothing changes after an upgrade. Edits show at once; the file is written 300 ms after the last change. Theme windows and wallpapers read the list at their next start.
- Ready sets replace the list in one action with a "Вернуть" line (Спокойный, Музыка, Печать, Живой); the one that equals the list is pressed.
- Drawer section «Реакции» (own cards only): a card per link with the event and the parameter on two lines, a live bar of the event (transform only, one rAF loop while the drawer is open and the preview runs), strength slider with a number, smoothness (резко 0 / мягко 0.3 / плавно 1.2 s, seconds in the tooltip), a switch and a cross. A source whose global switch is off shows «выключено» with the reason instead of a bar and its link does nothing. The card's "реагирует на" strip lists only what the enabled links use.
- `.collapse` without `data-open` is closed now (converter.css, loaded later, had made it open: the unused "Включить" button and "Вернуть" line showed).

## Performance and layout fixes

- Frame cap setting "Частота кадров" (monitor / 60 / 30, default 60) for the preview, theme windows and wallpapers; the pointer poll follows it. The launcher preview drops to 30 when the window is unfocused or the theme runs elsewhere. The hover mini-preview releases its WebGL context 3 s after the last hover. The canvas backing store is capped (DPR 1.5, 2.4 MP).
- In the launcher a click counts for the theme only when it lands on the picture (preview or clean mode); wallpapers and theme windows keep every click.
- Drawer: thin scrollbar, extra right padding; the time and load rows share one privacy note whose text names only what is shown.

## Autostart, battery saver, sleep and lock

- «Запускать вместе с Windows» is not a stored setting: `autostart.rs` writes or deletes the value `Zrak` (`"<exe>" --autostart`) in `HKCU\...\Run`; the switch shows the real state, read again when the Settings tab opens. A switch-off made in Task Manager (`StartupApproved\Run`, odd first byte) counts as off; turning it on here clears that mark. `--autostart` starts hidden (tray only) and brings back the wallpapers of the last session (`lastWallpapers` in `settings.json`: theme ids and monitor numbers, never sent to a page).
- Battery saver: `power.rs` reads `GetSystemPowerStatus` every ~5 s from the monitor thread. On battery, «30 кадров в секунду» (default on) caps previews, theme windows and wallpapers; «Остановить обои при заряде ниже» (off / 10 / 20 / 30 %, default 20) pauses wallpapers through the existing pause path. The shell pushes `{capped, stopped, charge}` to every page (`window.__asciPower`, repeated every 5 s); the status bar says so only while it changes something (no note when the cap is already 30).
- Lock, display off and sleep: every window is paused while the session is locked or the display is off (independent of «Пауза под полноэкранным окном»); after unlock, display on or a gap of 8 s between monitor ticks (sleep) `recover` re-attaches wallpapers that lost their parent.
- Inputs `battery` (0..1, absent without a battery or when off; default on) and `focus` (0 desktop / 1 an application, eased 400 ms; default off) are in `LiveInput` and `pointer_sample`; `ThemeInput` does not carry them yet. Settings, section «Реакции на компьютер», each with a one-line privacy note.

## Zones on a wallpaper

- One wallpaper window per monitor as before; inside it `zone-wall.ts` keeps one canvas and renderer per zone and one frame loop for all (`ThemeView` with `driven`). An empty zone has no view at all, so nothing renders for it. With several running zones each canvas gets its share of the 2.4 MP budget by area (`zoneBudget`). The pointer is mapped per zone (canvas box inside the window), and every press counts for every zone, as for a whole wallpaper.
- Layouts live in `settings.json` as `zones` (key = 1-based monitor number, like `lastWallpapers`; validated in Rust). The wallpaper page reads its monitor's entry from the settings events, so layout and zone themes change live without a new window. No entry = today's single theme.
- UI: the «Зоны» button beside the monitor select opens the panel (closed by default; a stored split layout opens it at start). Layout picker, miniature with draggable dividers (arrow keys 5 %, Shift 10 %, Home/End), a click selects a zone, the cross empties it. Assignment: «На обои» puts the selected theme into the selected zone and starts the layout, or follows live when the wallpaper already runs; no separate assign button, and browsing the library never changes a wallpaper.
- Stopping a theme empties every zone that runs it; a monitor whose zones end up empty loses its wallpaper. The shell keeps a wallpaper whose zones still hold a theme when the theme it was started under is stopped (the tray caption and the close dialog may still name that starting theme). "Все мониторы" has no panel; it puts the theme into a free zone of every monitor that has a layout.
- Dev preview: `?mock&zones=cols|rows|main-side|grid`.

## Sharing a setup

- «Поделиться…» sits in the info row of every theme (own or built-in; disabled while an own file is missing). The sheet shows both ways with their size before anything is written: «Файл сетапа (.zrak)» and «HTML-страница»; one that is over its limit (200 MB file, 64 MB page) is disabled and says so. The save dialog and the write are Rust's (`setup_export`); the page only hands over the id, and for the page the template (`setup-flow.ts`, `model/setup-html.ts`).
- «Добавить своё…» and a `.zrak` dropped on the launcher window go through `setup::stage` (all checks in Rust), then the sheet «Добавить сетап?» says what is inside («Картинка, 6 связей. Реагирует на: …», «Кода внутри нет»). Nothing is copied before «Добавить в библиотеку». A built-in setup only selects the theme (an unknown id says to update). Failures use `setup.err.*` (every code has a sentence, tested).
- The player is a separate script built from `src/player/main.ts` by `vite-player.ts` (module `virtual:zrak-player`, its own chunk, read only when the sheet opens). Browser check without the app: `node scripts/check-html.mjs [chrome|edge]` (builds the player, writes two pages through the Rust writer, opens both from `file://`, checks errors, requests, a lit canvas and that a pointer event changes the picture). Format: `docs/setup-format.md`.
- Imported media stays in `<app config>/setups/` after the entry is removed from the library (not cleaned up yet).
- Dev preview: `?mock&zrak=1` makes the picker answer with a setup file; `&big` makes the share sizes large.

## Code themes and shared programs

- A code theme is one `.js` file («Добавить своё…» takes `.zrak`, `.js`, pictures and video). Both a `.js` and a `.zrak` with code go through the same confirm sheet: it says plainly that there is code, that it runs isolated (no files, no network, no view of what is typed) and lists what the manifest declares; nothing is evaluated before the button is pressed, not even to read `reacts` (a bare `.js` declares them on its first line as JSON, which is parsed, never run). The theme only receives the inputs it declared, so the list on the card is true.
- The code runs in an invisible frame with `sandbox="allow-scripts"` and its own policy; a theme that does not answer (250 ms per frame, 3 s to start), throws or sends nonsense is stopped, the last picture stays under a short message with «Перезапустить» and, in the library, «Удалить». A code card has no «Вид» block and no link editor (nothing to restyle), and no thumbnail (running code for a thumbnail is not worth it).
- HTML export of a code theme is disabled in the share sheet with one line saying why. «Файл сетапа» and «Программа (.exe)» work.
- The program (`.exe`) is a window with the system frame and one setup in it. A small bar appears when the pointer moves or a control has focus: sound and typing switches (both off, and they say so until switched on), «На весь экран» (F11, Esc leaves it), «На обои» / «Вернуть обои», «Закрыть». The tray icon is created only when the wallpaper is asked for (it is the way out of wallpaper mode); closing the window ends the program and its wallpaper.

## Languages (Russian, English)

- Texts live in dictionaries: `ru` in `src/copy.ts`, `en` in `src/copy-en.ts` (also theme names, descriptions, per-reaction lines and plural forms). `en` is typed `Record<CopyKey, string>`: a key missing from either language, or an extra one, fails `pnpm typecheck`. Keep the same `{placeholders}` in both (a test checks it).
- Add a string: add the key to `ru`, then to `en`, use `t('key', { name })`. Counted nouns go through `plural()` (add the noun to `Noun` and to both forms tables). Numbers with a decimal part use `formatDecimal()`, never `.replace('.', ',')`. A new theme needs a name, description and reaction lines in both languages (`copy-themes.test.ts`, `copy-i18n.test.ts`).
- Add a language: extend `Lang`/`LANGS`, add a dictionary, forms and theme tables, the entry in Settings, and a branch in `locale.rs` (tray, native messages). `resolveLanguage` decides from the system locale at first start (`ru*` is Russian, the rest English); the choice is stored in `settings.json` (`language`).
- No text outside the dictionaries: `src/i18n-sources.test.ts` rejects Cyrillic in other TypeScript sources and in Rust outside `locale.rs` (comments and `#[cfg(test)]` modules excepted; `dev-backend.ts` holds stress-test file names, `copy-en.ts` the native language names).
- Switching: the page modules are imported only after the language is set (`main.ts`). Changing it in Settings stores it, then reloads the launcher window (the Settings tab opens again); it is refused with a notice while an export runs. Theme windows, wallpapers and players already open keep the language they started with until they are reopened. The tray menu follows at once (Rust).

## Release slice: installer, ffmpeg, updates, About

- Name and identity: product `Zrak`, installed program `Zrak.exe` (`mainBinaryName`; the cargo package is still `asci-launcher`), identifier `dev.zrak.app`, version `0.1.0` edited only in `apps/launcher/package.json` (`tauri.conf.json` points at it, `Cargo.toml` is kept equal and `pnpm release` refuses a drift).
- The settings folder follows the identifier. On the first start under `dev.zrak.app` the old `dev.asci-render.launcher` folder is copied over (settings, setups; paths into the old folder are rewritten; the old folder stays), `src-tauri/src/migrate.rs`.
- ffmpeg is the user's own install (not shipped). The converter looks for it when it opens and again when the window regains focus while it is missing. Missing: a card above the export box («Для экспорта нужен ffmpeg», one line how to get it, «Указать путь…», «Проверить снова»); the export button is disabled, photos still open and preview (their size is read from the file header, `imagehead.rs`), video says why it cannot open. The chosen `ffmpeg.exe` is validated by running `-version` for it and the `ffprobe.exe` beside it, then stored in `settings.json` (a path: never sent to the page).
- The uninstaller asks the running copy to quit the normal way (`Zrak.exe --quit-running`, `quit_signal.rs`: a named event per exe path, so a portable copy elsewhere is not touched); the exit handler puts the wallpaper windows back. Anything that does not answer is stopped by the standard check. Hooks: `src-tauri/windows/hooks.nsh`.
- Settings gained «Обновления» (switch «Проверять обновления», on by default; the status line; «Проверить сейчас» appears only when updates are switched on) and «О программе» (version, licence, repository as selectable text, third-party notices on demand). Until a release has an update endpoint and a signing key the line says «Обновления появятся с первым публичным релизом.» and nothing touches the network. Switching it on: `docs/release.md`.
- Settings is read by the page only through `about_info`, `updater_status`, `updater_check`, `updater_install`, `ffmpeg_detect`, `ffmpeg_pick_path`; none takes a path from the page.
