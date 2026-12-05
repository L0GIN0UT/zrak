/**
 * Every string of the launcher UI, in one place. Russian now; a second language is another
 * dictionary with the same keys. `{name}` marks a value to insert. Plurals use `plural()`.
 */

const ru = {
  appName: 'asci_render',
  // title bar
  'tab.library': 'Библиотека',
  'tab.converter': 'Конвертер',
  'tab.settings': 'Настройки',
  'win.stopWallpaper': 'Остановить обои',
  'win.stopWallpaper.title': 'Остановить обои (Ctrl Shift W)',
  'win.minimize': 'Свернуть',
  'win.maximize': 'Развернуть',
  'win.restore': 'Восстановить',
  'win.close': 'Закрыть',
  'common.dismiss': 'Скрыть',
  'common.more': 'Подробнее',
  'common.less': 'Свернуть',
  // library
  'lib.title': 'Темы',
  'lib.search': 'Найти',
  'lib.search.title': 'Найти в библиотеке (Ctrl F)',
  'lib.search.clear': 'Очистить поиск',
  'lib.noResults.title': 'Ничего не найдено',
  'lib.noResults.body': 'В библиотеке нет «{query}».',
  'lib.noResults.reset': 'Сбросить поиск',
  'lib.empty.title': 'В библиотеке пусто',
  'lib.empty.action': 'К конвертеру',
  'lib.empty.canvas': 'Здесь появится тема.',
  'lib.stage': 'Предпросмотр',
  'lib.tag.window': 'в окне',
  'lib.tag.wallpaper': 'на обоях',
  'lib.tag.wallpaperOn': 'на обоях · монитор {n}',
  'lib.listens': 'реагирует на: {names}',
  'lib.reactsOn': 'Реагирует на: {names}',
  // preview
  'preview.size': 'Сетка {cols} × {rows} символов',
  'preview.clean': 'Чистый режим',
  'preview.cleanTitle': 'Показать только картинку (F)',
  'preview.cleanExit': 'Выйти из чистого режима',
  'preview.cleanExitTitle': 'Выйти из чистого режима (Esc)',
  'preview.reactions': 'Реакции',
  'preview.reactionsTitle': 'Показать или скрыть панель реакций (Ctrl ])',
  // run control (segments are states; the tooltips say what a click does)
  'run.group': 'Запуск темы',
  'run.stopped': 'Остановлено',
  'run.window': 'В окне',
  'run.wallpaper': 'На обоях',
  'run.toWindow': 'В окно',
  'run.toWallpaper': 'На обои',
  'run.attaching': 'Ставлю…',
  'run.title.stop': 'Остановить тему',
  'run.title.window': 'Открыть в окне (Enter)',
  'run.title.wallpaper': 'Поставить на обои (Shift Enter)',
  'run.monitor': 'Монитор для обоев',
  'run.monitor.n': 'Монитор {n}',
  'run.monitor.primary': 'Монитор {n} (основной)',
  'run.monitor.all': 'Все мониторы',
  // errors
  'fail.title': 'Не удалось поставить на обои',
  'fail.body': 'Рабочий стол не изменён.',
  'fail.retry': 'Повторить',
  'fail.window': 'Открыть в окне',
  'fail.dismiss': 'Скрыть сообщение',
  'fail.windowStart': 'Не удалось открыть окно темы',
  // status bar
  'status.wallpaper': 'Обои: {theme}',
  'status.wallpaperMon': 'Обои: {theme} · монитор {n}',
  'status.window': 'В окне: {theme}',
  'status.idle': 'Ничего не запущено',
  'status.failed': 'Обои не поставлены',
  'status.attaching': 'Ставлю на обои…',
  'status.monitorLost': 'Монитор {n} отключён, обои на нём остановлены',
  // drawer
  'drawer.label': 'Реакции',
  'drawer.close': 'Закрыть панель',
  'drawer.cursor': 'Курсор',
  'drawer.clicks': 'Клики',
  'drawer.clicks.hint': 'Помехи при щелчке',
  'drawer.audio': 'Звук',
  'drawer.sensitivity': 'Чувствительность',
  'drawer.sensitivity.number': 'Чувствительность, число',
  'drawer.typing': 'Печать',
  'drawer.time': 'Время суток',
  'drawer.load': 'Нагрузка ПК',
  'drawer.off': 'Не читается',
  'drawer.offInSettings': 'Выключено в Настройках',
  'rx.offSr': 'выключено',
  'rx.offTitle': 'Выключено',
  'rx.noneTitle': 'Тема на это не реагирует',
  'drawer.settingsLink': 'Настройки',
  'drawer.wallpapers': 'Обои',
  'drawer.pause': 'Пауза под полноэкранным окном',
  'drawer.pause.hint': 'Игры и видео не тормозят',
  // privacy: a short line, the full sentence behind "Подробнее"
  'privacy.typing': 'Только скорость, не клавиши.',
  'privacy.typingFull':
    'Измеряется только скорость печати. Сами клавиши не читаются, не сохраняются и никуда не отправляются.',
  'privacy.audio': 'Только громкость и частоты.',
  'privacy.audioFull':
    'Анализируются только громкость и частотный баланс всего, что играет на компьютере, в том числе звонков. Звук не записывается, не сохраняется и никуда не отправляется.',
  'privacy.clock': 'Только часы и процент нагрузки.',
  'privacy.clockFull':
    'Читается только системное время и общая загрузка процессора и видеокарты в процентах. Ни процессы, ни окна, ни ваши действия не читаются, ничего не записывается и никуда не отправляется.',
  'privacy.first': 'Только громкость и скорость печати, не клавиши.',
  'privacy.firstFull':
    'Анализируются только громкость и частоты звука и скорость печати. Клавиши не читаются, ничего не записывается, не сохраняется и никуда не отправляется.',
  // a theme whose main reaction is switched off
  'main.off.audio': 'Звук выключен — тема идёт на собственной анимации',
  'main.off.typing': 'Печать выключена — тема идёт на собственной анимации',
  'main.enable': 'Включить',
  // first run
  'first.title': 'Звук и печать выключены',
  'first.body': 'Включите, чтобы темы на них реагировали.',
  'first.done': 'Готово',
  'first.dismiss': 'Закрыть',
  // converter
  'conv.title': 'Конвертер пока недоступен',
  'conv.body': 'Он появится в одной из следующих версий.',
  'conv.back': 'К библиотеке',
  // settings
  'set.title': 'Настройки',
  'set.askClose': 'Спрашивать при закрытии окна, если идут обои',
  'set.askClose.hint': 'Иначе окно сворачивается в трей.',
  'set.pause': 'Пауза под полноэкранным окном',
  'set.pause.hint': 'Чтобы обои не тормозили игры и видео.',
  'set.privacy': 'Приватность',
  'set.typing': 'Печать',
  'set.audio': 'Звук',
  'set.time': 'Время суток',
  'set.load': 'Нагрузка ПК',
  'set.reactions': 'Реакции на компьютер',
  'set.wallpapers': 'Обои',
  'set.window': 'Окно',
  'set.privacy.note': 'Выключенные реакции не читаются вообще.',
  // dialogs
  'close.title': 'Закрыть окно?',
  'close.body': 'Сейчас идут обои: {themes}.',
  'close.tray': 'Свернуть в трей (обои продолжат работать)',
  'close.quit': 'Остановить обои и выйти',
  'close.cancel': 'Отмена',
  'close.remember': 'Больше не спрашивать',
  // reactions
  'rx.pointer': 'Курсор',
  'rx.click': 'Клики',
  'rx.audio': 'Звук',
  'rx.typing': 'Печать',
  'rx.time': 'Время суток',
  'rx.load': 'Нагрузка ПК',
  // peek
  // generic
  'a11y.themeList': 'Библиотека',
  'a11y.stage': 'Предпросмотр',
  'a11y.selectedTheme': 'Выбранная тема',
  'notice.prefix': 'Сообщение',
} as const;

