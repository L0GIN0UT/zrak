/**
 * Every string of the launcher UI, in one place: the Russian dictionary here, the English one in
 * `copy-en.ts` (a `Record<CopyKey, string>`, so a missing or extra key fails the type check).
 * `{name}` marks a value to insert. Plurals use `plural()`.
 */

import { en, enForms, enThemes } from './copy-en';
import { isOwnId } from './model/own';

const ru = {
  appName: 'Zrak',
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
  'common.reset': 'Сбросить',
  'common.dismiss': 'Скрыть',
  'common.more': 'Подробнее',
  'common.less': 'Свернуть',
  // library
  'lib.search': 'Найти',
  'lib.themes': 'Темы',
  'lib.filter': 'Фильтр',
  'lib.filter.all': 'Все',
  'lib.filter.builtin': 'Встроенные',
  'lib.filter.own': 'Свои',
  'lib.sort': 'Сортировка',
  'lib.sort.recent': 'Сначала недавние',
  'lib.sort.name': 'По имени',
  'lib.sort.running': 'Сначала идущие',
  'lib.mine.empty': 'Здесь будут ваши фото и видео',
  'lib.grid': 'Сетка',
  'lib.grid.title': 'Вернуться к сетке (Ctrl ])',
  'lib.live': 'живое · {n} к/с',
  'lib.reading': 'читаю файл…',
  'lib.ownMark': 'Ваш файл',
  'preview.expand': 'Развернуть',
  'preview.expandTitle': 'Развернуть предпросмотр (Ctrl ])',
  'preview.collapse': 'Свернуть',
  'preview.collapseTitle': 'Вернуться к сетке (Ctrl ])',
  'own.rename': 'Переименовать',
  'own.rename.title': 'Переименовать (F2)',
  'own.rename.input': 'Название',
  'own.remove.tip': 'Убрать из библиотеки (Delete). Файл на диске останется.',
  'own.remove.short': 'Убрать',
  'own.more': 'Набор и толщина символов, кадр',
  'rx.count': '{on} из {all}',
  'rx.why': 'Что читается: {name}',
  'lk.advanced': 'Расширенно: свои связи',
  'rs.title': 'Реакции',
  'rs.cursor': 'Картинка плывёт за курсором',
  'rs.click': 'Щелчок даёт помехи',
  'rs.bass': 'Бас качает яркость',
  'rs.treble': 'Высокие частоты гонят полосы',
  'rs.typing': 'Печать рвёт строки',
  'rs.night': 'Ночью темнее и холоднее',
  'rs.strength': 'Сила реакций, %',
  'rs.strength.reset': 'Сбросить силу реакций',
  'rs.more': 'ещё {links}',
  'lib.search.title': 'Найти в библиотеке (Ctrl F)',
  'lib.search.clear': 'Очистить поиск',
  'lib.noResults.title': 'Ничего не найдено',
  'lib.noResults.body': 'В библиотеке нет «{query}».',
  'lib.noResults.reset': 'Сбросить поиск',
  'lib.tag.window': 'в окне',
  'lib.tag.wallpaper': 'на обоях',
  'lib.tag.wallpaperOn': 'На обоях · монитор {n}',
  'lib.reactsOn': 'Реагирует на: {names}',
  // cursor sets
  'cur.title': 'Вид курсора',
  'cur.enable': 'Свои курсоры, пока идут обои',
  'cur.enable.hint': 'Останавливаете обои — возвращаются ваши. Настройки Windows не меняются.',
  'cur.sets': 'Набор курсоров',
  'cur.set.glyph': 'Глиф',
  'cur.set.blade': 'Остриё',
  'cur.set.reticle': 'Прицел',
  'cur.builtin': 'подкрашивается цветом обоев',
  'cur.own': 'свой набор',
  'cur.remove': 'Убрать набор «{name}»',
  'cur.remove.ask': 'Убрать набор?',
  'cur.remove.yes': 'Убрать',
  'cur.remove.no': 'Оставить',
  'cur.import': 'Загрузить набор…',
  'cur.importing': 'Загружаю…',
  'cur.import.hint': 'Архив .zip или любой файл курсора из папки набора',
  'cur.added': 'Набор «{name}» добавлен: {cursors}',
  'cur.added.skipped': ', пропущено файлов: {k}',
  'cur.err.empty': 'В наборе не нашлось курсора-стрелки',
  'cur.err.too-large': 'Набор слишком большой',
  'cur.err.unreadable': 'Не удалось прочитать файлы набора',
  'cur.err.limit': 'Наборов уже 32 — уберите лишний',
  'cur.err.internal': 'Не получилось сохранить набор',
  'cur.panel.title': 'Вид курсора',
  'cur.panel.label': 'Набор курсоров для этой темы',
  'cur.panel.same': 'Как в настройках',
  // own photos and videos
  'own.add': 'Добавить своё…',
  'own.add.title': 'Добавить своё фото, видео, сетап или тему с кодом (Ctrl Shift O)',
  'own.dialog.media': 'Видео, фото, сетапы (.zrak), темы с кодом (.js)',
  'own.dialog.all': 'Все файлы',
  'own.addFailed': 'Не удалось добавить файл',
  'own.remove': 'Убрать из библиотеки',
  'own.removed': 'Убрано: {name}',
  'own.undo': 'Вернуть',
  'own.missing.tag': 'нет файла',
  'own.missing.title': 'Файл не найден',
  'own.missing.body': 'Его переместили или удалили.',
  'own.relink': 'Найти файл…',
  'own.desc': 'Ваш файл, переведённый в символы.',
  'own.desc.image': 'Ваше фото, переведённое в символы.',
  'own.desc.video': 'Ваше видео, переведённое в символы. Идёт по кругу.',
  'own.fit': 'Кадр',
  'own.err.noFfmpeg':
    'Для видео нужен ffmpeg: его можно скачать во вкладке «Конвертер». Фото добавляются и без него.',
  'own.sound': 'Звук видео',
  'own.sound.hint': 'Играть дорожку файла',
  'own.volume': 'Громкость',
  'own.volume.number': 'Громкость, число',
  'own.fit.cover': 'Заполнить',
  'own.fit.contain': 'Вписать',
  'own.loadFailed': 'Не удалось показать файл',
  'own.desc.code':
    'Тема с кодом. Он работает в изолированной среде: не читает файлы и не выходит в сеть. Видит только входы из списка «Реагирует на».',
  'scene.title': 'Тема остановлена',
  'scene.timeout': 'Она перестала отвечать, и Zrak её остановил.',
  'scene.error': 'В коде ошибка: {message}',
  'scene.restart': 'Перезапустить',
  'scene.remove': 'Удалить',
  // sharing a setup and importing one
  'lock.btn': 'На блокировку',
  'lock.btn.title':
    'Поставить кадр этой темы картинкой экрана блокировки Windows (неподвижный: анимацию Windows там не показывает)',
  'lock.on': 'На блокировке',
  'lock.on.title':
    'Кадр этой темы стоит на экране блокировки. Нажмите ещё раз, чтобы снять его и вернуть прежнюю картинку',
  'lock.why.missing': 'Файл не найден: поставить на экран блокировки нечего',
  'lock.why.code': 'Сцена с кодом не даёт кадр для экрана блокировки',
  'lock.done': 'Кадр темы «{name}» стоит на экране блокировки.',
  'lock.doneNoWayBack':
    'Кадр темы «{name}» стоит на экране блокировки. Прежнюю картинку Windows не отдал: вернуть её можно в Параметрах Windows.',
  'lock.noFrame': 'Эта тема не дала кадр для экрана блокировки.',
  'lock.failed': 'Windows не принял картинку для экрана блокировки.',
  'lock.restored': 'На экране блокировки снова прежняя картинка.',
  'lock.restoreFailed':
    'Прежнюю картинку вернуть не удалось. Её можно выбрать в Параметрах Windows.',
  'set.lock': 'Экран блокировки',
  'set.lock.none':
    'Кадр темы ставится кнопкой «На блокировку» в библиотеке. Windows показывает там только неподвижную картинку.',
  'set.lock.ours':
    'Сейчас: кадр темы «{name}». Если у вас был режим «Windows: интересное», включите его снова в Параметрах Windows.',
  'set.lock.gone':
    'Сейчас: кадр темы, которой уже нет в библиотеке. Если у вас был режим «Windows: интересное», включите его снова в Параметрах Windows.',
  'set.lock.restore': 'Вернуть прежнюю картинку',
  'share.btn': 'Поделиться…',
  'share.btn.title': 'Отдать этот сетап другому человеку',
  'share.title': 'Поделиться «{name}»',
  'share.loading': 'Считаю размер…',
  'share.zrak': 'Файл сетапа (.zrak)',
  'share.zrak.sub': '≈ {size} · откроется в Zrak',
  'share.zrak.big': 'Больше {limit}: такой файл не передать.',
  'share.html': 'HTML-страница',
  'share.html.sub': '≈ {size} · откроется в браузере, интернет не нужен',
  'share.exe': 'Программа (.exe)',
  'share.exe.sub':
    '≈ {size} · запускается двойным щелчком; нужен WebView2, а Windows предупредит, что программа не подписана.',
  'share.html.code':
    'Для темы с кодом страница не делается: вне изоляции Zrak её нельзя запускать.',
  'share.html.big': 'Больше {limit}: для страницы это слишком много.',
  'share.busy': 'Сохраняю…',
  'share.done': 'Сохранено: {name} · {size}',
  'share.close': 'Закрыть',
  'imp.title': 'Добавить сетап «{name}»?',
  'imp.media': '{kind}, {links}. Реагирует на: {names}.',
  'imp.builtin': 'Готовая тема Zrak. Реагирует на: {names}.',
  'imp.noReaction': 'ни на что',
  'imp.code': 'Тема с кодом. Реагирует на: {names}.',
  'imp.codeWarn':
    'Внутри программный код. Он запускается в изолированной среде: не читает файлы, не выходит в сеть и не видит, что вы печатаете. Получает только значения входов, перечисленных выше.',
  'imp.noCode': 'Кода внутри нет, только картинка и настройки.',
  'imp.noCodeBuiltin': 'Кода внутри нет: только имя темы, которая уже есть в Zrak.',
  'imp.colours': 'Придёт со своими цветами: они заменят ваши для этой темы.',
  'imp.kind.image': 'Картинка',
  'imp.kind.video': 'Видео',
  'imp.unknownTheme': 'Темы «{id}» нет в этой версии Zrak. Обновите приложение.',
  'imp.add': 'Добавить в библиотеку',
  'imp.cancel': 'Отмена',
  'imp.failed': 'Не удалось добавить сетап',
  'player.fullscreen': 'На весь экран',
  'player.fullscreen.exit': 'Выйти из полного экрана',
  'player.wallpaper': 'На обои',
  'player.wallpaper.off': 'Вернуть обои',
  'player.wallpaper.failed': 'Не удалось поставить на обои',
  'player.close': 'Закрыть',
  'player.audio': 'Слушать звук компьютера',
  'player.typing': 'Считать скорость набора',
  'player.inputs': 'Звук и набор выключены. Тема видит только курсор и щелчки.',
  'share.failed': 'Не удалось сохранить',
  'setup.err.not-setup': 'Это не файл сетапа Zrak.',
  'setup.err.truncated': 'Файл оборван. Скопируйте его заново.',
  'setup.err.damaged': 'Файл повреждён и не открывается.',
  'setup.err.too-large': 'Файл слишком большой для сетапа.',
  'setup.err.version-newer': 'Сетап сделан в более новой версии Zrak. Обновите приложение.',
  'setup.err.bad-media': 'Внутри не картинка и не видео, которые Zrak умеет читать.',
  'setup.err.bad-code': 'Код в файле не читается как текст темы.',
  'setup.err.bad-look': 'В настройках сетапа есть значения, которых Zrak не знает.',
  'setup.err.unreadable': 'Файл не читается.',
  'setup.err.unsupported': 'Файл такого типа нельзя передать как сетап.',
  'setup.err.write-failed': 'Не записалось. Проверьте папку и место на диске.',
  'setup.err.source-gone': 'Исходного файла нет на месте.',
  'setup.err.internal': 'Что-то пошло не так.',
  // reaction links of an own photo or video
  'lk.presets': 'Готовые наборы',
  'lk.preset.calm': 'Спокойный',
  'lk.preset.music': 'Музыка',
  'lk.preset.typing': 'Печать',
  'lk.preset.alive': 'Живой',
  'lk.preset.calm.desc': 'Картинка плывёт за курсором, ночью темнее и холоднее.',
  'lk.preset.music.desc': 'Бас качает яркость, высокие гонят полосы, громкий удар даёт помехи.',
  'lk.preset.typing.desc': 'Печать рвёт строки и гонит полосы, щелчок даёт помехи.',
  'lk.preset.alive.desc': 'Курсор, щелчок, звук, печать и время суток сразу, как раньше.',
  'lk.replaced': 'Набор «{name}» заменил список.',
  'lk.undo': 'Вернуть',
  'lk.add': 'Добавить связь',
  'lk.add.disabled': 'Больше связей не нужно',
  'lk.empty': 'Связей нет: картинка остаётся как есть.',
  'lk.source': 'Что происходит',
  'lk.target': 'Что меняется',
  'lk.amount': 'Сила',
  'lk.amount.number': 'Сила, число',
  'lk.amount.hint': 'Минус работает наоборот: сильнее, когда события меньше.',
  'lk.smooth': 'Плавность',
  'lk.smooth.sharp': 'резко',
  'lk.smooth.soft': 'мягко',
  'lk.smooth.slow': 'плавно',
  'lk.smooth.value': '{s} с',
  'lk.enable': 'Связь включена',
  'lk.remove': 'Убрать связь',
  'lk.meter': 'Сейчас: {value}',
  'lk.off': 'выключено',
  'lk.off.title': '«{name}» выключено в Настройках',
  'lk.src.pointerX': 'Курсор по X',
  'lk.src.pointerY': 'Курсор по Y',
  'lk.src.click': 'Щелчок',
  'lk.src.sound': 'Громкость',
  'lk.src.bass': 'Басы',
  'lk.src.mid': 'Средние',
  'lk.src.treble': 'Высокие',
  'lk.src.typing': 'Скорость печати',
  'lk.src.daylight': 'Дневной свет',
  'lk.src.load': 'Нагрузка ПК',
  'lk.src.battery': 'Заряд батареи',
  'lk.tgt.shiftX': 'Сдвиг по X',
  'lk.tgt.shiftY': 'Сдвиг по Y',
  'lk.tgt.zoom': 'Приближение',
  'lk.tgt.glitch': 'Вспышка помех',
  'lk.tgt.night': 'Ночной оттенок',
  // preview
  'preview.size': 'Сетка {cols} × {rows} символов',
  'preview.clean': 'Чистый режим',
  'preview.cleanTitle': 'Показать только картинку (F)',
  'preview.cleanExit': 'Выйти из чистого режима',
  'preview.cleanExitTitle': 'Выйти из чистого режима (Esc)',
  // run control (segments are states; the tooltips say what a click does)
  'run.group': 'Запуск темы',
  'run.stopped': 'Остановлено',
  'run.window': 'В окне',
  'run.wallpaper': 'На обоях',
  'run.toWindow': 'В окно',
  'run.toWallpaper': 'На обои',
  'run.attaching': 'Ставлю…',
  'run.title.stop': 'Остановить тему',
  'run.title.window': 'Открыть в окне',
  'run.title.wallpaper': 'Поставить на обои (Shift Enter)',
  'run.monitor': 'Монитор для обоев',
  'run.monitor.n': 'Монитор {n}',
  'run.monitor.primary': 'Монитор {n} (основной)',
  'run.monitor.all': 'Все мониторы',
  // zones of a monitor's wallpaper
  'zones.toggle': 'Зоны',
  'zones.toggle.title': 'Разделить обои этого монитора на зоны, в каждой своя тема',
  'zones.preset.group': 'Раскладка зон',
  'zones.preset.one': 'Одна зона',
  'zones.preset.cols': 'Две колонки',
  'zones.preset.rows': 'Две строки',
  'zones.preset.main-side': 'Большая слева, две справа',
  'zones.preset.grid': 'Сетка 2 на 2',
  'zones.empty': 'Пусто',
  'zones.zone': 'Зона {n}',
  'zones.clear': 'Очистить зону {n}',
  'zones.divider': 'Граница зон {n}',
  'zones.hint': 'Зона {n}: щёлкните тему в библиотеке или перетащите.',
  'zones.prompt': 'Перетащите тему сюда',
  'zones.choose': 'Выбрать тему',
  'zones.change': 'Сменить тему в зоне {n}',
  'zones.picker': 'Тема для зоны {n}',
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
  'status.batteryFps': 'На батарее: не больше 30 кадров в секунду',
  'status.batteryStopped': 'Обои остановлены: заряд {n} %, ждут розетку',
  'status.monitorLost': 'Монитор {n} отключён, обои на нём остановлены',
  // drawer
  'drawer.label': 'Реакции этой темы',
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
  'rx.noneTitle': 'Тема на это не реагирует',
  'drawer.wallpapers': 'Обои',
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
  'privacy.time': 'Только часы.',
  'privacy.timeFull':
    'Читается только системное время. Ничего не записывается, не сохраняется и никуда не отправляется.',
  'privacy.load': 'Только общий процент нагрузки.',
  'privacy.loadFull':
    'Читается только общая загрузка процессора и видеокарты в процентах. Ни процессы, ни окна, ни ваши действия не читаются, ничего не записывается и никуда не отправляется.',
  'privacy.battery': 'Только процент заряда.',
  'privacy.batteryFull':
    'Читается только процент заряда батареи и подключено ли питание. Ничего не записывается, не сохраняется и никуда не отправляется. На ПК без батареи значения нет.',
  'privacy.focus': 'Только «рабочий стол» или «какое-то окно».',
  'privacy.focusFull':
    'Читается только одно: на переднем плане рабочий стол или какое-то окно. Название окна, программа и содержимое не читаются, ничего не записывается и никуда не отправляется.',
  // a theme whose main reaction is switched off
  'main.off.audio': 'Звук выключен — тема идёт на собственной анимации',
  'main.off.typing': 'Печать выключена — тема идёт на собственной анимации',
  'main.enable': 'Включить',
  // converter: file bar and stage
  'conv.noFile': 'Файл не выбран',
  'conv.other': 'Другой файл',
  'conv.otherTitle': 'Выбрать другой файл (Ctrl O)',
  'conv.stage': 'Предпросмотр',
  'conv.preview': 'предпросмотр',
  'conv.previewAlpha': 'предпросмотр · прозрачный фон',
  'conv.grid': 'Сетка {cols} × {rows} символов',
  'conv.drop.title': 'Бросьте видео или фото сюда',
  'conv.drop.body': 'Результат появится сразу, настраивать ничего не нужно.',
  'conv.drop.pick': 'Выбрать файл',
  'conv.drop.hint': 'Поддерживаются видео и фото. Файл остаётся на диске, копия не делается.',
  'conv.loading': 'читаю файл…',
  'conv.bad.title': 'Не удалось открыть файл',
  'conv.bad.body':
    'Файл повреждён или в формате, который приложение не читает. Попробуйте другой файл.',
  'conv.bad.unreadable': 'Файл повреждён или в формате, который приложение не читает.',
  'conv.bad.not-a-file': 'Это папка, а не файл.',
  'conv.bad.unsupported': 'Такой тип файла приложение не открывает.',
  'conv.bad.too-large': 'Изображение слишком большое: приложение не откроет такой размер.',
  'conv.bad.source-gone': 'Файл пропал или недоступен.',
  'conv.bad.pick': 'Выбрать другой файл',
  'conv.bad.details': 'Подробности',
  'conv.bad.detailsHide': 'Скрыть подробности',
  'conv.bad.no-ffmpeg': 'Для видео нужен ffmpeg. Фото открываются и без него.',
  // ffmpeg: downloaded after the person agrees, or the user's own install
  'ff.title': 'Для экспорта нужен ffmpeg',
  'ff.body': 'Без него не открыть видео и не сохранить результат. Фото в предпросмотре работают.',
  'ff.how':
    'Скачайте сборку для Windows (ffmpeg.org, раздел Download), распакуйте и укажите ffmpeg.exe. Рядом должен лежать ffprobe.exe.',
  'ff.dl.consent':
    'Скачать ffmpeg {version} (сборка gyan.dev, файл с {host}, {size}). Он сохранится в папке данных Zrak (%APPDATA%\\dev.zrak.app\\ffmpeg, на диске около {disk}) и удалится вместе с ней. Кроме обычного запроса к серверу, ничего не отправляется.',
  'ff.dl.start': 'Скачать ffmpeg',
  'ff.dl.cancel': 'Отмена',
  'ff.dl.label': 'Скачивание ffmpeg',
  'ff.dl.progress': 'Скачано {done} из {total}',
  'ff.dl.progressUnknown': 'Скачано {done}',
  'ff.dl.verifying': 'Проверяем подлинность файла…',
  'ff.dl.unpacking': 'Распаковываем…',
  'ff.dl.checking': 'Проверяем, что ffmpeg запускается…',
  'ff.dl.err.cancelled': 'Скачивание отменено. Ничего не сохранено.',
  'ff.dl.err.network':
    'Не удалось скачать: нет соединения или сервер не отвечает. Ничего не сохранено.',
  'ff.dl.err.tooBig':
    'Сервер отдал файл не того размера. Скачивание остановлено, ничего не сохранено.',
  'ff.dl.err.hash': 'Файл не прошёл проверку подлинности и удалён. Ничего не установлено.',
  'ff.dl.err.archive': 'Архив оказался повреждён и удалён. Ничего не установлено.',
  'ff.dl.err.disk': 'Не удалось записать файлы. Проверьте свободное место. Ничего не сохранено.',
  'ff.dl.err.notFfmpeg': 'Скачанный файл не запустился как ffmpeg и удалён.',
  'ff.dl.err.other': 'Не удалось скачать ffmpeg. Ничего не сохранено.',
  'ff.pick': 'Указать путь…',
  'ff.recheck': 'Проверить снова',
  'ff.checking': 'Проверяем…',
  'ff.stillMissing': 'ffmpeg пока не найден.',
  'ff.ready': 'ffmpeg найден, экспорт доступен.',
  'ff.pickTitle': 'Выберите ffmpeg.exe',
  'ff.pickFilter': 'Программы',
  'ff.err.not-ffmpeg': 'Этот файл не назвал версию ffmpeg: выберите ffmpeg.exe.',
  'ff.err.no-ffprobe': 'Рядом с этим файлом нет ffprobe.exe.',
  'ff.err.unreadable': 'Файл не найден.',
  'ff.err.other': 'Не удалось проверить файл.',
  'conv.noPreview': 'Предпросмотр этого формата недоступен. Экспорт работает.',
  // converter: transport
  'tr.play': 'Играть',
  'tr.pause': 'Пауза',
  'tr.position': 'Позиция',
  'tr.loop': 'Повтор',
  'tr.loopTitle': 'Повторять отрезок',
  'tr.sound': 'Звук',
  'tr.soundOn': 'Звук в предпросмотре включён',
  'tr.soundOff': 'Звук в предпросмотре выключен',
  'tr.noSound': 'В файле нет звука',
  'tr.volume': 'Громкость',
  'tr.trimStart': 'Начало отрезка',
  'tr.trimEnd': 'Конец отрезка',
  'tr.trimReset': 'Весь файл',
  'tr.trimResetTitle': 'Сбросить отрезок',
  'tr.trimHint': 'Тяните края полоски, чтобы выбрать отрезок. I и O ставят край на текущее место.',
  'tr.photo': 'Фото: один кадр, без ползунка времени и звука.',
  // converter: style
  'st.title': 'Стиль',
  'st.empty': 'Сначала выберите файл.',
  'st.locked': 'Стиль закреплён до конца экспорта.',
  'st.palette': 'Палитра',
  'st.pal.crimson': 'Кармин',
  'st.pal.mono': 'Моно',
  'st.pal.amber': 'Янтарь',
  'st.pal.source': 'Цвета файла',
  'st.pal.custom': 'Своя',
  'own.hue': 'Оттенок, °',
  'own.saturation': 'Насыщенность, %',
  'own.hue.reset': 'Сбросить оттенок',
  'own.saturation.reset': 'Сбросить насыщенность',
  'own.tone.dark': 'Тёмное',
  'own.tone.mid': 'Среднее',
  'own.tone.light': 'Светлое',
  'own.dark': 'Тёмный цвет почти сливается с фоном: редкие символы не видны.',
  'sch.title': 'Цвет схемы',
  'sch.note': 'чёрное и белое остаются',
  'sch.sets': 'Готовые наборы',
  'sch.set.carmine': 'Кармин',
  'sch.set.amber': 'Янтарь',
  'sch.set.ice': 'Лёд',
  'sch.set.acid': 'Кислота',
  'sch.set.mono': 'Моно',
  'sch.set.ultra': 'Ультра',
  'sch.swatch': 'Выбрать любой цвет · {hex}',
  'sch.more': 'Расширенно: четыре цвета',
  'sch.designed': 'Как задумано',
  'sch.tone.shadows': 'Тени',
  'sch.tone.main': 'Основной',
  'sch.tone.highlights': 'Блики',
  'sch.tone.background': 'Фон',
  'col.sv': 'Насыщенность и яркость',
  'col.sv.value': 'насыщенность {s} %, яркость {v} %',
  'col.hue': 'Цветовой тон',
  'col.hex': 'Код цвета HEX',
  'col.bad': 'Нужен цвет вида #C81E3C',
  'col.close': 'Закрыть',
  'col.keys': 'стрелки: точно · Shift: ×10 · Esc: отменить',
  'st.density': 'Детализация',
  'st.density.low': 'Низкая',
  'st.density.medium': 'Средняя',
  'st.density.high': 'Высокая',
  'st.cols': 'Столбцов',
  'st.cols.number': 'Столбцов, число',
  'st.grid': '{cols} × {rows}',
  'st.charset': 'Набор символов',
  'st.cs.symbols': 'Символы',
  'st.cs.extended': 'Расширенный',
  'st.cs.ascii': 'Весь ASCII',
  'st.weight': 'Толщина символов',
  'st.w.400': 'Тонкие',
  'st.w.500': 'Обычные',
  'st.w.600': 'Плотные',
  'st.w.700': 'Жирные',
  'st.fx': 'Помехи',
  'st.fx.amount': 'Сила помех',
  'st.fx.amount.number': 'Сила помех, число',
  'st.fx.needed': 'Работают, когда «Сила помех» больше нуля',
  'st.fx.zero': '0 — чисто',
  'st.more': 'Тонкая настройка',
  'st.moreLess': 'Скрыть тонкие настройки',
  'st.detail': 'Чёткость',
  'st.shoulder': 'Смягчить светлое',
  'st.dither': 'Плавные переходы',
  'st.gamma': 'Яркость',
  'st.tear': 'Рывки строк',
  'st.split': 'Красно-голубой сдвиг',
  'st.scan': 'Бегущие полосы',
  'st.background': 'Цвет фона',
  'st.background.title': 'Цвет фона под символами',
  'st.density.hint': 'Сколько символов в строке: больше — мельче и подробнее',
  'st.charset.hint': 'Из каких знаков складывается картинка',
  'st.weight.hint': 'Жирнее — плотнее и ярче',
  'st.fx.hint': 'Рывки строк, цветной сдвиг и полосы разом',
  'st.detail.hint': 'Подчёркивает контуры и тонкие линии',
  'st.shoulder.hint': 'Светлые места не сливаются в пятно',
  'st.dither.hint': 'Смешивает соседние символы, убирает ступеньки',
  'st.gamma.hint': 'Светлее или темнее; чёрное и белое остаются',
  'st.tear.hint': 'Строки на мгновение уезжают вбок',
  'st.split.hint': 'Цветная кайма по краям символов',
  'st.scan.hint': 'Тёмные полосы идут по кадру',
  'st.background.hint': 'Всё, где нет символов',
  'st.number': '{label}, число',
  'st.reset.look': 'Сбросить палитру и символы',
  'st.reset.fx': 'Сбросить помехи',
  'st.reset.fine': 'Сбросить тонкие настройки',
  // converter: export
  'ex.title': 'Экспорт',
  'ex.target': 'Для чего экспорт',
  'ex.target.reels': 'Reels / TikTok',
  'ex.target.reels.short': 'Reels',
  'ex.target.reels.sub': 'MP4 · 1080×1920',
  'ex.target.youtube': 'YouTube',
  'ex.target.youtube.short': 'YouTube',
  'ex.target.youtube.sub': 'MP4 · 1920×1080',
  'ex.target.overlay': 'Для монтажа',
  'ex.target.overlay.short': 'Монтаж',
  'ex.target.overlay.sub': 'MOV · прозрачный',
  'ex.target.gif': 'GIF',
  'ex.target.gif.short': 'GIF',
  'ex.target.gif.sub': 'для чатов',
  'ex.target.still': 'Для соцсетей',
  'ex.target.still.short': 'Соцсети',
  'ex.target.still.sub': 'PNG',
  'ex.target.stillAlpha': 'Для монтажа',
  'ex.target.stillAlpha.short': 'Монтаж',
  'ex.target.stillAlpha.sub': 'PNG · прозрачный',
  'ex.target.stillJpg': 'Лёгкий файл',
  'ex.target.stillJpg.short': 'JPG',
  'ex.target.stillJpg.sub': 'JPG',
  'ex.more': 'Размер, кадры, звук',
  'ex.more.still': 'Размер и кадр',
  'ex.size': 'Размер',
  'ex.size.source': 'Как у файла',
  'ex.size.sourceCapped': 'Как у файла, до 4K',
  'ex.frame': 'Кадр',
  'ex.fit.contain': 'Вписать',
  'ex.fit.cover': 'Заполнить',
  'ex.fps': 'Кадров в секунду',
  'ex.fps.source': 'как в файле',
  'ex.audio': 'Звук из файла',
  'ex.audio.switch': 'Оставить звук',
  'ex.audio.none': 'Звука в файле нет',
  'ex.audio.format': 'В этом формате нет звука',
  'ex.sum.range': 'Отрезок {from} – {to} · {eta} на экспорт',
  'ex.sum.still': 'Один кадр · {eta} на экспорт',
  'ex.sum.warn': 'Весь файл {dur}: {eta} на экспорт.',
  'ex.sum.pick': 'Выбрать отрезок',
  'ex.warn.big': 'Большой файл: {size}. На диске свободно {free}.',
  'ex.warn.bigNoFree': 'Большой файл: {size}.',
  'ex.warn.noSpace': 'Не хватит места: нужно {size}, свободно {free}.',
  'ex.sum.cancelled': 'Экспорт отменён.',
  'ex.go': 'Экспортировать {fmt}',
  'ex.go.title': 'Экспортировать (Ctrl E)',
  'ex.go.empty': 'выберите файл',
  'ex.go.sub': '{dims} · {fps} · {dur} · {size}',
  'ex.go.subStill': '{dims} · {size}',
  'ex.saving': 'выберите, куда сохранить',
  // converter: progress, result
  'ex.progress': 'Экспорт',
  'ex.progress.line': '{pct} % · осталось {eta}',
  'ex.progress.wait': '{pct} % · считаю остаток…',
  'ex.progress.frames': 'кадр {frame} из {frames} · {speed} кадр/с',
  'ex.cancel': 'Отменить экспорт',
  'ex.cancel.confirm': 'Отменить экспорт? Файл не сохранится.',
  'ex.cancel.keep': 'Продолжить',
  'ex.cancelling': 'Останавливаю…',
  'ex.done.title': 'Готово: {name}',
  'ex.done.meta': '{size} · {frames} · {took}',
  'ex.done.reveal': 'Показать в папке',
  'ex.done.again': 'Экспортировать ещё',
  'ex.fail.title': 'Экспорт не удался на {pct} %',
  'ex.fail.titleStart': 'Экспорт не начался',
  'ex.fail.retry': 'Повторить',
  'ex.fail.copy': 'Копировать сообщение',
  'ex.fail.copied': 'Скопировано',
  'ex.fail.dismiss': 'Скрыть сообщение',
  'ex.fail.nothing': 'Файл не создан, исходник не тронут.',
  'ex.err.busy': 'Другой экспорт ещё идёт.',
  'ex.err.invalid-spec': 'Приложение не приняло параметры экспорта.',
  'ex.err.source-gone': 'Исходный файл пропал или переименован.',
  'ex.err.source-failed': 'Не удалось прочитать исходный файл.',
  'ex.err.output-failed': 'Не удалось записать результат.',
  'ex.err.output-locked': 'Файл результата занят другой программой.',
  'ex.err.encoder-failed': 'Кодировщик завершился с ошибкой.',
  'ex.err.no-ffmpeg': 'Для экспорта нужен ffmpeg.',
  'ex.err.shared-memory': 'Не удалось выделить память для кадров.',
  'ex.err.renderer-failed': 'Не удалось нарисовать кадр.',
  'ex.err.output-gone': 'Результата уже нет на диске.',
  'ex.err.unreadable': 'Файл не читается: он повреждён или в неизвестном формате.',
  'ex.err.not-a-file': 'Это папка, а не файл.',
  'ex.err.unsupported': 'Такой тип файла приложение не открывает.',
  'ex.err.too-large': 'Размер изображения слишком велик.',
  'ex.err.no-space': 'На диске не хватит места для результата.',
  'ex.err.internal': 'Внутренняя ошибка.',
  'ex.live.start': 'Экспорт начался',
  'ex.live.progress': 'Экспорт {pct} %',
  'ex.live.done': 'Экспорт готов: {name}',
  'ex.live.cancelled': 'Экспорт отменён',
  'ex.live.failed': 'Экспорт не удался',
  'ex.chip': 'Экспорт {pct} % · Esc',
  'ex.chip.closing': 'Экспорт {pct} % · потом закроется',
  'ex.chip.title': 'Перейти к экспорту',
  // units
  'unit.sec': 'с',
  'unit.min': 'мин',
  'unit.hour': 'ч',
  'unit.mb': 'МБ',
  'unit.gb': 'ГБ',
  'unit.fps': 'к/с',
  // settings
  'set.title': 'Настройки',
  'set.language': 'Язык / Language',
  'set.language.ru': 'Русский',
  'set.language.en': 'English',
  'set.language.hint': 'Окно перезагрузится, чтобы применить язык.',
  'set.language.busy': 'Язык можно сменить, когда экспорт закончится.',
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
  'set.fps': 'Частота кадров',
  'set.fps.hint': 'Предпросмотр, окна тем и обои. Меньше кадров, меньше нагрузки.',
  'set.fps.display': 'Как у монитора',
  'set.perf': 'Нагрузка',
  'set.start': 'Запуск',
  'set.autostart': 'Запускать вместе с Windows',
  'set.autostart.hint': 'Без окна, в трее. Вернёт обои, которые шли в прошлый раз.',
  'set.fast': 'Запускать раньше',
  'set.fast.hint':
    'Windows один раз спросит разрешение администратора. Потом обои включаются сразу при входе, а не ждут в очереди автозапуска.',
  'set.fast.refused': 'Разрешение не получено: ранний запуск остался выключенным.',
  'set.fast.failed': 'Не удалось изменить ранний запуск.',
  'set.accent': 'Цвет Windows',
  'set.accent.hint':
    'Акцентный цвет Windows следует за идущими обоями и возвращается к вашему, когда обои остановлены.',
  'set.selection': 'Цвет выделения',
  'set.selection.hint':
    'Рамка выделения на рабочем столе и выделенные строки в обычных окнах берут цвет идущих обоев. Действует сразу, до остановки обоев.',
  'set.accent.off': 'Выключено',
  'set.accent.accent': 'Акцент',
  'set.accent.all': 'Акцент и панель задач',
  // first-start setup
  'setup.close': 'Закрыть',
  'setup.back': 'Назад',
  'setup.next': 'Далее',
  'setup.done': 'Готово',
  'setup.step': 'Шаг {n} из {total}',
  'setup.t1': 'Добро пожаловать',
  'setup.t2': 'На что реагируют темы',
  'setup.t3': 'Запуск и вид',
  'setup.t4': 'Готово',
  'setup.welcome1':
    'Zrak превращает видео и фото в ASCII-анимацию и запускает живые обои, которые реагируют на ваш компьютер.',
  'setup.welcome2': 'Всё, что вы выберете здесь, можно изменить позже в Настройках.',
  'setup.cursor.hint': 'Только положение курсора.',
  'setup.click.hint': 'Только момент и место клика.',
  'setup.tray':
    'Если закрыть окно, Zrak остаётся в трее. Меню значка открывает нужный раздел, останавливает обои и закрывает программу.',
  'setup.tray.icon': 'Значок Zrak в трее',
  'setup.tray.stop': 'Остановить обои',
  'setup.tray.quit': 'Выйти',
  'set.power': 'Батарея',
  'set.batteryFps': 'На батарее: 30 кадров в секунду',
  'set.batteryFps.hint': 'Пока ноутбук подключён к сети, ограничения нет.',
  'set.batteryStop': 'Остановить обои при заряде ниже',
  'set.batteryStop.hint': 'Обои продолжатся, когда ноутбук подключат к сети.',
  'set.batteryStop.off': 'Выкл',
  'set.battery': 'Заряд батареи',
  'set.focus': 'Окно на переднем плане',
  'set.privacy.note':
    'Переключатели здесь действуют на все темы сразу. Реакция, выключенная у всех тем, не читается вообще. Отдельно для одной темы: панель «Реакции» в библиотеке.',
  'set.updates': 'Обновления',
  'set.updates.check': 'Проверять обновления',
  'set.updates.check.hint': 'При запуске приложения.',
  'up.busyExport': 'Идёт экспорт: обновления проверим после него.',
  'up.notes': 'Что нового',
  'up.progress': 'Загрузка обновления: {done} из {total}',
  'up.progressUnknown': 'Загрузка обновления: {done}',
  'up.exportRunning': 'Сейчас идёт экспорт. Установите обновление после него.',
  'up.now': 'Проверить сейчас',
  'up.inert': 'Обновления появятся с первым публичным релизом.',
  'up.checking': 'Проверяем…',
  'up.latest': 'У вас последняя версия.',
  'up.available': 'Доступна версия {version}.',
  'up.install': 'Установить и перезапустить',
  'up.installing': 'Устанавливаем…',
  'up.failed': 'Не удалось проверить обновления. Установленная версия не затронута.',
  'up.installFailed': 'Не удалось установить обновление. Установленная версия работает как прежде.',
  'set.about': 'О программе',
  'about.version': 'Версия',
  'about.license': 'Лицензия',
  'about.licenseValue': 'MIT: бесплатно, с открытым кодом',
  'about.repo': 'Исходный код',
  'about.ffmpeg': 'ffmpeg',
  'about.ffmpegValue':
    'Не входит в Zrak: скачивается отдельно, только если вы нажмёте «Скачать ffmpeg» в конвертере. Сборка с лицензией GPL v3 (gyan.dev); её лицензия и исходный код — на сайте сборки.',
  'about.notices': 'Лицензии сторонних компонентов',
  'about.notices.show': 'Показать',
  'about.notices.hide': 'Скрыть',
  'about.notices.missing': 'Файл с лицензиями не найден рядом с программой.',
  'about.report': 'Отчёт о состоянии',
  'about.report.note':
    'Версия, мониторы, размеры окон обоев, частота кадров, название видеокарты и переключатели. Без названий окон и программ, путей к файлам и любых данных о вводе. Ничего не сохраняется и не отправляется.',
  'about.report.copy': 'Скопировать отчёт о состоянии',
  'about.report.copied': 'Скопировано',
  'about.report.failed': 'Не получилось скопировать',
  // dialogs
  'close.title': 'Закрыть окно?',
  'close.body': 'Сейчас идут обои: {themes}.',
  'close.tray': 'Свернуть в трей (обои продолжат работать)',
  'close.quit': 'Остановить обои и выйти',
  'close.cancel': 'Отмена',
  'close.remember': 'Больше не спрашивать',
  'xclose.title': 'Идёт экспорт',
  'xclose.body': 'Готово {pct} %. Если закрыть сейчас, файл не сохранится.',
  'xclose.bodyQuit': 'Готово {pct} %. Если выйти сейчас, файл не сохранится.',
  'xclose.wait': 'Дождаться',
  'xclose.waitSub': 'закроется само, когда экспорт закончится',
  'xclose.cancelExport': 'Отменить экспорт и закрыть',
  'xclose.cancelExportQuit': 'Отменить экспорт и выйти',
  'xclose.cancel': 'Отмена',
  'xclose.cancelSub': 'вернуться к экспорту',
  // reactions
  'rx.pointer': 'Курсор',
  'rx.click': 'Клики',
  'rx.audio': 'Звук',
  'rx.typing': 'Печать',
  'rx.time': 'Время суток',
  'rx.load': 'Нагрузка ПК',
  // generic
  'a11y.stage': 'Предпросмотр',
  'a11y.selectedTheme': 'Выбранная тема',
  'notice.prefix': 'Сообщение',
} as const;

