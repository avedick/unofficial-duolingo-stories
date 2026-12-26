# Agent Notes — Unofficial Duolingo Stories

## Platform & Runtime

- **Операционная система**: Windows (разработка ведётся на Windows)
- **Node.js**: `>=22.13` (проверено на 24.15.0 и 26.15.0; в Node 25/26 удалён встроенный `corepack` — см. раздел про Windows PATH ниже)
- **pnpm**: `11.22.0` (указан в `package.json` как `packageManager`)
- **Менеджер пакетов**: pnpm (не npm, не yarn)
- **Репозиторий**: монорепозиторий; корневой `pnpm-workspace.yaml` включает только `"."`.
  - `app-mobile/` — отдельный pnpm-корень (свой `pnpm-workspace.yaml`, свой `pnpm-lock.yaml`)
- **Браузерная разработка**: Chrome / Firefox / Edge (рекомендуется последняя стабильная версия)

## Установка зависимостей

```bash
# Корень проекта
pnpm install

# Мобильное приложение (отдельный pnpm-корень)
pnpm --dir app-mobile install
```

## Запуск проекта

```bash
# Next.js dev-сервер
pnpm dev

# Сборка для прода
pnpm build

# Запуск продакшн-сборки
pnpm start
```

## Convex

**Важно**: Перед внесением изменений в `convex/` всегда читать:
1. `convex/_generated/ai/guidelines.md` — актуальные правила Convex API (переопределяют устаревшие знания из training data)
2. `convex/convex_rules.md` — правила, специфичные для этого проекта

**Деплой Convex**: после изменения файлов в `convex/` запускать:
```bash
pnpm convex dev --once
```
(деплоить ТОЛЬКО в dev-развёртывание, не в prod)

**Схема БД**: `convex/schema.ts`
**HTTP-роуты**: `convex/http.ts`
**Конфигурация приложения**: `convex/convex.config.ts`
**Конфигурация аутентификации**: `convex/auth.config.ts`

Convex-компоненты, установленные в проекте:
- `@convex-dev/better-auth` — аутентификация
- `@convex-dev/aggregate` — агрегаты (O(log n) чтения)
  - `storyReadsByCourse` — счётчики чтений историй
  - `readersByCourse` — счётчики читателей курсов

Convex-переменные окружения (устанавливаются через `pnpm exec convex env set`, не через `.env`):
- `DISCORD_TOKEN`, `DISCORD_BOT_TOKEN` — Discord-бот
- `DISCORD_ANNOUNCEMENTS_CHANNEL_ID` — канал для публикаций
- `AUTH_TRUSTED_ORIGIN` — дополнительный доверенный origin
- `SITE_URL` — URL сайта (должен совпадать с настройками auth)
- `SITE_REVALIDATE_SECRET` — секрет для ревалидации ISR-кэша

## Форматирование и линтинг

**Biome** — единственный форматтер/линтер в проекте.

```bash
# Форматирование (src/ и convex/)
pnpm format

# Проверка форматирования (CI)
pnpm format:check

# Полный линтинг (format:check + biome lint)
pnpm lint

# Biome настроен только на src/ и convex/ (не покрывает app-mobile).
# Для мобильного приложения:
pnpm --dir app-mobile format
pnpm --dir app-mobile lint
```

Конфигурация Biome:
- Корень: `biome.json` — scope `src/**`, `convex/**`
- Мобильное приложение: `app-mobile/biome.json` — свой независимый конфиг

## Проверка типов

```bash
# Веб-проект (tsconfig.json исключает app-mobile и e2e)
pnpm typecheck

# Мобильное приложение (отдельный tsconfig)
pnpm --dir app-mobile typecheck
```

**Важно**: корневые команды `pnpm typecheck` и `pnpm lint` НЕ покрывают `app-mobile/`.
Для мобильных изменений всегда запускать `pnpm --dir app-mobile typecheck`.

## Тестирование

### Существующие тесты