export type CopyKey = keyof typeof ru;
export type Dictionary = Readonly<Record<CopyKey, string>>;

const DICTIONARIES: Readonly<Record<string, Dictionary>> = { ru };
let active: Dictionary = ru;

/** Switches the interface language; unknown languages keep the current one. */
export function setLanguage(lang: string): void {
  active = DICTIONARIES[lang] ?? active;
}

export type CopyParams = Readonly<Record<string, string | number>>;

/** The string for `key` with `{name}` placeholders filled from `params`. */
export function t(key: CopyKey, params?: CopyParams): string {
  const text = active[key];
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const v = params[name];
    return v === undefined ? whole : String(v);
  });
}

/** Russian plural forms of the nouns the UI counts. */
const FORMS = {
  theme: ['тема', 'темы', 'тем'],
  file: ['файл', 'файла', 'файлов'],
  monitor: ['монитор', 'монитора', 'мониторов'],
  symbol: ['символ', 'символа', 'символов'],
} as const;

export type Noun = keyof typeof FORMS;

const rules = new Intl.PluralRules('ru');

/** "1 тема", "2 темы", "5 тем" (Intl.PluralRules, not hand-written remainders). */
export function plural(n: number, noun: Noun): string {
  const forms = FORMS[noun];
  const form = rules.select(n);
  const word = form === 'one' ? forms[0] : form === 'few' ? forms[1] : forms[2];
  return `${n} ${word}`;
}

// --- theme names and descriptions ----------------------------------------------------------------

/** Display names by theme id; a theme without an entry shows the name it registers. */
const THEME_NAMES: Readonly<Record<string, string>> = {
  'eye-photo': 'Глаз — фото',
  eye: 'Глаз — классика',
  signal: 'Сигнал',
  rain: 'Дождь',
  swarm: 'Рой',
  statue: 'Статуя',
  skull: 'Череп',
};