export type CopyKey = keyof typeof ru;
export type Dictionary = Readonly<Record<CopyKey, string>>;

export type Lang = 'ru' | 'en';
export const LANGS: readonly Lang[] = ['ru', 'en'];

const DICTIONARIES: Readonly<Record<Lang, Dictionary>> = { ru, en };
let lang: Lang = 'ru';
let active: Dictionary = ru;

/** The interface language: the stored choice, else the system's (Russian for `ru*`, else English). */
export function resolveLanguage(stored: string | null | undefined, system: string): Lang {
  if (stored === 'ru' || stored === 'en') return stored;
  return system.toLowerCase().startsWith('ru') ? 'ru' : 'en';
}

/** Switches the interface language; unknown languages keep the current one. */
export function setLanguage(next: string): void {
  if (next !== 'ru' && next !== 'en') return;
  lang = next;
  active = DICTIONARIES[next];
}

/** One language's whole dictionary (the tests compare them). */
export function dictionaryOf(which: Lang): Dictionary {
  return DICTIONARIES[which];
}

export function currentLanguage(): Lang {
  return lang;
}

/** The decimal separator of the language: `0,6` in Russian, `0.6` in English. */
export function decimalSeparator(): string {
  return lang === 'ru' ? ',' : '.';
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

export type Noun = 'theme' | 'file' | 'monitor' | 'frame' | 'link' | 'customLink' | 'cursor';

type Forms = Readonly<Record<Noun, Readonly<Partial<Record<Intl.LDMLPluralRule, string>>>>>;

const FORMS: Readonly<Record<Lang, Forms>> = {
  ru: {
    theme: { one: 'тема', few: 'темы', many: 'тем', other: 'тем' },
    file: { one: 'файл', few: 'файла', many: 'файлов', other: 'файла' },
    monitor: { one: 'монитор', few: 'монитора', many: 'мониторов', other: 'монитора' },
    frame: { one: 'кадр', few: 'кадра', many: 'кадров', other: 'кадра' },
    link: { one: 'связь', few: 'связи', many: 'связей', other: 'связи' },
    cursor: { one: 'курсор', few: 'курсора', many: 'курсоров', other: 'курсора' },
    customLink: {
      one: 'своя связь',
      few: 'свои связи',
      many: 'своих связей',
      other: 'своей связи',
    },
  },
  en: enForms,
};

/** "1 тема", "2 темы", "5 тем" / "1 theme", "2 themes" (Intl.PluralRules, not hand-written remainders). */
export function plural(n: number, noun: Noun): string {
  const forms = FORMS[lang][noun];
  const word = forms[new Intl.PluralRules(lang).select(n)] ?? forms.other ?? '';
  return `${n} ${word}`;
}

// --- theme names and descriptions ----------------------------------------------------------------

/** Display names by theme id; a theme without an entry shows the name it registers. */
const RU_THEME_NAMES: Readonly<Record<string, string>> = {
  'eye-photo': 'Зрак',
  eye: 'Око',
  signal: 'Сигнал',
  rain: 'Дождь',
  swarm: 'Рой',
  statue: 'Статуя',
  skull: 'Череп',
  blackhole: 'Чёрная дыра',
  serpent: 'Змей',
  eyewall: 'Стена глаз',
};

/** What each theme is, one sentence. Only what the theme really does; no entry, no sentence. */
const RU_THEME_DESCRIPTIONS: Readonly<Record<string, string>> = {
  'eye-photo': 'Глаз из фотографии: следит за курсором, рвётся помехами при щелчке.',
  eye: 'Глаз из символов: зрачок идёт за курсором, при щелчке моргает и рвётся помехами.',
  signal: 'Спектр звука из символов: столбцы растут в такт тому, что играет на компьютере.',
  rain: 'Ливень над тёмной водой.',
  swarm: 'Стая частиц: летит за курсором и закручивается вокруг него.',
  statue: 'Мраморная голова следит за курсором, щелчок оставляет трещины.',
  skull: 'Череп поворачивается за курсором, челюсть клацает при щелчке.',
  blackhole:
    'Чёрная дыра висит в центре и затягивает в себя поле символов; диск кренится к курсору.',
  serpent: 'Питон свернулся коконом: голова поворачивается за курсором, а щелчок его злит.',
  eyewall: 'Живая стена, из которой смотрят два десятка глаз и все следят за курсором.',
};

/** Theme names, descriptions and per-reaction lines of one language, keyed by theme id. */
export interface ThemeCopy {
  readonly names: Readonly<Record<string, string>>;
  readonly descriptions: Readonly<Record<string, string>>;
  readonly reactions: Readonly<Record<string, Readonly<Partial<Record<ThemeReactionId, string>>>>>;
}

export function themeName(id: string, registered: string): string {
  return THEME_COPY[lang].names[id] ?? registered;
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
const RU_REACTION_TEXT: Readonly<
  Record<string, Readonly<Partial<Record<ThemeReactionId, string>>>>
> = {
  blackhole: {
    pointer: 'Диск кренится в сторону курсора',
    click: 'Выброс: ударная волна, струи и помехи',
    audio: 'Диск показывает спектр, басы качают кольцо',
    typing: 'Сгустки падают в диск, чем быстрее печать, тем гуще',
    time: 'Ночью холоднее и темнее, на закате теплее',
    load: 'Диск горячее, быстрее и неспокойнее',
  },
  eye: {
    pointer: 'Зрачок следит за курсором',
    click: 'Глаз моргает, помехи на весь кадр',
    time: 'Ночью холоднее и темнее, на закате теплее',
    load: 'Радужка ярче, дрожит зрачок',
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
  eyewall: {
    pointer: 'Все глаза смотрят на курсор, ближние щурятся',
    click: 'Волна моргания от щелчка и помехи',
    audio: 'Басы расширяют зрачки, удары заставляют моргать',
    typing: 'Глаза опускаются и читают',
    time: 'Ночью больше глаз спит, на закате теплее',
    load: 'Взгляды беспокойнее, в белках больше прожилок',
  },
  serpent: {
    pointer: 'Голова поворачивается и наклоняется к курсору, зрачки следят за ним',
    click: 'Злится: бросается на курсор, раскрывает пасть с клыками, помехи',
    audio: 'Глаза и огоньки на кольцах вспыхивают в такт басам',
    typing: 'По чешуе бежит дрожь',
    time: 'Ночью холоднее и темнее, на закате теплее',
    load: 'Кольца дышат сильнее, чешуя ползёт быстрее',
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

const THEME_COPY: Readonly<Record<Lang, ThemeCopy>> = {
  ru: {
    names: RU_THEME_NAMES,
    descriptions: RU_THEME_DESCRIPTIONS,
    reactions: RU_REACTION_TEXT,
  },
  en: enThemes,
};

/** The line under a reaction's name for this theme; null when the theme has no copy for it. */
export function reactionText(themeId: string, reaction: ThemeReactionId): string | null {
  // An own theme's list of links says what it does; there is no fixed line per reaction.
  if (isOwnId(themeId)) return null;
  return THEME_COPY[lang].reactions[themeId]?.[reaction] ?? null;
}

/** Theme ids that have launcher copy (the test checks every registered theme is among them). */
export const COPIED_THEMES: readonly string[] = Object.keys(RU_THEME_DESCRIPTIONS);

/** What the theme is; a theme without copy gets no sentence rather than someone else's. */
export function themeDescription(
  id: string,
  code = false,
  kind?: 'video' | 'image',
): string | null {
  if (isOwnId(id)) return t(code ? 'own.desc.code' : kind ? `own.desc.${kind}` : 'own.desc');
  return THEME_COPY[lang].descriptions[id] ?? null;
}

/** The reaction a theme is built around; when it is off the info block says so. */
export const MAIN_REACTION: Readonly<Record<string, 'audio' | 'typing'>> = {
  signal: 'audio',
  rain: 'typing',
};