| Категория | Команда | Инструмент | Покрытие |
|-----------|---------|------------|----------|
| Convex-функции | `pnpm test:convex` | Vitest + `convex-test` + edge-runtime | `convex/**/*.test.ts` (22 файла: 21 исходный + 1 офлайн, 151 тест) |
| Web-компоненты и офлайн-слой | `pnpm test` | Node.js (`scripts/run-unit-tests.mjs` + `tsx --test`) | `src/**/*.test.{ts,tsx}`, `scripts/**/*.test.ts` (58 файлов: 50 исходных + 8 офлайн, 409 тестов) |
| E2E (Playwright) | `pnpm test:e2e` | Playwright (Chromium) | `e2e/offline.spec.ts` (16 браузерных офлайн-сценариев) |
| Мобильное приложение | `pnpm test:mobile` | Vitest (node) | `app-mobile/**/*.test.ts` (5 файлов; требует `pnpm --dir app-mobile install`) |

```bash
# Запустить Convex-тесты
pnpm test:convex

# Запустить web-тесты
pnpm test

# Запустить E2E-тесты (Playwright)
pnpm test:e2e

# Запустить мобильные тесты
pnpm test:mobile

# Запустить все
pnpm test && pnpm test:convex && pnpm test:e2e && pnpm test:mobile
```

**Написание Convex-тестов**: используется `convex-test` + Vitest. Конфигурация в `vitest.config.mts` (`environment: "edge-runtime"`). Файлы тестов лежат внутри `convex/`, используют `import.meta.glob` для обнаружения модулей.

## Архитектура проекта

### Основные директории

```
/
├── src/                    # Next.js веб-приложение
│   ├── app/
│   │   ├── (stories)/      # Публичные маршруты (landing, courses, story reader, downloads)
│   │   │   ├── (main)/     # Главная страница, страницы курсов, /downloads, профиль
│   │   │   └── story/      # Story reader (SSR + ISR + офлайн-кэш)
│   │   ├── editor/         # Редактор историй (контрибьюторы)
│   │   ├── admin/          # Админ-панель
│   │   ├── auth/           # Страницы аутентификации
│   │   ├── audio/          # API-роуты для TTS (генерация аудио)
│   │   ├── api/            # API-роуты (auth, revalidate, story/[storyId], OG images)
│   │   └── docs/           # Документация (MDX)
│   ├── components/         # UI-компоненты (StoryTextLine, DownloadButton, ServiceWorkerRegistration)
│   ├── lib/                # Утилиты (editor, audio, lint, hooks)
│   │   └── offline/        # Офлайн-подсистема: IndexedDB (db.ts, gzip), audioCache, pendingQueue, OfflineIndicator
│   ├── styles/             # Глобальные CSS
│   └── hooks/              # React-хуки
├── convex/                 # Convex backend
│   ├── _generated/         # Сгенерированные Convex-типы и API
│   ├── lib/                # Вспомогательные Convex-функции
│   ├── betterAuth/         # Компонент аутентификации Better Auth
│   ├── schema.ts           # Схема БД (включая user_devices для офлайн-синхронизации)
│   ├── storyRead.ts        # Чтение историй
│   ├── storyDone.ts        # Запись прогресса
│   ├── storyWrite.ts       # Запись/редактирование историй
│   ├── storyPublicContent.ts # Публичный контент историй
│   ├── offlineSync.ts      # Регистрация устройств, чекпоинты, индексированные дельты (офлайн)
│   ├── http.ts             # HTTP-эндпоинты
│   └── *.ts                # Прочие query/mutation/action
├── app-mobile/             # Expo (React Native) мобильное приложение
│   ├── app/                # Expo Router маршруты
│   ├── src/
│   │   ├── story/          # Story reader (RN-версия)
│   │   ├── components/     # RN-компоненты
│   │   ├── widgets/        # iOS widget
│   │   ├── api.ts          # Convex API-клиент
│   │   ├── storage.ts      # Локальное хранилище (AsyncStorage)
│   │   ├── network.ts      # Детектор сети
│   │   └── auth-client.ts  # Better Auth клиент
│   └── app.json            # Конфигурация Expo
├── public/                 # Статические файлы (PWA manifest, service worker, звуки)
│   ├── sw.js               # Нативный Service Worker v8 (без Workbox runtime; OFFLINE_SHELL + кэш-стратегии)
│   └── darklight.js        # Клиентский скрипт темы
├── e2e/                    # Браузерные E2E-тесты Playwright (offline.spec.ts, sw-test-helper.ts)
├── openspec/               # Spec-Driven Development: актуальные спеки (openspec/specs/*) и архив изменений
├── scripts/                # Скрипты (аудио, backfill, утилиты)
├── docs/                   # Документация (OFFLINE_MODE.md, mobile-app-design.md)
├── plans/                  # Implementation plans (пронумерованные планы)
├── database/               # Legacy экспорт историй (не используется)
└── import_tools/           # Legacy скрипты импорта (не используется)
```

