/**
 * The launch-related controls, built once and used by both Settings and the first-start dialog:
 * start with Windows, early start, the Windows colour, the selection colour and the frame rate. Each view makes its own
 * instance (so ids and handlers stay local) over the same model and the same settings path.
 */
import { t } from '../copy';
import type { Settings, SystemAccent } from '../ipc';
import type { StartupModel, StartupState } from '../model/startup';
import { Segmented } from './converter/controls';
import { el, setAttr, setText } from './dom';
import { settingRow, switchButton, type BuiltRow } from './rows';

export interface LaunchActions {
  startup: StartupModel;
  changeAccent(value: SystemAccent): void;
  changeSelection(on: boolean): void;
  changeFrameRate(value: 0 | 30 | 60): void;
}

export class LaunchControls {
  readonly autostart: BuiltRow;
  readonly fast: BuiltRow;
  readonly accent: BuiltRow;
  readonly selection: BuiltRow;
  readonly fps: BuiltRow;

  private readonly autostartSwitch = switchButton(t('set.autostart'));
  private readonly fastSwitch = switchButton(t('set.fast'));
  private readonly selectionSwitch = switchButton(t('set.selection'));
  private readonly fastMsg = el('small', { class: 'msg', role: 'status', hidden: true });
  private readonly accentSeg = new Segmented<SystemAccent>(
    [
      { value: 'off', label: t('set.accent.off') },
      { value: 'accent', label: t('set.accent.accent') },
      { value: 'all', label: t('set.accent.all') },
    ],
    t('set.accent'),
    (v) => this.actions.changeAccent(v),
  );
  private readonly fpsSeg = new Segmented<number>(
    [
      { value: 0, label: t('set.fps.display') },
      { value: 60, label: '60' },
      { value: 30, label: '30' },
    ],
    t('set.fps'),
    (v) => this.actions.changeFrameRate(v as 0 | 30 | 60),
  );

  constructor(private readonly actions: LaunchActions) {
    this.autostart = settingRow({
      icon: 'play',
      label: t('set.autostart'),
      hint: t('set.autostart.hint'),
      control: this.autostartSwitch,
    });
    this.fast = settingRow({
      icon: 'clock',
      label: t('set.fast'),
      hint: t('set.fast.hint'),
      control: this.fastSwitch,
      child: true,
    });
    this.fast.lbl.append(this.fastMsg);
    this.accent = settingRow({
      icon: 'wallpaper',
      label: t('set.accent'),
      hint: t('set.accent.hint'),
      control: this.accentSeg.root,
      stack: true,
    });
    this.selection = settingRow({
      icon: 'cursor',
      label: t('set.selection'),
      hint: t('set.selection.hint'),
      control: this.selectionSwitch,
    });
    this.selectionSwitch.addEventListener('click', () => {
      this.actions.changeSelection(this.selectionSwitch.getAttribute('aria-checked') !== 'true');
    });
    this.fps = settingRow({
      icon: 'gauge',
      label: t('set.fps'),
      hint: t('set.fps.hint'),
      control: this.fpsSeg.root,
    });
    this.autostartSwitch.addEventListener('click', () => {
      const on = this.autostartSwitch.getAttribute('aria-checked') !== 'true';
      void this.actions.startup.setAutostart(on);
    });
    this.fastSwitch.addEventListener('click', () => {
      if (this.fastSwitch.getAttribute('aria-disabled') === 'true') return;
      const on = this.fastSwitch.getAttribute('aria-checked') !== 'true';
      void this.actions.startup.setFast(on);
    });
    this.renderStartup(actions.startup.state);
    actions.startup.subscribe((s) => this.renderStartup(s));
  }

  renderStartup(s: StartupState): void {
    setAttr(this.autostartSwitch, 'aria-checked', s.autostart);
    setAttr(this.fastSwitch, 'aria-checked', s.fast);
    setAttr(this.fastSwitch, 'aria-busy', s.busy);
    setAttr(this.fastSwitch, 'aria-disabled', s.busy);
    this.fast.root.toggleAttribute('data-busy', s.busy);
    const msg =
      s.problem === 'refused'
        ? t('set.fast.refused')
        : s.problem === 'failed'
          ? t('set.fast.failed')
          : '';
    this.fastMsg.hidden = msg === '';
    setText(this.fastMsg, msg);
  }

  renderSettings(s: Settings): void {
    this.accentSeg.set(s.systemAccent);
    setAttr(this.selectionSwitch, 'aria-checked', s.systemSelection);
    this.fpsSeg.set(s.frameRate);
  }
}
