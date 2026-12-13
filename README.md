# XANAX Cinema

Нативное кино-приложение для Windows: фильмы, сериалы и аниме с украинской, русской и оригинальной озвучкой, 4K HDR, локальной библиотекой и продолжением просмотра. Тёмный интерфейс в стиле Liquid Glass, без рекламы и браузерных вкладок.

> Приложение не хранит и не раздаёт контент. Источники — внешние провайдеры и ваш собственный TorrServer. Используйте только легальный контент в вашей юрисдикции.

## Возможности

- **Каталог TMDB**: тренды, популярное в Украине, новинки, топ рейтинга, аниме; поиск и фильтры по жанру, году, рейтингу, сортировке.
- **Карточка тайтла**: постер, бэкдроп, рейтинг, жанры, актёры, трейлер, похожее, сезоны и эпизоды.
- **Провайдеры**: UAKino, Eneyida, Kodik, VidSrc, TorrServer — поиск → озвучка → поток.
- **Нативный плеер libmpv**: HLS/MP4/MKV, HEVC/AV1/VP9, 4K HDR, `hwdec=auto-safe`, выбор аудио/субтитров, скорость 0.5–2×, громкость до 130 %.
- **Веб-плеер hls.js** как fallback, если `libmpv-2.dll` недоступен.
- **Локальная библиотека**: статусы «Смотрю / В планах / Просмотрено / Брошено», избранное, статистика.
- **Продолжить просмотр**: позиция сохраняется в SQLite каждые 10 секунд и при закрытии плеера; автопереход к следующей серии.
- **Настройки**: ключ TMDB, TorrServer, прокси, DoH, качество по умолчанию, аппаратное декодирование, кэш, поведение окна.
- **Умный плеер**: кнопка «Пропустить опенинг/эндинг» по AniSkip (для аниме), пресеты масштаба видео (Off / Улучшение / Anime4K при наличии шейдеров / FSR‑стиль) и ночной режим звука (loudnorm) прямо в доке плеера; автосейв прогресса каждые 5 секунд.
- **Pre-flight health check**: Settings → «Источники и доступность» пингует открытые API (TMDB/TVmaze/AniList/AniSkip/Shikimori) и интегрированные источники с этого ПК; скрипт `tools/healthcheck.mjs` делает то же из консоли.
- **Системный трей**, frameless-окно, горячие клавиши, непрозрачный тёмный фон без «просвечивания» рабочего стола.

## Стек

| Слой | Технологии |
| --- | --- |
| Оболочка | Tauri v2, Rust 2021, Windows WebView2 |
| Фронтенд | React 19, TypeScript, Vite 6, Tailwind CSS, Framer Motion, Zustand, React Router 7 |
| Бэкенд | reqwest + rustls, scraper, regex, serde, tokio, SQLx (SQLite, automigrations) |
| Плеер | libmpv через `libloading` + дочернее Win32-окно; hls.js в webview |
| Метаданные | TMDB API v3/v4 |

## Структура

```
src-tauri/
  src/
    main.rs            окно, трей, жизненный цикл
    commands.rs        IPC-контракты
    state.rs           настройки, HTTP-клиент, провайдеры
    api/               TMDB и HTTP/DoH
    providers/         uakino, eneyida, kodik, vidsrc, torrserv
    db/                SQLite: настройки, библиотека, прогресс
    player/            libmpv: загрузка DLL, HWND, события, состояние
  capabilities/        разрешения Tauri
src/
  components/layout/   Titlebar, Sidebar, AppShell
  components/media/    Hero, MediaRow, MediaCard, ContinueCard
  components/details/  SourcePanel, EpisodeGrid
  components/player/   PlayerOverlay, PlayerSession, PlayerControls
  pages/               Home, Catalog, Details, Library, Settings
  store/               settings, player, library, toast, ui
  lib/                 api.ts, types.ts, utils.ts
```

## Требования

- Windows 10/11 x64.
- Node.js 20+ и npm.
- Rust 1.77+ (`rustup`, toolchain `stable-x86_64-pc-windows-msvc`) и Visual Studio Build Tools с C++.
- WebView2 Runtime (обычно уже установлен в Windows 11; установщик умеет доставить его).

## Установка и запуск

```powershell
npm install
npm run app
```

`npm run app` собирает Rust-часть, поднимает Vite на `http://localhost:1420` и открывает окно.

Если npm 11 заблокировал postinstall esbuild:

```powershell
npm install-scripts approve esbuild
# либо разово:
npm install --ignore-scripts=false
```

Полезные команды:

```powershell
npm run typecheck   # tsc -b
npm run build       # production-сборка фронтенда
npm run app:build   # полноценный установщик Tauri
```

## libmpv (нативное воспроизведение)

Приложение ищет `libmpv-2.dll` в следующем порядке:

1. путь из переменной `MPV_LIB_PATH`;
2. папка рядом с `.exe`;
3. `resource_dir` Tauri;
4. `src-tauri/`, `resources/` и текущая папка (удобно для dev).

Для разработки достаточно положить DLL в `src-tauri/libmpv-2.dll`:

```powershell
# shinchiro/mpv-winbuild-cmake → mpv-dev-x86_64-*.7z
curl.exe -L -o mpv-dev.7z "https://github.com/shinchiro/mpv-winbuild-cmake/releases/latest/download/mpv-dev-x86_64-20261210-git-afd386480c.7z"
tar.exe -xf mpv-dev.7z
Copy-Item libmpv-2.dll src-tauri\libmpv-2.dll
```

Актуальные сборки: <https://github.com/shinchiro/mpv-winbuild-cmake/releases>. Для релиза скопируйте DLL рядом с `xanax-cinema.exe` (или задайте `MPV_LIB_PATH`).

Если DLL нет, приложение автоматически переходит на hls.js. MKV/HEVC/4K HDR в webview обычно не поддерживаются — в таком случае показывается понятная ошибка с кнопкой установки libmpv.

### Настройки mpv по умолчанию

`vo=gpu-next`, `gpu-api=d3d11`, `gpu-context=d3d11`, `hwdec=auto-safe`, `keep-open=yes`, кэш 60 c / readahead 30 c, `target-colorspace-hint=yes`, tone mapping BT.2446a. Переопределяются в Settings: `hwdec`, `mpv_vo`, `mpv_extra_args`.

## Настройки приложения

| Ключ | По умолчанию | Назначение |
| --- | --- | --- |
| `tmdb_key` | встроенный ключ | TMDB v3 API key или v4 Bearer token |
| `metadata_language` | `uk-UA` | язык метаданных TMDB |
| `torrserver_url` | `http://127.0.0.1:8090` | TorrServer |
| `kodik_token` | — | токен Kodik (без него провайдер отключён) |
| `proxy_url` | — | HTTP/SOCKS-прокси для запросов |
| `doh_enabled` | `true` | DNS-over-HTTPS через Cloudflare |
| `default_quality` | `1080p` | предпочитаемое качество |
| `autoplay_next` | `true` | автопереход к следующей серии |
| `prefer_native` | `true` | сначала libmpv, затем hls.js |
| `hwdec` | `auto-safe` | аппаратное декодирование |
| `close_to_tray` | `true` | закрытие окна сворачивает в трей |

### TorrServer

1. Запустите TorrServer (по умолчанию `http://127.0.0.1:8090`).
2. В Settings нажмите «Проверить» — появится число торрентов.
3. На странице тайтла: «Добавить торрент» → magnet-ссылка → приложение добавит раздачу, дождётся hash и предложит видеофайлы по качеству.
4. Поток отдаётся как `{base}/stream/{hash}/{fileId}?play` и воспроизводится через libmpv.

### Провайдеры и их хрупкость

Провайдеры работают через публичные страницы и могут ломаться при изменении разметки, включении Cloudflare или смене домена. Ошибки показываются в интерфейсе без подмены «фейковыми» потоками. Надёжные запасные пути:

- **Прямая ссылка** (HLS/MP4) в модальном окне на странице тайтла;
- **TorrServer** с вашей magnet-ссылкой;
- **VidSrc** (если доступен из вашей сети).

Kodik требует токен в настройках; без токена возвращается понятное сообщение.

## Горячие клавиши плеера

| Клавиша | Действие |
| --- | --- |
| `Space` / `K` | пауза / играть |
| `←` / `J` | −10 секунд |
| `→` / `L` | +10 секунд |
| `↑` / `↓` | громкость ±5 |
| `M` | выключить звук |
| `F` | полный экран |
| `N` | следующая серия |
| `Esc` | выйти из fullscreen / закрыть плеер |

## Данные и приватность

- Настройки, библиотека и прогресс хранятся локально в SQLite:
  `%APPDATA%\com.xanax.cinema\xanax-cinema.db` (папка `app_data_dir`).
- Кэш — `...\cache`.
- Наружу уходят только запросы к TMDB, выбранным провайдерам и TorrServer. Прокси и DoH настраиваются в приложении.
- Ключ TMDB хранится в локальной БД и используется только для запросов к TMDB.

## Известные ограничения

- Интерактивные субтитры (клик по слову → перевод), скачивание для оффлайна и синхронизация с Trakt/Shikimori пока не реализованы: в native‑mpv субтитры рисует сам mpv, а OAuth/загрузка — отдельная подсистема.
- Anime4K требует шейдеров: положите `.glsl`‑файлы в `resources/anime4k` рядом с exe — без них пресет честно падает в «Улучшенный масштаб».

- Нативное окно mpv перекрывает webview, поэтому элементы поверх видео (кнопки, баннеры) отрисовываются в доке под видео, а не внутри кадра.
- Позиция и качество не кэшируются в БД: при «Продолжить» приложение заново ищет источник и запускает поток с сохранённой секунды.
- Скорость/качество/треки зависят от конкретного источника.
- Провайдеры могут требовать VPN/прокси в зависимости от региона.
- 4K HDR требует совместимого GPU/дисплея и свежей сборки libmpv.

## Лицензия и правовой статус

Код приложения распространяется как локальный проект. libmpv/mpv — GPL/LGPL; при распространении сборки соблюдайте лицензии mpv, FFmpeg и других зависимостей. Контент и источники не входят в поставку.