### Потоки данных

```
[Web Client / Expo App]
    │
    ├── Convex queries/actions ──▶  [Convex Backend] ──▶  DB (18 tables)
    │                              (WebSocket live queries,
    │                               mutations, scheduled actions)
    ├── Vercel Blob Storage ◀────── Audio files (MP3)
    └── stories-cdn.duolingo.com ◀─ Иллюстрации (SVG/PNG)

Write flow:
    Client ➝ Convex mutation ➝ scheduled internal action ➝ GitHub/PostHog side effects

Read flow (web):
    Next.js server ➝ fetchQuery(api.*) ➝ ISR cache (cacheLife + cacheTag)
    Client components ➝ useQuery(api.*) (live subscriptions)
```

**Write-правила**:
- Все записи — через Convex mutations (не через Next.js route handlers)
- Side-эффекты (GitHub, PostHog) — через scheduled internal actions
- Использовать `operationKey` для идемпотентности retry-вызовов

## Coding Guidelines

### TypeScript
- `strict: true` в tsconfig
- `target: es2022`, `module: esnext`, `moduleResolution: bundler`
- `@/*` — алиас для `./src/*`, `@convex/*` — для `./convex/*`
- Никогда не использовать `any` для ctx-параметров Convex-функций
- Для типов документов Convex использовать `Doc<"tableName">` и `Id<"tableName">` из `./_generated/dataModel`
- Для контекстов Convex использовать `QueryCtx`, `MutationCtx`, `ActionCtx` из `./_generated/server`

### React 19
- React Compiler включён (`reactCompiler: true` в next.config.js)
- `cacheComponents: true` — кеширование компонентов
- Хуки: использовать `React.useCallback`, `React.useMemo`, `React.useRef`, `React.useState`
- Async компоненты поддерживаются (Next.js 16 RSC)
- `@ui-sdk/react` — UI-кит для меню, диалогов, документации

### Next.js 16
**Внимание**: это НЕ та Next.js, которую вы знаете. В этой версии есть breaking changes.
Перед написанием кода прочитать `node_modules/next/dist/docs/` для актуальных API.

- ISR через `cacheLife()` + `cacheTag()` + `fetchQuery()` из `convex/nextjs`
- Серверные компоненты — предпочтительный способ рендеринга
- `partialPrefetching: true`
- Динамические сегменты маршрутов: `[param]`
- Route handlers: `src/app/api/.../route.ts`

