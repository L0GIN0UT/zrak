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
- Tray (Russian text): caption "Обои идут: ..." (only while wallpapers run), "Открыть asci_render", "Остановить обои" (only while running), "Выйти"; double click opens. The caption uses the title the page passed (the id when started from the command line).

## Privacy copy

- Typing: "Измеряется только скорость набора. Сами клавиши не читаются и не сохраняются." (Settings adds "и никуда не отправляются".)
- Sound (drawer and Settings): "Анализируются только громкость и частотный баланс всего, что играет на компьютере, в том числе звонков. Звук не записывается, не сохраняется и никуда не отправляется."
- `settings.json` holds preferences and the last theme id only; never any input.

## Development preview

- `pnpm --filter @asci/launcher dev`, then `http://127.0.0.1:1420/?mock`. The IPC mock (`src/ipc-mock.ts`) is imported behind `import.meta.env.DEV` and is absent from the production bundle. Options: `monitors=1|2`, `fail=1`, `run=wallpaper|window`, `dialog=1`, `typing=off`.

## Fix round: defaults, mouse parity, information diet, motion

First start (product decision): sound and typing analysis are off; cursor and clicks are on. A one-time card above the theme list explains both in the privacy wording, with two switches and "Готово" (or the cross). Existing settings files keep their stored values (`firstRunDone` is false only for files without it). With a switch off, the strip in the list and the drawer show the reaction as off.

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

- One switch, one setting: Звук and Печать (and Курсор, Клики) are the same setting in the drawer, the first-run card and Settings; for sound and typing the toggle and the former master move together, so the places never disagree.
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
