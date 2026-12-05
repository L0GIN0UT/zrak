# Zrak

[Русская версия](README.ru.md)

Zrak is a Windows desktop tool that does two things:

- **Converter** — turns a video or a photo into ASCII animation and exports it: MP4, ProRes 4444 with alpha, PNG sequence, GIF, PNG / JPG for a single image.
- **Live themes** — interactive ASCII scenes that react to what happens on the PC (cursor, clicks, system sound, typing rate, time of day, PC load), in a window or as the desktop wallpaper under the icons.

Free and open source (MIT).

> **Status: early development.** There is no installer and no release yet. The app builds and runs from source; things change quickly. Progress is tracked in [docs/diagrams/01-roadmap.md](docs/diagrams/01-roadmap.md) and [docs/roadmap.md](docs/roadmap.md) (both in Russian).

## Privacy

Privacy is a product feature:

- from the keyboard the app takes only a typing-rate number, in memory — never which keys were pressed;
- system sound is reduced to level and spectrum values — nothing is recorded;
- nothing about your input is written to disk or sent anywhere; there is no telemetry and no network access from the app's page;
- every input source can be switched off, and a switched-off source is not polled.

## Themes

`eye`, `eye-photo`, `signal`, `swarm`, `skull`, `statue`, `rain`. A theme is plain data plus pure functions: it receives smoothed input values and draws character cells — no DOM, timers, clock, randomness or network.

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
- ffmpeg is an external program the user installs; it is not distributed with Zrak.

## License

[MIT](LICENSE)