### Convex
- Всегда использовать **новый синтаксис** функций (объект с `args`, `handler`, опционально `returns`)
- Всегда указывать валидаторы для аргументов (`v.object({...})`)
- Валидаторы делать композируемыми: `.pick()`, `.omit()`, `.partial()`, `.extend()`
- Для валидации целых документов использовать `schema.doc("tableName")`
- Для query/mutation/action — типы из `./_generated/server`
- Public функции: `query`, `mutation`, `action`
- Internal функции: `internalQuery`, `internalMutation`, `internalAction`
- `ctx.runQuery`, `ctx.runMutation`, `ctx.runAction` — для вызова из других функций
- Использовать `withIndex()` для индексированных запросов; `.filter()` — только для неиндексируемых предикатов
- Не использовать неограниченные `.collect()` — всегда `.take()` или `.paginate()`
- Не использовать `Date.now()` в query (стареют); только в mutation/action
- `operationKey` — для идемпотентности mutations

### Expo / React Native (app-mobile/)
- Expo 58 + RN 0.88
- Expo Router — файловая навигация
- `expo-audio` — аудиовоспроизведение
- `expo-file-system` — работа с файловой системой
- `expo-network` — мониторинг сети
- `AsyncStorage` — локальное хранилище (прогресс, настройки)
- `expo-secure-store` — безопасное хранение токенов
- `expo-image` + `react-native-svg` — изображения и SVG
- **Мобильное приложение — отдельный pnpm workspace** (не в корневом workspace)
- Конфигурация Expo: `app-mobile/app.json`

### Better Auth
- Аутентификация через `@convex-dev/better-auth` + `better-auth`
- `expoClient` плагин для мобильного приложения
- `SecureStore` для хранения токенов в мобильном приложении
- `ConvexProviderWithAuth` + `useConvexBetterAuth` для Convex-аутентификации
- `convex/betterAuth/auth.ts` — конфигурация аутентификации
- `convex/betterAuth/convex.config.ts` — компонент Convex

## Стиль кода
- Форматирование: Biome (indentWidth: 2, space, double quotes)
- Импорты: автоматическая сортировка через Biome (`organizeImports: "on"`)
- React: предпочтительно функциональные компоненты
- CSS: Tailwind 4 (`@tailwindcss/postcss`)
- Имена: camelCase для переменных и функций, PascalCase для компонентов и типов
- Алиасы: `@/` → `src/`, `@convex/` → `convex/`

## Документирование кода

- JSDoc/TSDoc для публичных функций и экспортов
- В Convex-функциях пояснять: что делает, ожидаемые аргументы, возвращаемое значение
- Пояснять важные решения (почему выбран такой подход)
- Для сложной бизнес-логики — comments на русском или английском
- `CONTEXT.md` — словарь предметной области (обязательно использовать правильные термины)

**Терминология** (из `CONTEXT.md`):
- **Story** — история (не lesson, exercise)
- **Course** — курс (не language)
- **Learner** — читатель историй (не user)
- **Contributor** — редактор контента (не editor)
- **Story Completion** — запись о прохождении истории (не done/finished)
- **Story Content** — содержимое истории (JSON)
- **Line** — строка диалога (не element)
- **Story Set** — группа историй
- **Challenge** — интерактивный элемент (не question)
- **Hint** — подсказка (не translation)
- **Voice** — TTS голос (не speaker)

## Работа с секретами и файлами окружения

### Никогда не открывать .env и .env.local
- Файлы `.env`, `.env.local`, `.env.*.local` добавлены в `.gitignore`
- Никогда не читать, не копировать, не отображать содержимое этих файлов
- Никогда не сохранять secrets в коде или комментариях

### Настройка окружения для разработки
Скопировать `.env.example` в `.env.local`:
```
NEXT_PUBLIC_CONVEX_URL=https://<your-deployment>.convex.cloud
CONVEX_URL=https://<your-deployment>.convex.cloud
BETTER_AUTH_SECRET=<generate-a-random-secret>
SITE_URL=http://localhost:3000
```

### Convex runtime переменные
Устанавливаются через CLI, НЕ через `.env`:
```bash
pnpm exec convex env set NAME value
```
Список переменных: `convex/convex.config.ts` (env)

