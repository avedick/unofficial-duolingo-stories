# Офлайн-режим Duostories: кэширование историй и синхронизация прогресса (r23)

Подробная техническая документация подсистемы офлайн-режима в **Unofficial Duolingo Stories** (Next.js 16 + React 19 + Convex + IndexedDB + нативный Service Worker v8).

---

## Содержание

1. [Обзор возможностей и матрица соответствия заданию r23](#1-обзор-возможностей-и-матрица-соответствия-заданию-r23)
2. [Spec-Driven Development и OpenSpec](#2-spec-driven-development-и-openspec)
3. [Архитектура решения](#3-архитектура-решения)
4. [Стратегии Service Worker (`public/sw.js` v8)](#4-стратегии-service-worker-publicswjs-v8)
5. [Схема IndexedDB, сжатие данных, квоты и политика автоочистки](#5-схема-indexeddb-сжатие-данных-квоты-и-политика-автоочистки)
6. [Схема Convex и протокол синхронизации](#6-схема-convex-и-протокол-синхронизации)
7. [Обработка краевых случаев и отказоустойчивость](#7-обработка-краевых-случаев-и-отказоустойчивость)
8. [Руководство по запуску тестов и сценарий демонстрации на защите](#8-руководство-по-запуску-тестов-и-сценарий-демонстрации-на-защите)

---

## 1. Обзор возможностей и матрица соответствия заданию r23

Подсистема превращает веб-приложение Duostories в полноценное офлайн-способное PWA без внешних runtime-зависимостей в воркере:

- **Скачивание отдельных историй и целых курсов** с озвучкой (Vercel Blob MP3), HTML/JS/CSS-чанками Next.js 16 (`/_next/static/*`), режимом аудирования (`/story/:id/auto_play`) и иллюстрациями.
- **Полноценное чтение и прохождение интерактивных заданий без сети** (`MULTIPLE_CHOICE`, `ARRANGE`, `MATCH`, `POINT_TO_PHRASE`, `SELECT_PHRASE`, `CONTINUATION`) с воспроизведением локального аудио (`blob:` URL из IndexedDB / Cache Storage) и встроенными векторными UI-иконками без внешних обращений к CDN.
- **Экономия дискового пространства**: прозрачное gzip-сжатие JSON историй через `CompressionStream("gzip")` без хранения дублирующей несжатой копии на диске, дедупликация общих аудиофайлов между историями и интеллектуальная автоочистка при заполнении квоты > 80%.
- **Надёжная синхронизация прогресса**: локальная очередь `pendingQueue` с дедупликацией (last-write-wins), защитой от гонок переподключения, автоматическим отложенным повтором с экспоненциальным backoff (`1 с → 2 с → 4 с → 8 с`), межвкладочной координацией через `BroadcastChannel` и Web Locks API, версионированием устройств (`user_devices.syncVersion`) и состояния прохождения (`story_done_state.version`), а также индексированной дельта-инвалидацией кэша (`offlineSync.getDeltaSince`).

### Таблица соответствия: «Требование → Реализация → Файлы → Тесты»

| № | Блок требований задания r23 | Реализация | Ключевые файлы | Автотесты |
|---|---|---|---|---|
| **1** | **Service Worker**: `CacheFirst` для статики, `NetworkFirst` для API историй, кэширование аудио с фоновым обновлением, fallback при отсутствии сети | Нативный SW `v8` (10 кэшей): прекэш критичной статики, звуков и `/downloads`; `cacheFirst` для JS/CSS/изображений; `apiNetworkFirst` для `/api/story/*`; `staleWhileRevalidate` для Vercel Blob MP3 с фильтрацией `206` и `opaque`; `navigateCacheFirst` для `/story/*`, `/downloads`, `/:course`; безопасный `200 text/plain` для офлайн RSC Flight; автономный `OFFLINE_SHELL` с распаковкой gzip; встроенные SVG-иконки ридера без ленивых запросов к CloudFront | `public/sw.js`, `src/components/ServiceWorkerRegistration.tsx`, `src/components/CheckButton/CheckButton.tsx`, `src/components/StoryFooter/StoryFooter.tsx`, `src/components/StoryHeaderProgress/StoryHeaderProgress.tsx` | `src/lib/offline/sw.test.ts`, `e2e/offline.spec.ts` |
| **2** | **IndexedDB и управление контентом**: схема, CRUD историй/курсов, управление квотами, сжатие и оптимизация | БД `duostories-offline` v1 (6 таблиц: `stories`, `audio`, `illustrations`, `progress`, `pendingQueue`, `courses`); `CompressionStream("gzip")` (хранится только `compressedBytes`); подсчёт ссылок на общие MP3 при удалении истории и автоочистке; `navigator.storage.estimate()`, `autoPruneIfNeeded(80%)`, перехват `QuotaExceededError`; синхронная очистка Cache Storage | `src/lib/offline/db.ts`, `src/lib/offline/audioCache.ts`, `src/lib/offline/downloadManager.ts` | `src/lib/offline/db.test.ts`, `src/lib/offline/extras.test.ts`, `src/lib/offline/audioCache.test.ts`, `src/lib/offline/downloadManager.test.ts` |
| **3** | **UI-компоненты управления**: кнопки скачивания, прогресс-бар, индикатор в шапке, страница `/downloads` | `DownloadButton` и `DownloadCourseButton` с `role="progressbar"`, отменой (`AbortController`) и повтором (`Retry`); `OfflineIndicator` в основной шапке и шапке ридера (статусы `Offline`, `Syncing…`, `Retrying…`, `Synced`, `Sync error`, счётчик очереди и тултип); страница `/downloads` со списком курсов/историй, объёмом кэша, панелью синхронизированных устройств и удалением | `src/components/DownloadButton.tsx`, `src/lib/offline/OfflineIndicator.tsx`, `src/app/(stories)/(main)/downloads/page.tsx`, `src/app/(stories)/(main)/[course_id]/course_page_client.tsx` | `src/lib/offline/downloadManager.test.ts`, `e2e/offline.spec.ts` |
| **4** | **Синхронизация прогресса**: очередь операций, автоотправка при реконнекте, разрешение конфликтов, уведомления | Очередь `pendingQueue` с индексом `by_created`, дедупликацией по `storyId`, межвкладочным локом `navigator.locks`, защёлкой `pendingResyncRef` против потери триггера во время `syncCachedStoryDeltas()` и авто-ретраем с backoff (`1s..8s`); идемпотентный `recordStoryDone` с ограничением будущих timestamp, `story_done_state.version` и монотонным `Math.max(lastDoneAt)` | `src/lib/offline/pendingQueue.ts`, `src/lib/offline/OfflineIndicator.tsx`, `src/lib/offline/deviceSync.ts`, `convex/storyDone.ts` | `src/lib/offline/pendingQueue.test.ts`, `src/lib/offline/integration.test.ts`, `convex/offlineSync.test.ts`, `e2e/offline.spec.ts` |
| **5** | **Интеграция с компонентами**: `StoryReader`, `StoryAutoPlay`, аудиоплеер, офлайн-завершение, сессия | Чтение из `useStoryCache` офлайн; воспроизведение `blob:` URL в `useAudio` и `StoryAutoPlay` с гарантированным `URL.revokeObjectURL` и остановкой звука при навигации; `try/catch` fallback на `pendingQueue` при внезапном обрыве связи («lie-fi»); кэширование сессии Better Auth в `auth-v8` с очисткой при `sign-in`/`sign-out`/`401` | `src/app/(stories)/story/[story_id]/story_wrapper.tsx`, `src/app/(stories)/story/[story_id]/auto_play/story_wrapper.tsx`, `src/components/StoryAutoPlay/StoryAutoPlay.tsx`, `src/components/StoryTextLine/use-audio.hook.ts`, `src/components/login/loggedinbutton.tsx` | `src/components/StoryTextLine/use-audio.hook.test.ts`, `src/lib/offline/useOfflineCache.ts`, `e2e/offline.spec.ts` |
| **6** | **База данных Convex**: таблицы устройств и офлайн-контента, версионирование, дельта-синхронизация | Таблица `user_devices` (`by_device_id`, `by_user_id`) с инвентарём `cachedStoryIds`, `cachedCourseShorts`, `cachedTotalBytes` и `syncVersion`; поле `story_done_state.version`; мутации `registerDevice`, `recordSyncCheckpoint`, `syncDeviceOfflineContent`; запросы `getUserDevices` и `getDeltaSince` (через индекс `story_public_content.by_updated`) | `convex/schema.ts`, `convex/offlineSync.ts`, `convex/storyDone.ts` | `convex/offlineSync.test.ts`, `convex/storyDone.test.ts` |
| **7** | **Краевые случаи и качество**: медленная сеть, прерывание скачивания, квоты, мульти-вкладки, чистая консоль | Таймаут 30 с на каждый запрос (`fetchWithTimeout`), resume скачивания с первого недокачанного MP3, автоочистка при нехватке места, синхронизация вкладок через `BroadcastChannel`, отсутствие необработанных исключений и `502` ошибок в консоли | `src/lib/offline/downloadManager.ts`, `src/lib/offline/db.ts`, `src/lib/offline/pendingQueue.ts`, `public/sw.js` | `src/lib/offline/downloadManager.test.ts`, `src/lib/offline/pendingQueue.test.ts`, `e2e/offline.spec.ts` |

---

## 2. Spec-Driven Development и OpenSpec

Разработка и доработка офлайн-подсистемы велась по методологии **Spec-Driven Development (SDD)** с использованием артефактов **OpenSpec** в директории `openspec/`:

- Конфигурация схемы: `openspec/config.yaml` (`schema: spec-driven`).
- История изменений сохранена в архиве:
  - `openspec/changes/archive/2026-12-05-offline-mode/` — базовое проектирование SW, IndexedDB, очереди синхронизации и Convex API (`proposal.md`, `design.md`, `tasks.md`, `specs/requirements.spec.md`).
  - `openspec/changes/archive/2026-12-06-offline-mode-complete/` — расширение до полного покрытия компрессии без дублирования данных, возобновления прерванных загрузок, режимов чтения/аудирования и браузерных E2E-тестов.
- Актуальные канонические спецификации поддерживаются в `openspec/specs/`:
  1. `openspec/specs/offline-reader/spec.md` — интеграция IndexedDB и SW с `StoryReader`, `StoryAutoPlay`, `useAudio`, встроенными UI-иконками и офлайн-авторизацией.
  2. `openspec/specs/offline-resilience/spec.md` — gzip-сжатие, извлечение относительных ключей Vercel Blob, таймауты, квоты, целостная автоочистка и resume загрузок.
  3. `openspec/specs/offline-sync/spec.md` — протокол `user_devices`, оптимистичное версионирование `syncVersion` / `story_done_state.version`, авто-ретрай с backoff и запрос дельт `getDeltaSince`.
  4. `openspec/specs/offline-e2e/spec.md` — контракт функциональных сценариев Playwright (регистрация SW, медленная сеть, resume, чтение/аудио/иконки офлайн, реконнект и нулевые ошибки консоли).

---

## 3. Архитектура решения

### 3.1. Маршрутизация и жизненный цикл кэширования в Service Worker (`v8`)

```mermaid
flowchart TD
    Req["HTTP запрос браузера (fetch event)"] --> Method{"Метод GET?"}
    Method -- "POST /api/auth/sign-in|sign-out" --> InvalidateAuth["Очистка auth-v8 и /profile в navigation-pages-v8"]
    Method -- "Другой не-GET" --> PassThrough["Прямой сетевой запрос (Convex / API)"]

    Method -- "GET" --> RouteType{"Классификация URL"}

    RouteType -- "/api/auth/get-session | list-accounts" --> AuthStrat["Сессионный NetworkFirst -> auth-v8 (401/403 очищает кэш, офлайн -> кэш или JSON null)"]
    RouteType -- "/api/story/:id" --> ApiStrat["ApiNetworkFirst -> story-api-v8 (офлайн -> кэш или 503 JSON)"]
    RouteType -- "_rsc query или заголовок RSC: 1" --> RscStrat["Online: fetch | Offline: пустой 200 text/plain (без поломки Flight и без net::ERR_FAILED)"]
    RouteType -- "/_next/static/*, /darklight.js, /_next/image, локальные SVG/PNG/MP3" --> StaticStrat["CacheFirst -> next-static-v8 / images-v8 / audio-v8"]
    RouteType -- "/story/*, /downloads, /:courseShort (mode: navigate)" --> NavCacheFirst["NavigateCacheFirst -> story-pages-v8 / navigatePages / course-pages-v8 + фоновое обновление; промах офлайн -> OFFLINE_SHELL"]
    RouteType -- "/, /profile, /faq, /auth/signin и др. навигации" --> NavNetFirst["NetworkFirst -> start-url-v8 / navigation-pages-v8; промах офлайн -> OFFLINE_SHELL"]
    RouteType -- "*.vercel-storage.com (MP3)" --> AudioStrat["Range/no-cors: чтение из кэша без записи opaque | CORS: StaleWhileRevalidate -> audio-v8 (только 200 OK)"]
    RouteType -- "stories-cdn.duolingo.com | cloudfront.net" --> IllStrat["daniel.svg -> локальный /demo-avatars/daniel.svg | остальные: StaleWhileRevalidate -> illustrations-v8 (промах офлайн -> 200 SVG fallback)"]
```

### 3.2. Поток скачивания истории / курса с поддержкой Resume

```mermaid
sequenceDiagram
    participant UI as "DownloadButton / DownloadCourseButton"
    participant DM as "downloadManager.ts"
    participant IDB as "IndexedDB (duostories-offline)"
    participant CS as "Cache Storage (v8)"
    participant Net as "API & Vercel Blob CDN"

    UI->>DM: downloadStoryForOffline({ storyId, courseShort, signal })
    DM->>IDB: autoPruneIfNeeded(80%)
    DM->>Net: GET /api/story/:id (fetchWithTimeout 30s)
    Net-->>DM: CachedStoryData (elements + illustrations)
    DM->>DM: extractStoryAudioUrls(elements)

    loop Для каждого аудио-трека истории
        DM->>IDB: getCachedAudio(rawUrl)
        alt Трек уже есть в IndexedDB (Resume после сбоя)
            IDB-->>DM: ArrayBuffer (пропуск сетевого запроса)
        else Трек отсутствует
            DM->>Net: GET https://...vercel-storage.com/... (mode: "cors")
            Net-->>DM: 200 OK ArrayBuffer
            DM->>IDB: cacheAudio(rawUrl, buffer, contentType)
        end
        DM-->>UI: onProgress(percent)
    end

    Note over DM,IDB: Запись истории в store "stories" выполняется ТОЛЬКО после скачивания всех MP3
    DM->>CS: warmStoryPageCache (/story/:id + /story/:id/auto_play + /_next/static/*)
    DM->>CS: warmStoryIllustrationsCache (active, gilded, character avatars -> illustrations-v8)
    DM->>CS: warmCoursePageCache (/:courseShort + /downloads)
    DM->>IDB: saveStory(storyId, data) [CompressionStream("gzip") -> compressedBytes]
    DM->>IDB: syncCourseMetadata(courseShort, true)
    UI->>UI: Статус "Downloaded" + reportDeviceOfflineSnapshot -> Convex
```

### 3.3. Протокол синхронизации прогресса, авто-ретрая и разрешения конфликтов

```mermaid
sequenceDiagram
    participant Reader as "StoryReader / StoryAutoPlay"
    participant IDB as "IndexedDB (pendingQueue + progress)"
    participant OI as "OfflineIndicator (pendingResyncRef + retryTimer)"
    participant Lock as "pendingQueue (navigator.locks)"
    participant Convex as "Convex (storyDone + offlineSync)"

    Reader->>IDB: Завершение офлайн или при обрыве связи ("lie-fi")
    IDB->>IDB: enqueue({ type: "completion", payload: { storyId, time } }) + markOfflineDone()
    IDB-->>OI: OFFLINE_QUEUE_EVENT / BroadcastChannel (reason: "enqueue")

    Note over OI: Переход в Online (или уже Online после "lie-fi")
    OI->>Lock: flushPendingQueue() [эксклюзивный межвкладочный Web Lock]
    Lock->>IDB: peekAll() + дедупликация по storyId (last-write-wins)
    Lock->>Convex: mutation storyDone.recordStoryDone({ legacyStoryId, time })

    alt WebSocket Convex ещё переподключается (временная ошибка, retries < 5)
        Lock->>IDB: updateRetries(id, retries + 1)
        Lock-->>OI: { retryable: 1, nextBackoffMs: 1000..8000 }
        OI->>OI: Статус "Retrying…" + setTimeout(flushAndSync, nextBackoffMs)
    else Успешная запись в Convex
        Convex->>Convex: Math.min(time, now), дедупликация (user, story, time), story_done_state.version++, Math.max(lastDoneAt)
        Lock->>IDB: dequeueById(id) + удаление старых дубликатов
        Lock-->>OI: { flushed: N, retryable: 0 }
        OI->>Convex: recordSyncCheckpoint(deviceId, expectedSyncVersion)
        alt Конфликт версий между вкладками/устройствами (conflict: true)
            Convex-->>OI: { syncVersion: serverV, conflict: true }
            OI->>Convex: syncDeviceOfflineContent(mode: "merge", expectedSyncVersion: serverV)
        end
        OI->>Convex: query offlineSync.getDeltaSince({ since, storyIds })
        Convex-->>OI: Изменённые / удалённые истории -> обновление или удаление из IndexedDB
        OI->>OI: Статус "Synced" (3.5 с) -> скрытие индикатора
    end
```

---

## 4. Стратегии Service Worker (`public/sw.js` v8)

Service Worker реализован нативно без runtime-зависимости от Workbox (клиентский пакет `workbox-window` используется только в `ServiceWorkerRegistration.tsx` для подписки на обновления воркера и уведомления о новой версии). При активации (`activate`) все кэши предыдущих версий автоматически удаляются.

| Имя кэша (`CACHE_VERSION = "v8"`) | Маршруты / Ресурсы | Стратегия | Особенности и правила офлайн-фолбэка |
|---|---|---|---|
| `start-url-v8` | `/` | `networkFirst` | Кэширует только `200 OK` без редиректов; офлайн при промахе отдаёт `OFFLINE_SHELL` (`pageType = "home"`) со списком скачанных курсов из IndexedDB. |
| `next-static-v8` | `/_next/static/*`, `/manifest.json`, `/darklight.js` | `cacheFirst` | Прекэширует `/darklight.js` и чанки `/downloads`; дополнительно прогревается через `postMessage({ type: "cache-static-assets" })` и при скачивании историй. Регулярное выражение разрешает круглые скобки route groups `(stories)` и `(main)`. |
| `images-v8` | `/_next/image`, локальные `*.svg\|png\|jpg\|webp\|ico\|avif` | `cacheFirst` | Прекэширует `/favicon.ico`, `/Duostories.svg`, `/demo-avatars/daniel.svg`, `/speaker.svg` и бейджи сторов; для `/favicon.ico` при промахе возвращает встроенный `FALLBACK_FAVICON_SVG`. |
| `audio-v8` | Локальные `/sound_*.mp3`, `/demo-audio/*` и внешние `*.vercel-storage.com` | Локальные: `cacheFirst`; внешние: `staleWhileRevalidate` | Прекэширует `/sound_done.mp3`, `/sound_right.mp3`, `/sound_wrong.mp3`. Для Vercel Blob строго отфильтровывает `206 Partial Content` и `opaque`-ответы, чтобы не ломать последующие CORS `fetch()`. |
| `story-pages-v8` | `/story/:id`, `/story/:id/auto_play` и вложенные пути | `navigateCacheFirst` (для `mode: "navigate"`), иначе `networkFirst` | Мгновенно отдаёт прогретый HTML истории или режима аудирования офлайн, фоново обновляя кэш в онлайне; для нескачанной истории отдаёт `OFFLINE_SHELL` (`pageType = "story"`). |
| `story-api-v8` | `/api/story/:storyId` | `apiNetworkFirst` | Кэширует JSON ответа истории; офлайн при отсутствии записи возвращает корректный `503` с JSON `{ error: "Service Unavailable: Offline" }`. |
| `course-pages-v8` | `/:learning-:from` (например, `/test-es-test-en`, `/es-en`) | `navigateCacheFirst` (навигация) / `networkFirst` | Прогревается при первом визите на курс после готовности SW и при скачивании любой истории курса; офлайн при промахе рендерит список скачанных историй курса в `OFFLINE_SHELL`. |
| `navigation-pages-v8` | `/downloads` (`navigateCacheFirst`); `/profile`, `/faq`, `/auth/signin`, `/docs`, `/admin` (`networkFirst`) | `navigateCacheFirst` / `networkFirst` | `/downloads` прекэшируется при установке SW. Навигационные ответы с `response.redirected === true` никогда не кэшируются (защита `/auth/signin` от отравления кэша редиректом). |
| `illustrations-v8` | `stories-cdn.duolingo.com`, `d35aaqx5ub95lt.cloudfront.net` | `staleWhileRevalidate` | Битый аватар Daniel (`547791b8...`) перенаправляется на локальный `/demo-avatars/daniel.svg`. Разрешает кэширование `opaque` ответов кросс-доменных `<img>`; при офлайн-промахе возвращает `200 image/svg+xml` (`Cache-Control: no-store`) вместо ошибки `502`. |
| `auth-v8` | `/api/auth/get-session`, `/api/auth/list-accounts` | Сессионный `networkFirst` | Сохраняет последнюю валидную сессию для перезагрузки страницы офлайн; автоматически очищается при `POST /api/auth/sign-in*`, `POST /api/auth/sign-out` и ответах `401`/`403`; без кэша офлайн отдаёт `200` с телом `"null"`. |

### Обработка Next.js 16 RSC Flight-запросов

В Next.js 16 App Router клиентские переходы и `<Link>` prefetch отправляют запросы с параметром `?_rsc=...` или заголовком `RSC: 1`. Возврат HTML-заглушки на такой запрос ломает парсер React Flight, а `Response.error()` порождает шумные ошибки `net::ERR_FAILED` в консоли браузера при наведении на ссылки офлайн. В `public/sw.js` офлайн-ответ на RSC формируется функцией `createOfflineRscFallbackResponse()` (`200 OK`, пустой `text/plain; charset=utf-8`, `Cache-Control: no-store`), благодаря чему Next.js тихо пропускает офлайн-префетч и при клике переключается на полноценную документную навигацию (`mode: "navigate"`), обслуживаемую из кэша страниц.

---

## 5. Схема IndexedDB, сжатие данных, квоты и политика автоочистки

Локальная база данных `duostories-offline` (`DB_VERSION = 1`) обёрнута классом `StoryCacheDB` в `src/lib/offline/db.ts` (на базе легковесной обёртки `idb`).

### 5.1. Хранилища объектов (Object Stores)

| Object Store | Ключ (`keyPath`) | Индексы | Назначение и структура записи |
|---|---|---|---|
| `stories` | `storyId` (`number`) | `by_course` (`course_short`) | Метаданные истории (`storyId`, `course_short`, `lastFetched`, `lastModified`, `size_bytes`, `compressed`) и сжатый бинарный пейлоад `compressedBytes` (`ArrayBuffer`) либо fallback-поле `data`. |
| `audio` | `url` (`string`) | — | Бинарные MP3/WAV буферы (`blob: ArrayBuffer`, `contentType`, `size_bytes`, `cachedAt`). Поддерживается прозрачный поиск как по относительному ключу Vercel Blob (`audio/989/9a5413ae.mp3`), так и по полному URL. |
| `illustrations` | `url` (`string`) | — | Опциональный бинарный кэш иллюстраций (`blob: ArrayBuffer`, `contentType`, `size_bytes`, `cachedAt`). |
| `progress` | `courseShort` (`string`) | — | Карта локально пройденных историй курса (`doneMap: Record<storyId, timestamp>`, `lastSynced`), объединяемая с серверным прогрессом через `useProgressCache`. |
| `pendingQueue` | `id` (`autoIncrement`) | `by_created` (`createdAt`) | Очередь ожидающих отправки операций (`type: "completion" \| "feedback"`, `payload`, `createdAt`, `retries`). Постоянно упавшие после 5 попыток записи помечаются `retries = 99`. |
| `courses` | `courseShort` (`string`) | — | Агрегированная сводка по скачанному курсу (`downloadedAt`, `storyCount`, `totalSizeBytes`), пересчитываемая методом `syncCourseMetadata()`. |

### 5.2. Сжатие и оптимизация хранения

1. **Gzip-сжатие JSON без дублирования (`CompressionStream("gzip")`)**:
   - В `StoryCacheDB.saveStory()` JSON истории сериализуется и сжимается стандартным браузерным потоком `CompressionStream("gzip")`.
   - При наличии `CompressionStream` в запись IndexedDB сохраняется **только** `compressedBytes` (`compressed: true`), а исходный объект `data` опускается — это снижает объём JSON крупных историй в 3–5 раз.
   - При чтении через `getStory()`, `listCachedStories()` и внутри автономного `OFFLINE_SHELL` (`public/sw.js`) данные прозрачно распаковываются через `DecompressionStream("gzip")`. Для метаданных без декомпрессии предусмотрен быстрый метод `getStoryMeta()`.
   - Если среда не поддерживает `CompressionStream`, срабатывает автоматический fallback на несжатое хранение (`compressed: false`) с однократным предупреждением.
2. **Отказ от повторного сжатия MP3 и дедупликация по ссылкам**:
   - Аудиофайлы уже сжаты кодеком MP3 и сохраняются как чистый `ArrayBuffer` без лишних затрат CPU на gzip.
   - При удалении отдельной истории (`deleteStory(storyId)`) выполняется проверка всех оставшихся историй в IndexedDB: удаляются только уникальные аудиофайлы данной истории, а общие треки сохраняются до удаления последней ссылающейся истории.

### 5.3. Управление квотами и автоочистка

- `getStorageEstimate()` и `getStorageUsedPercent()` опрашивают `navigator.storage.estimate()`. На странице `/downloads` при заполнении хранилища выше **80%** выводится предупреждающий баннер.
- Перед каждым скачиванием (`downloadStoryForOffline` / `downloadCourseForOffline`) вызывается `autoPruneIfNeeded(80, 20)`:
  - Если занято ≥ 80% квоты, первыми вытесняются самые старые истории (по `lastFetched`).
  - Формируется множество защищённых аудио-ключей `getProtectedAudioKeysForRemainingStories()`, чтобы автоочистка никогда не удалила аудиофайлы, нужные оставшимся более новым историям.
  - Для всех затронутых курсов автоматически вызывается `syncCourseMetadata(courseShort, false)`.
- Ошибки записи `QuotaExceededError` / `NS_ERROR_DOM_QUOTA_REACHED` (включая коды `22` и `1014`) преобразуются в типизированный отказ `{ type: "quota_exceeded" }`, который отображается пользователю сообщением `"Not enough storage space to download offline content."`.
- Кнопка `Clear all cache` на странице `/downloads` вызывает `clearContentCache()`, удаляя `stories`, `audio`, `illustrations` и `courses`, но **бережно сохраняя** несинхронизированный прогресс пользователя (`pendingQueue` и `progress`).

---

## 6. Схема Convex и протокол синхронизации

### 6.1. Таблицы и поля в `convex/schema.ts`

1. **`user_devices`** — реестр клиентских устройств и их офлайн-инвентаря:
   - `deviceId: string` (индекс `by_device_id`) — стабильный UUID браузера/устройства (`localStorage["duostories_offline_device_id"]`).
   - `userId: optional<string>` (индекс `by_user_id`) — идентификатор авторизованного читателя (извлекается строго из `ctx.auth.getUserIdentity()`).
   - `userAgent: string`, `storageVersion: number`, `createdAt: number`, `lastSyncAt: number`.
   - `syncVersion: optional<number>` — монотонно растущая версия синхронизации устройства для оптимистичного контроля конкурентных обновлений.
   - `cachedStoryIds: optional<number[]>`, `cachedCourseShorts: optional<string[]>`, `cachedTotalBytes: optional<number>` — нормализованный список скачанных на устройстве историй, курсов и их суммарный размер.
2. **`story_done_state`** — агрегированное состояние прохождения истории пользователем:
   - Дополнено полем `version: optional<number>` для отслеживания ревизий и обнаружения конфликтов при одновременной синхронизации с нескольких устройств.
3. **`story_public_content`** — публичный контент историй:
   - Использует индекс `by_updated` (`["lastUpdated"]`) для O(log n) выборки изменившихся историй.

### 6.2. Функции синхронизации (`convex/offlineSync.ts` и `convex/storyDone.ts`)

- **`offlineSync.registerDevice`** (`mutation`): создаёт или обновляет устройство по индексу `by_device_id`, привязывает `userId` текущей сессии и инкрементирует `syncVersion`.
- **`offlineSync.recordSyncCheckpoint`** (`mutation`): фиксирует контрольную точку после успешной выгрузки `pendingQueue`. При передаче `expectedSyncVersion` сверяет её с серверной: если версия устарела, **не выбрасывает необработанную ошибку**, а возвращает `{ syncVersion: currentVersion, conflict: true }`, позволяя клиенту (`syncCheckpointWithReconciliation` в `deviceSync.ts`) принять авторитетную версию сервера и выполнить слияние (`mode: "merge"`).
- **`offlineSync.syncDeviceOfflineContent`** (`mutation`): синхронизирует список скачанных историй и курсов в режимах `"replace"` (точное состояние одного устройства) или `"merge"` (объединение множеств при разрешении конфликта версий) с возвратом флага `conflictResolved`.
- **`offlineSync.getUserDevices`** (`query`): возвращает до 20 устройств текущего авторизованного пользователя через индекс `by_user_id` (для анонимной сессии — только собственное непривязанное устройство по `currentDeviceId`, исключая утечку чужих устройств).
- **`offlineSync.getDeltaSince`** (`query`): принимает `{ since, storyIds?, limit? }` и возвращает дельту `{ storyId, lastModified?, isDeleted }`. При передаче `storyIds` выполняет точечные индексированные чтения `stories.by_legacy_id` и `story_public_content.by_story`; без `storyIds` использует ограниченный `.take(maxItems)` по индексу `by_updated`. Удалённые (`deleted: true`), снятые с публикации (`public: false`) и отсутствующие истории помечаются `isDeleted: true` и автоматически вычищаются клиентом из IndexedDB.
- **`storyDone.recordStoryDone`** (`mutation`):
  - Ограничивает клиентскую метку времени сверху серверным временем (`Math.min(args.time ?? Date.now(), Date.now())`), защищая от сбитых часов клиента.
  - Идемпотентно дедуплицирует повторную отправку с тем же `(legacyUserId, storyId, doneAt)`.
  - При расхождении `expectedVersion` выставляет `conflictResolved: true`, инкрементирует `story_done_state.version` и монотонно обновляет `lastDoneAt = Math.max(row.lastDoneAt, doneAt)`.

---

## 7. Обработка краевых случаев и отказоустойчивость

| Краевой случай | Механизм защиты в коде |
|---|---|
| **Гонка `syncInFlightRef` при приходе `online` или новой записи во время фоновой проверки дельт** | В `OfflineIndicator.tsx` добавлена защёлка `pendingResyncRef`: если `flushAndSync()` вызывается, пока текущий проход занят (например, в `syncCachedStoryDeltas()`), запрос не теряется, а гарантированно запускает повторный проход сразу после выхода из `finally`. |
| **Падение первой мутации сразу после события `online` (WebSocket Convex ещё переподключается)** | `flushPendingQueue()` возвращает `{ retryable, permanentlyFailed, nextBackoffMs }`. При `retryable > 0` `OfflineIndicator` переходит в статус `Retrying…` и автоматически планирует `setTimeout(flushAndSync, nextBackoffMs)` с экспоненциальной задержкой `1 с → 2 с → 4 с → 8 с` (отменяя таймер при повторном уходе в офлайн или ручном клике). |
| **Внезапный обрыв связи во время чтения («lie-fi», когда `navigator.onLine === true`)** | И в `story/[story_id]/story_wrapper.tsx`, и в `auto_play/story_wrapper.tsx` вызов `recordStoryDone` обёрнут в `try/catch`: при сетевом сбое прохождение прозрачно сохраняется в `pendingQueue` + `markOfflineDone`, событие `OFFLINE_QUEUE_EVENT` (`reason: "enqueue"`) инициирует фоновую досылку, а пользователь без зависаний возвращается к курсу. |
| **Прерывание скачивания на середине и возобновление (Resume)** | В `downloadStoryForOffline` и `downloadCourseForOffline` каждый MP3 кэшируется в `audio` по мере загрузки, а финальная запись в `stories` делается только после загрузки последнего трека. При нажатии `Retry` уже сохранённые MP3 и истории пропускаются (`getCachedAudio` / `listCachedStories`). |
| **Медленная сеть и ручная отмена** | Все сетевые запросы скачивания проходят через `fetchWithTimeout` (по умолчанию `30 000 мс`) со связанным `AbortController`. Кнопка `Cancel` мгновенно прерывает активный `fetch`, а таймаут выводит `Download timed out — check your connection.`. |
| **Одновременная работа в нескольких вкладках** | Изменения очереди (`OFFLINE_QUEUE_CHANNEL`) и кэша историй/курсов (`OFFLINE_CACHE_CHANNEL`) рассылаются через `BroadcastChannel`. Отправка очереди обёрнута в `navigator.locks.request("duostories-offline-queue-flush", { mode: "exclusive" }, ...)` с graceful fallback для сред без Web Locks API. |
| **Чистое окно Инкогнито и первый вход в историю уже офлайн** | Все иконки управления ридером (`CheckButton`, `StoryFooter`, `StoryHeaderProgress` кнопка `×`) рендерятся встроенными векторными `<svg>` без внешних запросов к `d35aaqx5ub95lt.cloudfront.net`; при скачивании истории дополнительно прогреваются её иллюстрации и аватары в `illustrations-v8`. |
| **Офлайн-перезагрузка с активной сессией и клик `Log in` без сети** | SW отдаёт сохранённую сессию из `auth-v8`; пункт меню `Log out` блокируется офлайн, а клик по `Log in` без сети показывает локальное всплывающее уведомление без перехода на страницу ошибки и автоматически восстанавливает переход на `/auth/signin` при возврате сети. |

---

## 8. Руководство по запуску тестов и сценарий демонстрации на защите

### 8.1. Автоматизированные тесты (Windows PowerShell)

> **Примечание для Windows (Node.js 25/26 без встроенного `corepack`):** перед запуском команд убедитесь, что глобальный каталог npm с `pnpm 11.22.0` стоит в начале `PATH`:
> ```powershell
> $env:PATH = "$env:APPDATA\npm;$env:PATH"
> ```

1. **Проверка типов TypeScript и линтера Biome:**
   ```powershell
   pnpm typecheck
   pnpm exec biome lint src convex
   ```

2. **Unit- и интеграционные тесты веб-приложения (`scripts/run-unit-tests.mjs`):**
   ```powershell
   # Полный набор (58 файлов: исходные регрессионные + офлайн-слой)
   pnpm test

   # Только исходные тесты репозитория (50 файлов)
   pnpm test -- --original

   # Только тесты офлайн-подсистемы (8 файлов в src/lib/offline/*.test.ts)
   pnpm test -- --offline
   ```

3. **Тесты серверных функций Convex (`vitest` + `convex-test` + `edge-runtime`):**
   ```powershell
   # Все 22 тестовых файла Convex (включая convex/offlineSync.test.ts)
   pnpm test:convex

   # Отдельно тесты офлайн-синхронизации Convex
   pnpm exec vitest run --config vitest.config.mts convex/offlineSync.test.ts
   ```

4. **Production-сборка и браузерные E2E-тесты Playwright (Chromium):**
   ```powershell
   # Сборка production-версии
   pnpm build

   # Запуск Playwright E2E (16 сценариев в e2e/offline.spec.ts).
   # Для максимальной стабильности на Windows рекомендуется запускать против собранного pnpm start:
   $env:PLAYWRIGHT_WEB_SERVER_COMMAND = "pnpm start"
   pnpm test:e2e
   ```

5. **Подготовка демо-историй с реальной голосовой озвучкой и интерактивными вопросами в dev-базе Convex:**
   ```powershell
   pnpm convex dev --once
   pnpm exec convex run offlineSync:seedOfflineDemoStories "{}"
   ```

---

### 8.2. Пошаговый сценарий живой демонстрации на защите проекта

1. **Регистрация Service Worker и скачивание контента:**
   - Откройте `http://localhost:3000` в чистом окне браузера (или Инкогнито) с открытым DevTools (`Application → Service Workers` и `Console`). Покажите активный `sw.js` и чистую консоль.
   - Перейдите на демонстрационный курс `http://localhost:3000/test-es-test-en`.
   - Нажмите кнопку **`Download`** под первой историей (`Test Story`, ID `99999`) — покажите прогресс-бар и смену статуса на зелёный бейдж **`✓ Downloaded`**.
   - Во вкладке `Application → Storage → IndexedDB → duostories-offline` покажите таблицы `stories` (поле `compressed: true`, бинарный `compressedBytes` без дубликата `data`), `audio` (скачанные MP3) и `courses`.

2. **Чтение, озвучка и интерактивные задания полностью без сети:**
   - В DevTools (`Network`) включите режим **Offline** — в шапке мгновенно появится красный индикатор **`Offline`**.
   - Кликните на скачанную историю `/story/99999` (первое открытие уже в офлайне!):
     - Нажмите иконку динамика — озвучка воспроизводится локально через `blob:` URL без сетевых ошибок.
     - Пройдите диалог до вопроса `MULTIPLE_CHOICE` (*«Where were the keys?»*), выберите правильный ответ — покажите чёткое отображение встроенных SVG-иконок галочки в `CheckButton`, футере `You are correct` и кнопки закрытия `×` в шапке, а также `0` ошибок в консоли.
     - Завершите историю кнопкой **`finished`** — история помечается пройденной на странице курса, а индикатор в шапке показывает **`Offline 1`** (1 операция ожидает отправки в `pendingQueue`).

3. **Управление загрузками и fallback для некэшированных страниц офлайн:**
   - Оставаясь в **Offline**, нажмите на иконку загрузок в шапке (`/downloads`) — страница открывается мгновенно, показывает курс `test-es-test-en`, список скачанных историй и занятый объём кэша.
   - Введите в адресной строке некэшированный маршрут (например, `/faq` или нескачанную историю `/story/888888`) — Service Worker отдаёт дружелюбный `OFFLINE_SHELL` (`HTTP 200`, *«You're offline»*) со ссылкой возврата к скачанным историям вместо системной ошибки браузера.

4. **Автоматическая синхронизация при восстановлении связи:**
   - Переключите сеть в DevTools обратно в **Online**.
   - Покажите автоматическую смену статуса индикатора в шапке: **`Syncing…`** (или **`Retrying…`** при задержке поднятия сокета) → зелёный **`Synced`** → автоматическое скрытие индикатора через 3.5 с.
   - В `IndexedDB → pendingQueue` убедитесь, что очередь пуста (`0` записей), а на странице `/downloads` в блоке **`Synced offline devices`** обновилась ревизия синхронизации `sync vN`.
