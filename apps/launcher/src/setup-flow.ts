/**
 * The two halves of sharing as the page runs them: «Поделиться…» (write a `.zrak` file or an HTML
 * page) and the question that follows an incoming file («Добавить сетап?»). The files, the dialogs
 * and every check are in Rust; this decides what the sheet says and does with the answers.
 */
import { THEMES } from '@asci/themes';
import { plural, reactionList, t } from './copy';
import { setupExport, setupImportCancel, setupImportConfirm, setupShareInfo } from './ipc';
import type { ThemeItem } from './model/library';
import type { OwnView } from './model/own';
import { describeLinks, shareSizes, type SetupSummary } from './model/setup';
import { fillTemplate } from './model/setup-html';
import { setupErrorText } from './setup-errors';
import { formatBytes } from './ui/converter/format';
import { SetupDialog, type SetupDialogView } from './ui/setup-dialog';

export interface SetupFlowDeps {
  items(): readonly ThemeItem[];
  /** Show or hide the sheet (the app keeps the page behind it inert). */
  setOpen(open: boolean): void;
  /** An own entry was added: refresh the library and select it. */
  added(view: OwnView): void;
  select(id: string): void;
}

export function createSetupFlow(deps: SetupFlowDeps) {
  /** What closing the sheet must also do (forget a staged file). */
  let onClose: () => void = () => undefined;
  const close = (): void => {
    onClose();
    onClose = () => undefined;
    deps.setOpen(false);
  };
  const dialog = new SetupDialog(close);
  const show = (view: SetupDialogView): void => dialog.update(view);
  const base = (title: string): SetupDialogView => ({
    title,
    body: [],
    choices: [],
    status: null,
    closeLabel: t('share.close'),
    busy: false,
  });

  async function share(id: string): Promise<void> {
    const item = deps.items().find((i) => i.id === id);
    if (!item) return;
    const title = t('share.title', { name: item.name });
    show({ ...base(title), body: [t('share.loading')], busy: true });
    onClose = () => undefined;
    deps.setOpen(true);
    try {
      // The player is a separate chunk, read only here.
      const [info, parts] = await Promise.all([
        setupShareInfo(id),
        import('virtual:zrak-player').then((m) => m.default),
      ]);
      const weight = item.own ? item.own.style.weight : (THEMES[id]?.theme.fontWeight ?? 600);
      const page = fillTemplate(parts, { weight, themeId: item.own ? undefined : id });
      const sizes = shareSizes(info, page.length);
      const limit = (bytes: number): string => formatBytes(bytes);
      const idle = (status: SetupDialogView['status']): SetupDialogView => ({
        ...base(title),
        status,
        choices: [
          {
            label: t('share.zrak'),
            sub: sizes.zrak.ok
              ? t('share.zrak.sub', { size: formatBytes(sizes.zrak.bytes) })
              : t('share.zrak.big', { limit: limit(info.limitBytes) }),
            disabled: !sizes.zrak.ok,
            onClick: () => void run('zrak'),
          },
          {
            label: t('share.exe'),
            sub: sizes.exe.ok
              ? t('share.exe.sub', { size: formatBytes(sizes.exe.bytes) })
              : t('share.zrak.big', { limit: limit(info.limitBytes) }),
            disabled: !sizes.exe.ok,
            onClick: () => void run('exe'),
          },
          {
            label: t('share.html'),
            sub:
              info.kind === 'code'
                ? t('share.html.code')
                : sizes.html.ok
                  ? t('share.html.sub', { size: formatBytes(sizes.html.bytes) })
                  : t('share.html.big', { limit: limit(info.htmlLimitBytes) }),
            disabled: !sizes.html.ok,
            onClick: () => void run('html'),
          },
        ],
      });
      const run = async (format: 'zrak' | 'html' | 'exe'): Promise<void> => {
        show({ ...idle({ kind: 'busy', text: t('share.busy') }), busy: true });
        try {
          const done = await setupExport(
            id,
            format,
            item.name,
            format === 'html' ? page : null,
            'Zrak',
          );
          show(
            idle(
              done
                ? {
                    kind: 'done',
                    text: t('share.done', { name: done.name, size: formatBytes(done.bytes) }),
                  }
                : null,
            ),
          );
        } catch (err) {
          show(idle({ kind: 'error', text: `${t('share.failed')}. ${setupErrorText(err)}` }));
        }
      };
      show(idle(null));
    } catch (err) {
      show({ ...base(title), status: { kind: 'error', text: setupErrorText(err) } });
    }
  }

  /** An incoming file passed every check; tell the user what is in it before it is added. */
  function staged(summary: SetupSummary): void {
    const title = t('imp.title', { name: summary.name });
    const item = summary.themeId ? deps.items().find((i) => i.id === summary.themeId) : undefined;
    let body: string[];
    let known = true;
    if (summary.kind === 'builtin') {
      known = item !== undefined;
      body = item
        ? [
            t('imp.builtin', { names: listOrNone(item.reacts) }),
            ...(summary.recoloured ? [t('imp.colours')] : []),
            t('imp.noCodeBuiltin'),
          ]
        : [t('imp.unknownTheme', { id: summary.themeId ?? '' })];
    } else if (summary.kind === 'code') {
      body = [t('imp.code', { names: listOrNone(summary.reacts) }), t('imp.codeWarn')];
    } else {
      const links = describeLinks(summary.links);
      body = [
        t('imp.media', {
          kind: t(summary.kind === 'image' ? 'imp.kind.image' : 'imp.kind.video'),
          links: plural(links.count, 'link'),
          names: listOrNone(links.reacts),
        }),
        t('imp.noCode'),
      ];
    }
    const forget = (): void => void setupImportCancel(summary.token).catch(() => undefined);
    onClose = forget;
    const view: SetupDialogView = {
      ...base(title),
      body,
      closeLabel: t('imp.cancel'),
      choices: known ? [{ label: t('imp.add'), primary: true, onClick: () => void confirm() }] : [],
    };
    const confirm = async (): Promise<void> => {
      show({ ...view, busy: true });
      try {
        const done = await setupImportConfirm(summary.token);
        onClose = () => undefined;
        deps.setOpen(false);
        if (done.kind === 'media') deps.added(done.view);
        else deps.select(done.themeId);
      } catch (err) {
        onClose = () => undefined; // the shell dropped the file when it tried
        show({
          ...base(title),
          body,
          closeLabel: t('share.close'),
          status: { kind: 'error', text: `${t('imp.failed')}. ${setupErrorText(err)}` },
        });
      }
    };
    show(view);
    deps.setOpen(true);
  }

  return { dialog, share: (id: string) => void share(id), staged };
}

const listOrNone = (ids: Parameters<typeof reactionList>[0]): string =>
  ids.length > 0 ? reactionList(ids) : t('imp.noReaction');