### Проверка окружения перед работой
```bash
node --version       # >= 22.13
pnpm --version       # 11.22.0
pnpm typecheck       # exit 0
pnpm lint            # exit 0
```

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Особенности ОС Windows, сборки, сети и запуска тестов («грабли» проекта)

- **Конфликт `pnpm` в `PATH` на Node.js 25/26 (удалён `corepack`):** если в директории с `node.exe` (например, `D:\Games\pnpm.ps1`) остался старый шим Corepack, вызов `pnpm` падает с `Cannot find module '.../corepack/dist/pnpm.js'`. Перед работой в PowerShell ставьте глобальный npm-каталог с реальным `pnpm 11.22.0` в начало `PATH`:
  ```powershell
  $env:PATH = "$env:APPDATA\npm;$env:PATH"
  ```
- **Зависание `pnpm build` (`UseCacheTimeoutError` на 50 с) и сбросы соединений к `*.convex.cloud` / `*.convex.site` из-за ТСПУ / DPI на keep-alive:** облако Convex работает за Cloudflare, где на российских сетях ТСПУ блокирует или обрывает (`ECONNRESET`) TCP/HTTP2-соединение после передачи ~16 КБ в рамках одного keep-alive сокета. Глобальный пул `undici` в воркерах `next build` и `next dev` переиспользует этот сокет, из-за чего повторные запросы (`get_story_cross_links_cached` к `*.convex.cloud` или `/api/auth/get-session` к `*.convex.site`) зависают без `RST` или получают `ECONNRESET`. Надёжный обход без правок исходников — отключить keep-alive (`agent: false`, `Connection: close`) с одиночным повтором при `ECONNRESET` через `NODE_OPTIONS`:
  ```powershell
  $preload = Join-Path $env:TEMP "convex-no-keepalive.mjs"
  @'
  import https from "node:https";
  const orig = globalThis.fetch;
  if (typeof orig === "function") {
    const requestOnce = (u, init = {}) => new Promise((resolve, reject) => {
      const headers = Object.fromEntries(new Headers(init.headers || {}).entries());
      headers.connection = "close";
      const req = https.request(new URL(u), { method: init.method || "GET", headers, agent: false, timeout: 12000 }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode || 200, headers: res.headers })));
      });
      req.on("timeout", () => req.destroy(new Error("Convex HTTPS timeout")));
      req.on("error", reject);
      if (init.body) req.write(init.body);
      req.end();
    });
    globalThis.fetch = async function (input, init = {}) {
      const u = typeof input === "string" ? input : input instanceof URL ? input.toString() : input?.url;
      if (typeof u === "string" && (u.includes(".convex.cloud/") || u.includes(".convex.site/") || u.includes(".convex.dev/"))) {
        try { return await requestOnce(u, init); }
        catch (e) { if (e?.code === "ECONNRESET" || e?.code === "ETIMEDOUT") return await requestOnce(u, init); throw e; }
      }
      return orig.call(this, input, init);
    };
  }
  '@ | Set-Content -Path $preload -Encoding UTF8
  $uri = ([System.Uri]$preload).AbsoluteUri
  $env:NODE_OPTIONS = "--import $uri"
  pnpm build
  ```
- **`ignoreBuildErrors: true`, `cacheComponents: true` и `reactDebugChannel: false` в `next.config.js`:**
  - `pnpm build` пропускает проверку типов TypeScript (`Skipping validation of types`), поэтому `pnpm typecheck` (`tsc --noEmit`) обязателен перед каждым коммитом. `tsconfig.json` исключает `app-mobile` и `e2e`.
  - `cacheComponents: true` сохраняет посещённые страницы смонтированными через React 19 `<Activity>`, поэтому статус сети (`navigator.onLine`) в шапке нужно отслеживать через `useSyncExternalStore` + обновлять состояние при смене `usePathname()` и `pageshow`, а созданные `blob:` URL обязательно освобождать через `URL.revokeObjectURL()` при unmount.
  - `experimental.reactDebugChannel: false` обязателен для работы офлайн-навигации в режиме разработки (`pnpm dev`): по умолчанию Next.js 16.5 блокирует гидратацию React до закрытия debug-потока через `ws://localhost:3000/_next/hmr`, который недоступен при `navigator.onLine === false`.
