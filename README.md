# Zrak

[Русская версия](README.ru.md)

Zrak is a Windows desktop tool that does two things:

- **Converter** — turns a video or a photo into ASCII animation and exports it: MP4, ProRes 4444 with alpha, PNG sequence, GIF, PNG / JPG for a single image.
- **Live themes** — interactive ASCII scenes that react to what happens on the PC (cursor, clicks, system sound, typing rate, time of day, PC load), in a window or as the desktop wallpaper under the icons.

Free and open source (MIT).

> **Status: early development.** Ready builds are on the [Releases](https://github.com/L0GIN0UT/zrak/releases) page; things change quickly. Progress is tracked in [docs/diagrams/01-roadmap.md](docs/diagrams/01-roadmap.md) and [docs/roadmap.md](docs/roadmap.md) (both in Russian).

## Privacy

Privacy is a product feature:

- from the keyboard the app takes only a typing-rate number, in memory — never which keys were pressed;
- system sound is reduced to level and spectrum values — nothing is recorded;
- nothing about your input is written to disk or sent anywhere; there is no telemetry and no network access from the app's page;
- every input source can be switched off, and a switched-off source is not polled.

## Themes

`eye`, `eye-photo`, `signal`, `swarm`, `skull`, `statue`, `rain`, `blackhole`, `serpent`, `eyewall`. A theme is plain data plus pure functions: it receives smoothed input values and draws character cells — no DOM, timers, clock, randomness or network.

## Library, colours and cursors

- **Library.** Themes are cards in a grid, with search, filters (All / Built-in / Mine) and sorting. The panel on the right shows the selected theme: a live preview, run in a window or as wallpaper, monitors and zones, sharing, the lock screen and the reactions. «Expand» enlarges the preview. Your own themes can be renamed (F2 or the pencil icon).
- **Colour of built-in themes.** Scheme colour offers six ready sets (Carmine, Amber, Ice, Acid, Mono, Ultra) or any colour; black, white and greys stay. «Advanced» sets shadows, main tone, highlights and background separately. The scheme is saved per theme and used in the preview, windows, wallpaper, zones, setups and HTML export. It is not offered for `rain`, code themes and your own files.
- **Colour of your own photos and videos.** The palette «Custom» takes dark, mid and light tones and a background. For «File colours» you can also set hue (−180…180°) and saturation (0…200 %).
- **Reactions of your own themes.** Six switches turn on ready effects: the picture drifts after the cursor, clicks give glitches, bass pumps brightness, highs drive the bands, typing tears rows, and night makes it darker and colder. One strength control scales all of them. The link editor is under «Advanced: own links».
- **Cursors.** Three cursor sets are drawn by the program (Glyph, Blade, Reticle) and tinted by the wallpaper colour. You can also load a downloaded cursor pack: a `.zip` archive or a folder with `.cur` / `.ani` files. Imported files are not handed to Windows as they are: Zrak decodes the pictures within strict limits and writes its own files. While a wallpaper runs, the cursors are replaced; when the last wallpaper stops or Zrak quits, your own cursors come back. Windows settings are not changed. Choose the set in Settings («Cursor look») or per theme in the panel.

## Wallpaper

- **Any screen.** The picture fills the whole screen whatever its shape, without bars at the edges. On 16:9, 16:10 and 3:2 a built-in theme is seen whole; on wider screens and in narrow zones some rows or columns stay outside, equally on both sides.
- **Several monitors.** Each monitor has its own wallpaper, and a monitor can be split into zones. A wallpaper follows the cursor and counts clicks only on its own monitor: when the cursor leaves for the next one, the gaze glides back to rest.
- **Windows background.** The wallpaper works with a picture and with a slideshow as the desktop background in Personalisation. The desktop icons stay on top. The Windows background is not changed and is back when the wallpaper stops.
- **Lock screen.** «To lock screen» gives the Windows lock screen one still frame of the theme. Nothing moves there: Windows draws that screen itself and takes only a picture from a program.

## Install

Download `Zrak_<version>_x64-setup.exe` from the repository's Releases page and run it. It installs for the current user only (no administrator rights), the installer is available in English and Russian, and Zrak can be removed in Windows Settings, Apps; the data folder is deleted only if you tick the checkbox on the uninstall screen. A portable zip (`Zrak-<version>-portable-x64.zip`) is published next to it. Windows 10 or 11 is required; the WebView2 Runtime is downloaded by the installer if it is missing.

**SmartScreen.** The installer is not code-signed yet, so Windows SmartScreen may show "Windows protected your PC" when you start it. That is expected for an unsigned program: choose "More info", then "Run anyway". To be sure the file is the one that was published, compare `Get-FileHash <file>` with the SHA-256 in `SHA256SUMS.txt` next to the download.

**ffmpeg.** Exporting needs `ffmpeg` and `ffprobe`, which are not included. If they are missing, the converter offers to download one pinned Windows build after you agree (SHA-256 checked, kept in Zrak's data folder), or you can point to your own `ffmpeg.exe` or put it on `PATH`. Photos preview without it.

**Updates.** Zrak can check GitHub Releases for a new version at start (Settings, off with one switch) and install it when you confirm. Nothing else is sent.

## Build from source

Requirements: Windows 10 / 11, Node 24, pnpm, Rust (stable, MSVC toolchain) with the Visual Studio C++ build tools, the WebView2 runtime, and `ffmpeg` + `ffprobe` on `PATH` (used for export; not bundled).

```
pnpm install
pnpm dev:app        # launcher in development mode
pnpm build:app      # release exe without an installer
```

Other commands:

| Command | What it does |
|---|---|
| `pnpm dev` | engine playground in the browser (http://localhost:5173) |
| `pnpm lint` / `pnpm typecheck` / `pnpm test` | checks for the TypeScript packages |
| `pnpm lint:app` / `pnpm test:app` | checks for the Rust side |
| `pnpm build` | build the packages |
| `pnpm release` | checks, release build, installer and portable zip with SHA-256 sums (see [docs/release.md](docs/release.md), Russian) |

## Layout

| Path | What is there |
|---|---|
| `packages/engine` | render engine: TypeScript + WebGL2, no runtime dependencies; the same code renders preview and export |
| `packages/themes` | the themes and their shared helpers |
| `apps/launcher` | the desktop app: Tauri 2 (Rust) + TypeScript |
| `apps/playground` | development harness for the engine and themes |
| `docs` | roadmap, reference notes, diagrams (Russian) |

## Third-party material

- JetBrains Mono — SIL Open Font License 1.1.
- Theme pictures and 3D scans are CC0 or public domain; sources and licences are listed in the `ASSETS.md` next to each theme (`packages/themes/src/*/ASSETS.md`).
- ffmpeg is an external program; it is not distributed with Zrak. If you ask for it, Zrak downloads a pinned GPL v3 build from its public release page.
- The full list of components and their licenses is `THIRD-PARTY.md` (generated by `pnpm third-party`, shipped in the installer, shown in Settings, About).

## License

[MIT](LICENSE)
