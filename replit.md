# Telegram Channel Forwarder

نظام لنقل محتوى قناة تيليجرام كاملة إلى قناة ثانية بالترتيب من الأقدم إلى الأحدث، باستخدام مجموعة من البوتات تتناوب لتجنب الباند.

## Architecture

- **Userbot (حساب مستخدم MTProto)** للتحكم: يستقبل الأوامر، يعرض IDs، يفحص الرسائل لتحديد الألبومات، يضيف بوتات النقل كأدمن في القنوات تلقائياً.
- **Worker bots (Bot API)**: تنفذ النسخ الفعلي (`copyMessage` / `copyMessages`) وتتناوب كل دفعة (افتراضي 50 رسالة) مع إكمال الألبومات.
- **PostgreSQL**: يحفظ جلسة الـ userbot، توكنات بوتات النقل، حالة المهام، وموقع آخر رسالة منقولة.
- **Express**: يستضيف صفحة تسجيل دخول الـ userbot (`/api/auth/login`).

## Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Package manager**: pnpm
- **TypeScript version**: 5.9
- **API framework**: Express 5
- **Database**: PostgreSQL + Drizzle ORM
- **Telegram MTProto**: gramjs (`telegram` npm package)
- **Telegram Bot API**: grammY
- **Build**: esbuild

## Required Secrets

- `TELEGRAM_API_ID` — من https://my.telegram.org
- `TELEGRAM_API_HASH` — من https://my.telegram.org
- `TELEGRAM_OWNER_ID` — معرف تيليجرامك (من @userinfobot)

## Userbot Login Flow

1. اضبط الـ secrets أعلاه ثم أعد تشغيل الـ workflow.
2. افتح صفحة `/api/auth/login`.
3. أدخل رقم تيليجرامك → استلم الكود → أدخله. لو عندك تحقق بخطوتين، أدخل كلمة المرور.
4. تُحفظ جلسة الـ userbot في قاعدة البيانات (لا حاجة لإعادة الدخول مستقبلاً).

## Userbot Commands (في خاص الـ userbot من حساب الـ owner فقط)

| الأمر | الوظيفة |
|---|---|
| `/start` أو `/help` | عرض المساعدة |
| `/addbot <token>` | إضافة بوت نقل |
| `/removebot <id_or_username>` | حذف بوت نقل |
| `/listbots` | قائمة بوتات النقل |
| `/transfer <source_id> <target_id> [start_id]` | بدء مهمة نقل جديدة |
| `/pause` | إيقاف مؤقت |
| `/resume` | استئناف آخر مهمة موقوفة |
| `/status` | حالة آخر مهمة |

## Channel ID Helper

في أي قناة (أو محادثة) فيها الـ userbot، اكتب كلمة `id` أو `ايدي` وراح يرد بـ معرف القناة قابل للنسخ.

## Transfer Behavior

- يبدأ من `start_id` (افتراضي 1) ويصعد. الرسائل غير الموجودة أو رسائل الخدمة يتم تخطيها.
- الألبومات يتم اكتشافها عبر `groupedId` ثم نسخها كمجموعة عبر `copyMessages`.
- التناوب بين البوتات يحدث كل 50 رسالة، مع ضمان إكمال الألبوم قبل التناوب.
- التأخير الافتراضي: 3 ثوانٍ بين الرسائل + 2.5 ثانية بين تبديل البوتات.
- التحديث للمالك كل 10 دقائق + تنبيهات FloodWait.

## Key Commands

- `pnpm run typecheck`
- `pnpm --filter @workspace/db run push` — تطبيق تغييرات Schema
- `pnpm --filter @workspace/api-server run dev`

## Database Schema

- `app_settings` — key/value (يحفظ جلسة الـ userbot وغيرها)
- `worker_bots` — توكنات بوتات النقل
- `transfer_jobs` — مهام النقل (الحالة، الموقع، الإحصائيات)

See the `pnpm-workspace` skill for workspace structure and details.
