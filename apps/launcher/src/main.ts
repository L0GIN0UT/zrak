// UI fonts: the cyrillic and latin subsets of the weights the launcher uses, bundled locally (SIL OFL
// 1.1, licence shipped next to the font files, see vite.config.ts). The CSP allows fonts from 'self'
// only. The latin 600 and 700 subsets for the themes are imported by theme-view.ts.
import '@fontsource/jetbrains-mono/cyrillic-400.css';
import '@fontsource/jetbrains-mono/cyrillic-500.css';
import '@fontsource/jetbrains-mono/cyrillic-700.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import './styles/tokens.css';
import './styles/app.css';
import './styles/motion.css';
import './styles/converter.css';
import './styles/zones.css';
import './styles/library.css';
import './styles/wizard.css';
import { launchInfo, reportProbe, settingsGet } from './ipc';

// The pages are imported only after the language is set: some modules read their texts while they
// load, and the dictionary must already be the right one.
async function chooseLanguage(): Promise<void> {
  const { resolveLanguage, setLanguage, currentLanguage } = await import('./copy');
  const stored = await settingsGet()
    .then((s) => s.language)
    .catch(() => null);
  setLanguage(resolveLanguage(stored, navigator.language));
  document.documentElement.lang = currentLanguage();
}

function showFatal(text: string): void {
  const bar = document.querySelector<HTMLElement>('#notice');
  if (!bar) return;
  bar.textContent = text;
  bar.hidden = false;
}

async function main(): Promise<void> {
  if (import.meta.env.DEV && new URLSearchParams(location.search).has('mock')) {
    // Development only: a browser tab has no Tauri bridge. The branch is removed from production builds.
    const { installMock } = await import('./ipc-mock');
    installMock();
  }
  const info = await launchInfo(); // fails fast when IPC is not available (plain browser)
  try {
    await chooseLanguage();
    if (info.role === 'player') {
      document.body.classList.add('theme-page');
      const { startPlayer } = await import('./player-app');
      await startPlayer(info);
    } else if (info.role === 'theme') {
      document.body.classList.add('theme-page');
      const { startThemeWindow } = await import('./theme-window');
      await startThemeWindow(info);
    } else {
      const { startLauncher } = await import('./app');
      await startLauncher(info);
    }
  } catch (err) {
    console.error(err);
    const reason = err instanceof Error ? err.message : String(err);
    showFatal(`Could not start: ${reason}`);
    if (info.selftest) {
      await reportProbe({
        pointer: false,
        audio: false,
        wallpaper: false,
        ffmpegUnknownJobRejected: false,
        libraryThemes: 0,
        errors: [`start: ${reason}`],
      }).catch((e: unknown) => console.error(e));
    }
  }
}

main().catch((err: unknown) => {
  console.error(err);
  showFatal(`Could not start: ${err instanceof Error ? err.message : String(err)}`);
});