/** What each theme is, one sentence. Only what the theme really does; no entry, no sentence. */
const THEME_DESCRIPTIONS: Readonly<Record<string, string>> = {
  'eye-photo': 'Красный глаз из фотографии: следит за курсором, рвётся помехами при щелчке.',
  eye: 'Глаз из символов: зрачок идёт за курсором, при щелчке моргает и рвётся помехами.',
  signal: 'Спектр звука из символов: столбцы растут в такт тому, что играет на компьютере.',
  rain: 'Ливень над тёмной водой.',
  swarm: 'Стая частиц: летит за курсором и закручивается вокруг него.',
  statue: 'Мраморная голова следит за курсором, щелчок оставляет трещины.',
  skull: 'Череп поворачивается за курсором, челюсть клацает при щелчке.',
};

export function themeName(id: string, registered: string): string {
  return THEME_NAMES[id] ?? registered;
}

export type ThemeReactionId = 'pointer' | 'click' | 'audio' | 'typing' | 'time' | 'load';

const REACTION_KEYS: Readonly<Record<ThemeReactionId, CopyKey>> = {
  pointer: 'rx.pointer',
  click: 'rx.click',
  audio: 'rx.audio',
  typing: 'rx.typing',
  time: 'rx.time',
  load: 'rx.load',
};

export function reactionName(id: ThemeReactionId): string {
  return t(REACTION_KEYS[id]);
}

/** "курсор, клики, звук": the reactions in running text (lower case). */
export function reactionList(ids: readonly ThemeReactionId[]): string {
  return ids.map((id) => reactionName(id).toLowerCase()).join(', ');
}

/** What a theme does for one reaction. Keyed by theme id: a theme shows only its own text. */
const REACTION_TEXT: Readonly<Record<string, Readonly<Partial<Record<ThemeReactionId, string>>>>> =
  {
    eye: {
      pointer: 'Зрачок следит за курсором',
      click: 'Глаз моргает, помехи на весь кадр',
      time: 'Ночью холоднее и темнее, на закате теплее',
      load: 'Краснее радужка, дрожит зрачок',
    },
    'eye-photo': {
      pointer: 'Зрачок следит за курсором',
      click: 'Глаз моргает, помехи на весь кадр',
      audio: 'Зрачок расширяется, акценты на удары',
      typing: 'Взгляд уходит вниз, веко щурится',
      time: 'Ночью холоднее и темнее, на закате теплее',
      load: 'Помехи чаще, дрожит зрачок',
    },
    signal: {
      pointer: 'Линза яркости под курсором',
      click: 'Ударная волна через кадр',
      audio: 'Эквалайзер по частотам и жар над полосами',
      typing: 'Поле ускоряется',
      time: 'Ночью холоднее и темнее, на закате теплее',
      load: 'Шум на столбиках, больше искр',
    },
    swarm: {
      pointer: 'Стая летит за курсором',
      click: 'Взрыв наружу, затем стая собирается',
      audio: 'Стая дышит в такт басам',
      typing: 'Печать тревожит стаю',
      time: 'Ночью холоднее и темнее, на закате теплее',
      load: 'Рой беспокойнее и быстрее',
    },
    statue: {
      pointer: 'Голова и глаза поворачиваются за курсором',
      click: 'По мрамору бегут трещины',
      audio: 'Свет глаз и контура пульсирует',
      typing: 'Свет мерцает в такт печати',
      time: 'Ночью холоднее и темнее, на закате теплее',
      load: 'Чуть ярче глаза и контур',
    },
    skull: {
      pointer: 'Череп поворачивается за курсором',
      click: 'Челюсть распахивается и клацает',
      audio: 'Огни пульсируют в такт басам',
      typing: 'Зубы стучат в такт печати',
      time: 'Ночью холоднее и темнее, на закате теплее',
      load: 'Глаза жарче, дрожит челюсть',
    },
    rain: {
      pointer: 'Зонт: под курсором сухо',
      click: 'Молния',
      audio: 'Гром: вспышки на громкие удары',
      typing: 'Чем быстрее печатаете, тем сильнее ливень',
      time: 'Ночью холоднее и темнее, на закате теплее',
      load: 'Сильнее дождь и ветер',
    },
  };

/** The line under a reaction's name for this theme; null when the theme has no copy for it. */
export function reactionText(themeId: string, reaction: ThemeReactionId): string | null {
  return REACTION_TEXT[themeId]?.[reaction] ?? null;
}

/** Theme ids that have launcher copy (the test checks every registered theme is among them). */
export const COPIED_THEMES: readonly string[] = Object.keys(THEME_DESCRIPTIONS);

/** What the theme is; a theme without copy gets no sentence rather than someone else's. */
export function themeDescription(id: string): string | null {
  return THEME_DESCRIPTIONS[id] ?? null;
}

/** The reaction a theme is built around; when it is off the info block says so. */
export const MAIN_REACTION: Readonly<Record<string, 'audio' | 'typing'>> = {
  signal: 'audio',
  rain: 'typing',
};
