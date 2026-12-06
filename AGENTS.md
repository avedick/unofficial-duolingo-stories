# Agent Notes — Unofficial Duolingo Stories

## Platform & Runtime

- **Операционная система**: Windows (разработка ведётся на Windows)
- **Node.js**: `>=22.13` (текущая — 24.15.0)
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
# Веб-проект (tsconfig.json исключает app-mobile)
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
| Convex-функции | `pnpm test:convex` | Vitest + `convex-test` + edge-runtime | `convex/**/*.test.ts` (22 файла) |
| Web-компоненты | `pnpm test` | Node.js `tsx --test` | `src/**/*.test.ts`, `scripts/**/*.test.ts` (~40 файлов) |
| E2E (Playwright) | `pnpm test:e2e` | Playwright | `e2e/**/*.spec.ts` (1 файл) |
| Мобильное приложение | `pnpm test:mobile` | Vitest (node) | `app-mobile/**/*.test.ts` (5 файлов) |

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
│   │   ├── (stories)/      # Публичные маршруты (landing, courses, story reader)
│   │   │   ├── (main)/     # Главная страница, страницы курсов, профиль
│   │   │   └── story/      # Story reader (SSR + ISR)
│   │   ├── editor/         # Редактор историй (контрибьюторы)
│   │   ├── admin/          # Админ-панель
│   │   ├── auth/           # Страницы аутентификации
│   │   ├── audio/          # API-роуты для TTS (генерация аудио)
│   │   ├── api/            # API-роуты (auth, revalidate, OG images)
│   │   └── docs/           # Документация (MDX)
│   ├── components/         # UI-компоненты (StoryTextLine, challenge types, провайдеры)
│   ├── lib/                # Утилиты (editor, audio, lint, hooks)
│   ├── styles/             # Глобальные CSS
│   └── hooks/              # React-хуки
├── convex/                 # Convex backend
│   ├── _generated/         # Сгенерированные Convex-типы и API
│   ├── lib/                # Вспомогательные Convex-функции
│   ├── betterAuth/         # Компонент аутентификации Better Auth
│   ├── schema.ts           # Схема БД (18 таблиц)
│   ├── storyRead.ts        # Чтение историй
│   ├── storyDone.ts        # Запись прогресса
│   ├── storyWrite.ts       # Запись/редактирование историй
│   ├── storyPublicContent.ts # Публичный контент историй
│   ├── offlineSync.ts      # Регистрация устройств, синхронизация дельт (офлайн)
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
├── public/                 # Статические файлы (PWA manifest, service worker)
│   ├── sw.js               # Workbox service worker
│   └── darklight.js        # Клиентский скрипт темы
├── scripts/                # Скрипты (аудио, backfill, утилиты)
├── docs/                   # Документация (mobile-app-design.md)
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

## Особенности запуска тестов и проверок на Windows (PowerShell)

- **Unit- и интеграционные тесты (`pnpm test`):** скрипт в `package.json` использует одинарные кавычки (`'src/**/*.test.ts'`), которые `cmd.exe` на Windows не разворачивает (находится 0 тестов). В PowerShell передавайте список файлов явно:
  ```powershell
  $files = Get-ChildItem src, scripts -Recurse -Include *.test.ts,*.test.tsx | Select-Object -ExpandProperty FullName
  pnpm exec tsx --test @files
  ```
- **Тесты Convex (`pnpm test:convex`):** при параллельном старте 22 изолированных воркеров Vitest на Windows отдельные тесты (`adminUserPassword.test.ts`, `storyApproval.test.ts`) могут падать по стандартному таймауту 5000 мс. Запускайте с увеличенным таймаутом:
  ```powershell
  pnpm exec vitest run --config vitest.config.mts --testTimeout=15000
  ```
- **Линтер (`pnpm lint`):** `format:check` на Windows может реагировать на переносы строк `CRLF` в нетронутых файлах. Для чистой проверки правил кода запускайте напрямую:
  ```powershell
  pnpm exec biome lint src convex
  ```