- **Обновление Service Worker (`public/sw.js`):**
  - При изменении логики SW поднимать `CACHE_VERSION` (актуальная — `"v8"`, синхронно с именами кэшей в `src/lib/offline/downloadManager.ts`), чтобы `activate` автоматически удалял старые кэши.
  - В регулярных выражениях precache чанков `/_next/static/*` обязательно разрешать круглые скобки `(` и `)`, так как Next.js App Router включает имена route groups в пути чанков (например, `src_app_(stories)_(main)_downloads_page_tsx_*.js`).
  - Не кэшировать навигационные ответы с `response.redirected === true` (защита `/auth/signin` от кэширования редиректа на `/`).
- **Unit- и интеграционные тесты (`pnpm test`) на Windows / Linux / macOS:** кроссплатформенный раннер `scripts/run-unit-tests.mjs` обходит ограничения `cmd.exe` с одинарными кавычками и поддерживает раздельный запуск исходных и офлайн-тестов:
  ```powershell
  # Все web + scripts тесты (58 файлов, 409 тестов)
  pnpm test

  # 1. Только исходные регрессионные тесты проекта (50 файлов, 263 теста)
  pnpm test -- --original

  # 2. Только новые офлайн unit/integration тесты (8 файлов, 146 тестов)
  pnpm test -- --offline
  ```
- **Тесты Convex (`pnpm test:convex`) на Windows:** в `vitest.config.mts` заданы `testTimeout: 15_000` и `hookTimeout: 15_000` для стабильного параллельного старта 22 изолированных воркеров `edge-runtime`:
  ```powershell
  # Все тесты Convex (22 файла, 151 тест)
  pnpm test:convex

  # 1. Только исходные тесты Convex (21 файл, 135 тестов)
  $origConvex = Get-ChildItem convex -Recurse -Include *.test.ts |
    Where-Object { $_.Name -ne 'offlineSync.test.ts' } |
    ForEach-Object { $_.FullName.Replace((Get-Location).Path + '\', '').Replace('\', '/') }
  pnpm exec vitest run --config vitest.config.mts @origConvex

  # 2. Только новые офлайн-тесты Convex (1 файл, 16 тестов)
  pnpm exec vitest run --config vitest.config.mts convex/offlineSync.test.ts
  ```
- **Браузерные E2E-тесты (`pnpm test:e2e`), демо-данные Convex и мобильные тесты (`pnpm test:mobile`):**
  - `pnpm test:e2e` запускает Playwright (Chromium, 16 сценариев в `e2e/offline.spec.ts`); для максимальной стабильности на Windows рекомендуется гонять против собранного production-сервера (`pnpm build`, затем `$env:PLAYWRIGHT_WEB_SERVER_COMMAND = "pnpm start"; pnpm test:e2e`), предварительно задав `$env:NODE_OPTIONS` из блока обхода keep-alive выше.
  - Для засева/обновления двух демо-историй с живыми голосовыми MP3 и упражнениями (`99999` `Test Story` и `100000` `Morning Coffee`) в курсе `test-es-test-en` dev-базы Convex выполнить:
    ```powershell
    pnpm convex dev --once
    pnpm exec convex run offlineSync:seedOfflineDemoStories "{}"
    ```
  - `pnpm test:mobile` требует предварительной установки зависимостей в отдельном workspace (`pnpm --dir app-mobile install`), иначе отсутствует `expo/tsconfig.base`.
- **Линтер (`pnpm lint`):** `format:check` на Windows может реагировать на переносы строк `CRLF` в нетронутых файлах. Для чистой проверки правил кода запускайте напрямую:
  ```powershell
  pnpm exec biome lint src convex
  ```
