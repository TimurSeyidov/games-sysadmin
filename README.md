# Симулятор системного администратора — JS-порт

Флеш-игра «Симулятор системного администратора» (2009), перенесённая с Flash на JavaScript:
браузерный плеер воспроизводит таймлайн и графику оригинального SWF и исполняет его
ActionScript 2, переведённый в JS. Flash и Ruffle не нужны.

Оригинальная игра © 2009 интернет-лаборатория «Ксан» для HP и Intel.

## Запуск

```sh
npm install
npm run dev        # http://localhost:5178
npm run build      # статическая сборка в dist/ (~12 МБ), можно выкладывать на любой хостинг
```

Всё, что нужно для игры, уже лежит в `public/`: исходный SWF для запуска не нужен.

## Отладка

Параметры адреса:

| Параметр | Что делает |
|---|---|
| `?task=4` | начать с задания 4 (1–7) |
| `?day=3` | начать с начала дня: 1 — задания 1–4, 2 — задания 5–7, 3 — утро после «ночи фрагов», финал |
| `?frame=41` | начать с сюжетного кадра корневого таймлайна (30–55) |
| `?task=list` | вывести список контрольных точек в консоль |
| `?nocache` | очистить кэш ресурсов перед загрузкой |

Контрольные точки (`src/game/checkpoints.json`) — сохранения, записанные при полном прохождении.
Прогресс игрока хранится в `localStorage`; скачанные ресурсы кэшируются в Cache Storage
(только https и localhost) и обновляются, когда меняется их версия.

## Как устроено

```
src/runtime/     плеер: таймлайн, display list, рендер на canvas, звук (WebAudio), AVM-окружение AS2
src/generated/   ActionScript оригинала, переведённый в JS (генерируется, но лежит в репозитории)
src/game/        всё, что относится к этой игре: сохранения, Esc, отладка, доработки консоли (cat, grep, man cat)
public/          упакованные ресурсы игры
tools/           конвертеры и инструменты для тестов
```

Ресурсы в `public/` упакованы `tools/pack.py`:

- `assets/shapes.pack` — 1 910 векторных фигур (компактный SVG, zlib);
- `assets/images.bin` — растровые картинки из фигур (WebP);
- `assets/video/*.bin` — кадры видео (WebP);
- `data/movie.json.z` — таймлайны, символы, шрифты, звуки (zlib).

## Пересборка ресурсов из SWF

Нужны свой `sysadmin.swf`, [FFDec](https://github.com/jindrapetrik/jpexs-decompiler) (CLI, Java),
Python 3, `cwebp` и `ffmpeg`.

```sh
FFDEC="java -Djava.awt.headless=true -jar ffdec-cli.jar"
$FFDEC -onerror ignore -format sprite:svg,frame:svg,shape:svg,button:svg,sound:mp3_wav,text:plain \
  -export script,image,sound,text,font,frame,sprite,shape,button,movie _extract sysadmin.swf
$FFDEC -onerror ignore -format text:svg,morphshape:svg -export text,morphshape _extract/svgx sysadmin.swf
$FFDEC -swf2xml sysadmin.swf _extract/swf.xml

# кадры видео
for f in _extract/movies/*.flv; do id=$(basename "$f" .flv); mkdir -p _extract/video_png/$id
  ffmpeg -v error -y -i "$f" -start_number 0 _extract/video_png/$id/%d.png; done

npm run convert    # convert.py → pack.py → перевод AS2 в JS
```

`_extract/` (~1,6 ГБ) в репозиторий не входит.

## Тесты

`tools/drive.mjs` — управление игрой в headless Chrome через HTTP (клики, ввод, скриншоты, eval):

```sh
npm run dev &
CHROME="/path/to/chrome" node tools/drive.mjs ./shots 5199
curl -X POST --data-binary '[{"click":[400,438]},{"wait":2000},{"shot":"a"}]' http://localhost:5199/steps
```
