# بوت واتساب للملصقات — WhatsApp Sticker Bot

<p align="center">
  <img src="assets/banner.png" alt="بوت واتساب للملصقات — WhatsApp Sticker Bot" width="100%">
</p>

<p align="center">
  <a href="https://rn0x.github.io/whatsapp-sticker/"><strong>🌐 الموقع</strong></a>
  ·
  <a href="https://wa.me/966569697241"><strong>💬 البوت</strong></a>
  ·
  <a href="https://chat.whatsapp.com/GioKV9P2pwwFdfnN04qBlT"><strong>👥 مجموعة الملصقات</strong></a>
  ·
  <a href="docs/ARCHITECTURE.md"><strong>📚 التوثيق</strong></a>
</p>

<p align="center">
  <a href="https://github.com/rn0x/whatsapp-sticker/actions/workflows/ci.yml"><img src="https://github.com/rn0x/whatsapp-sticker/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/badge/license-MIT-25d366" alt="MIT License">
  <img src="https://img.shields.io/badge/node-%3E%3D22-339933" alt="Node.js >= 22">
  <img src="https://img.shields.io/badge/docker-ready-2496ED" alt="Docker ready">
  <img src="https://img.shields.io/badge/website-live-14b8a6" alt="Website">
</p>

بوت إنتاجي لتحويل الصور والفيديو وGIF وWebP إلى ملصقات واتساب، مبني على
`whatsapp-web.js` وSQLite كطابور مهام متين. يعمل في المحادثات الخاصة
والمجموعات، بواجهة عربية وأوامر إنجليزية.

> ⚠️ **رقم البوت متغير:** الرقم الحالي **`+966 56 969 7241`**. إذا تم حظر الحساب
> فقد يتغير الرقم؛ تحقق من [الموقع](https://rn0x.github.io/whatsapp-sticker/)
> أو [مجموعة واتساب](https://chat.whatsapp.com/GioKV9P2pwwFdfnN04qBlT) قبل
> المراسلة. آخر تحديث للرقم: **1 ديسمبر 2026**.

> ⚠️ **تنبيه قانوني:** `whatsapp-web.js` ليس عميلًا رسميًا من WhatsApp. استخدامه
> قد يخالف شروط خدمة واتساب وقد يؤدي إلى حظر الرقم. أنت مسؤول عن الاستخدام وعن
> أخذ نسخة احتياطية من الجلسة والبيانات.

---

## المحتويات

- [معاينة سريعة](#معاينة-سريعة)
- [الموقع والتواصل](#الموقع-والتواصل)
- [المزايا](#المزايا)
- [التشغيل السريع](#التشغيل-السريع)
- [الإعداد](#الإعداد)
- [كيف يعمل البوت؟](#كيف-يعمل-البوت)
- [الأوامر](#الأوامر)
- [الأوضاع](#الأوضاع)
- [سياسة الحقوق](#سياسة-الحقوق)
- [ملصقات الصوت](#ملصقات-الصوت)
- [حماية المحتوى غير المناسب (NSFW)](#حماية-المحتوى-غير-المناسب-nsfw)
- [حماية البوت من السبام والسلوك البشري](#حماية-البوت-من-السبام-والسلوك-البشري)
- [أمثلة](#أمثلة)
- [الأسئلة الشائعة](#الأسئلة-الشائعة)
- [المراقبة](#المراقبة)
- [الاختبارات](#الاختبارات)
- [بنية المشروع](#بنية-المشروع)
- [ترقية الحزم](#ترقية-الحزم)
- [التوثيق](#التوثيق)
- [المساهمة](#المساهمة)
- [الترخيص](#الترخيص)
- [English summary](#english-summary)

## معاينة سريعة

<p align="center">
  <img src="assets/screenshots/audio-sticker-demo.png" alt="تحويل فيديو إلى ملصق صوتي" width="32%">
  <img src="assets/screenshots/commands-demo.png" alt="أوامر البوت والردود العربية" width="32%">
  <img src="assets/screenshots/sticker-pack.png" alt="حزمة ملصقات واتساب" width="32%">
</p>

الصور توضيحية وليست لقطات شاشة حقيقية. راجع [أمثلة الاستخدام](examples/README.md)
و[الموقع](https://rn0x.github.io/whatsapp-sticker/) للمزيد.

## الموقع والتواصل

| الرابط | الوصف |
|---|---|
| [الموقع](https://rn0x.github.io/whatsapp-sticker/) | صفحة المشروع، الأمثلة، الأوامر، والأسئلة الشائعة |
| [البوت](https://wa.me/966569697241) | مراسلة مباشرة — **قد يتغير الرقم عند الحظر** |
| [مجموعة الملصقات](https://chat.whatsapp.com/GioKV9P2pwwFdfnN04qBlT) | مجتمع Sticker World: أمثلة، تحديثات، ومساعدة |
| [GitHub](https://github.com/rn0x/whatsapp-sticker) | الكود المصدري، الإصدارات، والمساهمات |

<p align="center">
  <a href="https://rn0x.github.io/whatsapp-sticker/">
    <img src="assets/screenshots/website.png" alt="واجهة موقع WhatsApp Sticker Bot" width="82%">
  </a>
</p>

<p align="center">
  <a href="https://chat.whatsapp.com/GioKV9P2pwwFdfnN04qBlT">
    <img src="assets/group-sticker-world.png" alt="مجموعة Sticker World على واتساب" width="70%">
  </a>
</p>

> **مهم:** لا تعتمد على رقم محفوظ من فترة طويلة. تحقق من آخر رقم على الموقع أو
> من وصف المجموعة قبل المراسلة.

## المزايا

- **مهام متينة**: كل تحويل/إرسال/ترحيب/تنبيه يُسجّل في SQLite قبل التنفيذ.
- **استعادة بعد الانهيار**: leases + heartbeats + sweep، وإعادة تنفيذ آمنة.
- **حصة متدرجة Rolling 24h** ذرّية لكل مستخدم، مع إعادة جدولة بدل الفقدان.
- **تحديد معدل ثلاثي** (مستخدم/مجموعة/عام) بخوارزمية Token Bucket في SQLite.
- **جدولة عادلة**: حد تزامن لكل مستخدم + Aging + أولوية.
- **منع تكرار** على مستويين: مفاتيح idempotency + كاش SHA-256 للمصادر والنواتج.
- **معالجة وسائط**: تحقق فعلي عبر `file-type`، sharp للصور، ffmpeg للفيديو،
  إخراج WebP بحجم 512×512 وبحد 1MB مع **سلّم ضغط تكيفي** (جودة/أبعاد/FPS) يضمن
  أن الملصق يناسب الحجم، مع تحويل ثابت احتياطي إذا تعذّر ضغط النسخة المتحركة.
- **حماية NSFW محلية**: مصنّف ONNX يعمل في Worker Thread ويفحص الصور والفيديو
  قبل التحويل، مع مراجعة بشرية للموافقة أو الرفض الفردي/الجماعي عبر `#nsfw`.
- **حماية من السبام**: حد للرسائل المتتابعة تلقائيًا، حدود إشعارات متينة (3
  تنبيهات كحد أقصى للحصة)، وإرسال بشري متدرّج (تأخير عشوائي + مؤشر كتابة +
  تسلسل لكل محادثة) لتقليل بصمة البوت وتخفيف مخاطر الحظر.
- **أوامر فقط افتراضيًا**: `ENABLE_AUTO_MEDIA=false` يمنع أي تحويل تلقائي في الخاص أو المجموعات؛ يعمل البوت فقط عبر `#sticker` و`#audio`. يمكن تفعيل AUTO صراحةً عند الحاجة.
- **أوضاع مجموعات**: `OFF | MENTION_ONLY | COMMAND_ONLY | AUTO` قابلة للتغيير فورًا (AUTO يتطلب `ENABLE_AUTO_MEDIA=true`).
- **حقوق**: `stickerName`/`stickerAuthor` بتوريث مستخدم > مجموعة > عام.
- **ترحيب عربي مرة واحدة** وأوامر إنجليزية فقط.
- **مراقبة**: `/healthz`, `/readyz`, `/metrics` وسجلات pino منظمة.
- **Docker + systemd/PM2** وتوثيق كامل.

## التشغيل السريع

المتطلبات: **Node.js 24 LTS** (الحد الأدنى 22) وnpm، مع صلاحية تنزيل Chromium
أثناء `npm ci`. لا حاجة لتثبيت ffmpeg (مضمّن عبر `ffmpeg-static`).

```bash
npm ci
cp .env.example .env        # Windows: copy .env.example .env
# عدّل .env: ADMIN_NUMBERS، الحصص، الأوضاع...
npm test
npm start
```

سيُنشئ التشغيل المجلدات، يطبّق migrations تلقائيًا، ويعرض QR في الطرفية. امسحه
من **WhatsApp ← الأجهزة المرتبطة ← ربط جهاز**. لتجنّب QR استخدم:

```dotenv
PAIRING_NUMBER=9665XXXXXXXX
```

ثم أدخل رمز الاقتران من **الربط برقم الهاتف**.

### Docker

```bash
cp .env.example .env
docker compose build
docker compose up -d
docker compose logs -f sticker-bot
```

الحجم الدائم: `sticker-data` لقاعدة البيانات والكاش، و`sticker-auth` لجلسة
واتساب. **لا تشغّل أكثر من نسخة واحدة** لنفس الحساب. التفاصيل في
[`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

## الإعداد

كل المتغيرات موثّقة في [`.env.example`](.env.example). الأهم:

| المتغير | الافتراضي | الوصف |
|---|---|---|
| `ADMIN_NUMBERS` | فارغ | أرقام المشرفين العامّين (أرقام فقط مع رمز الدولة) |
| `DEFAULT_DAILY_QUOTA` | `30` | حد الملصقات لكل مستخدم خلال 24 ساعة متدحرجة |
| `DEFAULT_PRIVATE_MODE` | `AUTO` | وضع المحادثات الخاصة |
| `DEFAULT_GROUP_MODE` | `COMMAND_ONLY` | وضع المجموعات |
| `WORKER_CONCURRENCY` | `0` | 0 = تلقائي حسب أنوية المعالج |
| `MAX_INFLIGHT_PER_USER` | `2` | عدالة الجدولة |
| `MAX_INPUT_MB` | `100` | أقصى حجم إدخال |
| `ENABLE_AUTO_MEDIA` | `false` | تعطيل التحويل التلقائي كليًا؛ الأوامر فقط |
| `SEND_DEDUPE_TTL_MINUTES` | `10` | مدة منع إعادة إرسال نفس المحتوى |
| `AUDIO_SEND_BURST_SECONDS` | `15` | منع أكثر من ملصق صوتي لنفس المحادثة خلال هذه المدة |
| `STICKER_MAX_BYTES` | `1048576` | أقصى حجم ملصق |
| `ENABLE_HTTP` | `true` | خادم الصحة والمقاييس |
| `ENABLE_AUDIO_STICKERS` | `false` | معالجة صوتية تلقائية تجريبية — أمر `#audio` يعمل دائمًا |
| `AUDIO_STICKER_EXPERIMENTAL` | `true` | محاولة دمج الصوت داخل الملصق؛ عند الفشل تُرسل رسالة خطأ واضحة بلا بديل جزئي |
| `NSFW_FILTER_ENABLED` | `true` | فحص محلي قبل تحويل أي صورة/فيديو؛ تعطيله يلغي الحماية |
| `NSFW_THRESHOLD` | `0.8` | احتمال NSFW الذي يؤدي إلى إيقاف المحتوى للمراجعة |
| `NSFW_VIDEO_MAX_FRAMES` | `8` | أقصى عدد إطارات تُسحب من الفيديو/GIF المتحرك |
| `NSFW_REVIEW_TTL_HOURS` | `24` | مدة بقاء المراجعة المعلقة قبل انتهاء صلاحيتها |
| `LOG_ERROR_FILE` | `./logs/errors.log` | ملف JSON منفصل للأخطاء وstack traces والمهام الميتة |
| `AUTO_BURST_MAX_MESSAGES` | `6` | أقصى عدد وسائط تلقائية من مستخدم داخل النافذة قبل الإيقاف المؤقت |
| `AUTO_BURST_WINDOW_SEC` | `60` | نافذة احتساب الرسائل المتتابعة |
| `AUTO_BURST_COOLDOWN_SEC` | `300` | مدة إيقاف التحويل التلقائي بعد تجاوز الحد |
| `HUMANIZE_SENDS` | `true` | تأخير عشوائي + مؤشر كتابة + تسلسل إرسال لكل محادثة |
| `HUMAN_GLOBAL_GAP_MIN_MS` | `180` | فاصل بسيط بين الإرسال للمحادثات المختلفة لمنع الانفجار المتزامن |
| `NOTICE_QUOTA_MAX` | `3` | أقصى عدد تنبيهات "انتهت الحصة" لكل مستخدم/نافذة |
| `NOTICE_ERROR_MAX` | `3` | أقصى عدد تنبيهات أخطاء متكررة لكل مستخدم/ساعة |

قاعدة البيانات والوسائط والجلسة تُحفظ افتراضيًا في `data/` و`.wwebjs_auth/`.
احتفظ بهما، ولا ترفعهما إلى Git (`.gitignore` يمنع ذلك).

## كيف يعمل البوت؟

<p align="center">
  <img src="assets/architecture.png" alt="مخطط معماري لبوت واتساب للملصقات" width="100%">
</p>

```
رسالة واتساب
     │
     ▼
router ── فحص الوضع + الترحيب + حد المعدل
     │
     ├── أمر ───────────────► jobs(type=text) ──► رد عربي
     │
     └── وسائط ────────────► jobs(type=ingest)
                                  │  تنزيل + file-type + SHA-256
                                  │  حفظ data/media/sources/<sha>
                                  ▼
                             jobs(type=sticker|audio_sticker)
                                  │  حجز حصة → إعادة استخدام الكاش أو تحويل
                                  │  إرسال → استهلاك الحصة
                                  ▼
                             نتيجة محفوظة + تحرير lease
```

كل الحالات في SQLite: `queued → running → succeeded | retrying | dead`.
عند الانهيار تُستعاد المهام ذات lease المنتهي؛ والمفاتيح الفريدة تمنع تكرار
الملصقات والردود.

## الأوامر

الأوامر إنجليزية فقط، والردود عربية. **يجب أن يبدأ كل أمر بـ `#`**؛ كتابة `audio` أو `sticker` بدون `#` تُعامل كنص عادي. حالة الأحرف غير مهمة.

| الأمر | الوظيفة |
|---|---|
| `#sticker` (أو `#s`) | تحويل المرفق أو الرسالة المردود عليها |
| `#audio` (أو `#sound`) | تحويل فيديو أو رسالة صوتية مردود عليها إلى ملصق صوتي |
| `#name <text>` | اسم حزمة المستخدم |
| `#author <text>` | مؤلف المستخدم |
| `#rights` | عرض الحقوق الفعلية ومصدرها |
| `#rights default` | حذف الحقوق الشخصية |
| `#group name <text>` / `#group author <text>` | حقوق المجموعة (مشرف فقط) |
| `#mode off\|auto\|mention\|command` | وضع المجموعة (مشرف فقط) |
| `#status` | حالة الطابور والحصة المتبقية |
| `#help` | إعادة رسالة الترحيب |
| `#stats` | إحصاءات المشرف العام (DM فقط) |

التفاصيل الكاملة في [`docs/COMMANDS.md`](docs/COMMANDS.md).

## الأوضاع

| الوضع | الخاص | المجموعة |
|---|---|---|
| `AUTO` | تحويل تلقائي | تحويل تلقائي |
| `COMMAND_ONLY` | فقط `#sticker` / `#audio` | فقط `#sticker` / `#audio` |
| `MENTION_ONLY` | فقط `#sticker` / `#audio` | عند الإشارة أو الرد على البوت |
| `OFF` | فقط `#sticker` / `#audio` | فقط `#sticker` / `#audio` |

الأوامر تعمل في كل الأوضاع — بما فيها `OFF` — لتتمكن من استعادة المجموعة
بـ`#mode auto`. التحويل التلقائي يخضع للحصة وحدود المعدل وcooldown التكرار.

## الترحيب و`#help`

- أول رسالة خاصة من أي نوع (نص عادي، أمر، أو وسائط) ترسل الترحيب مرة واحدة.
- إذا كانت أول رسالة هي `#help`، تُرسل رسالة واحدة فقط؛ لا يُرسل الترحيب
  ورد `#help` معًا.
- بعد ذلك يعمل `#help` عند الطلب، بحد أقصى مرة كل 60 ثانية لكل مستخدم.
- عند إضافة البوت إلى مجموعة جديدة يُرسل ترحيب المجموعة فورًا إن كان البوت
  متصلًا؛ وأول رسالة عادية في المجموعة تعمل كاحتياط إذا أُضيف البوت وهو غير متصل.
- في المجموعات يبقى الترحيب مشروطًا بـ`WELCOME_IN_GROUPS` ومرة كل
  `WELCOME_COOLDOWN_HOURS` ساعة.

## سياسة الحقوق

الأولوية: **المستخدم > المجموعة > اسم العضو > اسم البوت > العام**، بشكل مستقل للاسم والمؤلف:

```
user.sticker_name  ── موجود؟ ──► نعم: استخدمه
         │ لا
         ▼
group.sticker_name ── موجود؟ ──► نعم: استخدمه (في المجموعات فقط)
         │ لا
         ▼
اسم العضو (notifyName / pushname) ── متاح؟ ──► نعم: استخدمه
         │ لا
         ▼
اسم البوت (info.pushname / me.name) ── متاح؟ ──► نعم: استخدمه للمؤلف فقط
         │ لا
         ▼
settings / DEFAULT_STICKER_NAME
```

- أي عضو يغيّر حقوقه الشخصية بأوامر `#name` و`#author`.
- مشرف المجموعة فقط يغيّر حقوق المجموعة بـ`#group`.
- التصنيفات (`stickerCategories`) عامة من `DEFAULT_STICKER_CATEGORIES`.
- تُنظّف النصوص من محارف التحكم والأسطر وتُقصّ عند `MAX_RIGHTS_LENGTH`.
- تُرسل الحقوق مع كل ملصق كـ`stickerName` و`stickerAuthor`.
- عندما يكون الاسم الشخصي أو الجماعي فارغًا، يستخدم البوت تلقائيًا اسم المتكلم
  للحزمة واسم البوت للمؤلف؛ يتحول إلى قيم `.env` إذا تعذّر الحصول علىهما.
- يعرض الأمر `#rights` المصدر الفعلي (`personal` / `group` / `member` /
  `bot` / `global`) لكل حقل.

## ملصقات الصوت

`whatsapp-web.js@1.34.8` **لا يوفر** خيار `stickerAudio` رسميًا، لكن البوت يحاول
بناء ملصق صوتي واحد عبر جسر داخلي تجريبي في WhatsApp Web:

- المعالجة التلقائية للرسائل الصوتية مغلقة افتراضيًا
  (`ENABLE_AUDIO_STICKERS=false`) وترد برسالة عربية لطيفة.
- لتحويل الرسائل الصوتية مباشرةً في المحادثات الخاصة (ووضع `AUTO` في
  المجموعات) اضبط `ENABLE_AUDIO_STICKERS=true`. ملف `.env` في هذا التشغيل
  مفعّل بالفعل.
- **الأمر `#audio` متاح دائمًا عند الطلب**: ردّ على فيديو أو رسالة صوتية
  بالأمر `#audio` (أو `#sound`)، أو أرسل الوسائط مع الأمر كتعليق.
  - يرسل ملصقًا صوتيًا واحدًا فقط: يُرفع الصوت ويُدمج مع الملصق في رسالة واحدة
    (embedded sound sticker).
  - **لا يوجد بديل من ملصق ورسالة صوتية منفصلين.** إذا لم يتوفر الجسر أو فشل
    الإرسال، تصلك رسالة خطأ عربية واضحة، ولا يُرسل أي ملصق أو صوت جزئي.
  - يمكن استخدامه حتى لو كانت المعالجة التلقائية مغلقة.
- `AUDIO_STICKER_EXPERIMENTAL=true` (الافتراضي) يسمح بمحاولة الجسر الداخلي.
  اجعله `false` لتعطيل المحاولة؛ سيرد `#audio` بأن الميزة غير متاحة.
- لا يُعطّل الجسر بعد فشل عابر؛ يعاد فحصه عند كل إعادة اتصال وعند المحاولة التالية.
- الجسر قد ينكسر مع أي تحديث لواتساب؛ لا تعتبره API رسميًا.
- حدود الصوت: Opus/OGG ≤ 10 ثوانٍ و≤ 1MB.

الفرق المهم:

| الطلب | النتيجة |
|---|---|
| فيديو عادي أو `#sticker` | ملصق متحرك **بدون صوت** |
| `#audio` على فيديو | ملصق متحرك بصوت مدمج، أو رسالة خطأ واضحة دون إرسال أي شيء |
| `#audio` على رسالة صوتية | ملصق غلاف بصوت مدمج، أو رسالة خطأ واضحة دون إرسال أي شيء |
| صورة أو ملصق موجود مع `#audio` | رسالة توضيحية: لا يحتوي صوتًا |

اقرأ [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md).

## حماية المحتوى غير المناسب (NSFW)

يفحص البوت كل صورة أو فيديو **قبل** إنشاء الملصق باستخدام مصنّف ONNX محلي
(يعمل داخل Worker Thread، ولا تُرفع الوسائط إلى أي خدمة خارجية). للفيديو
وGIF/WebP المتحرك تُسحب حتى 8 إطارات موزّعة على المدة، وتُعتمد أعلى درجة.

عند تجاوز `NSFW_THRESHOLD` (0.8 افتراضيًا):

- لا يُنشأ أي ملصق ولا يُرسل.
- تصل رسالة عربية محايدة إلى المرسل.
- تبقى الوسائط مثبّتة في الكاش مؤقتًا.
- يستلم كل رقم في `ADMIN_NUMBERS` رسالة خاصة فيها معرّف المراجعة والدرجة.

أوامر المشرف العام (في الخاص فقط):

```
#nsfw list
#nsfw preview <id>
#nsfw approve <id>
#nsfw reject <id>
#nsfw approve all
#nsfw reject all
#nsfw help
```

أرسل الأمر للموافقة أو الرفض بأي من الصيغتين أعلاه. الأوامر تظهر داخل رسالة
التنبيه كـ **كود أحادي المسافة** (بين backticks) لتسهيل نسخها بضغطة واحدة.
الموافقة تعيد جدولة المهمة الأصلية مع تجاوز لمرة واحدة، والرفض أو انتهاء
`NSFW_REVIEW_TTL_HOURS` يحرّر الوسائط. `approve all` و`reject all` يعالجان
حتى 50 مراجعة معلقة في الأمر الواحد. وجود النموذج في
`models/nsfw/nsfw_image_detection_26_quantized_model.onnx` **مطلوب** عند تفعيل
الفحص؛ يتوقّف البوت بدل العمل بلا حماية إذا تعذّر تحميله. التفاصيل الكاملة في
[`docs/NSFW_FILTER.md`](docs/NSFW_FILTER.md).

## حماية البوت من السبام والسلوك البشري

- في وضع `AUTO`، إذا أرسل مستخدم عددًا كبيرًا من الصور/الفيديوهات دفعة واحدة
  (افتراضيًا أكثر من 6 خلال 60 ثانية)، يتوقف التحويل التلقائي له مؤقتًا لمدة
  5 دقائق ويصل تنبيه واحد فقط. الأوامر الصريحة `#sticker` و`#audio` تبقى متاحة.
- بعد استهلاك الحصة اليومية، لا يكرر البوت رسالة "انتهت الحصة" مع كل رسالة؛
  الحد الأقصى 3 تنبيهات لكل مستخدم خلال نافذة الحصة (متتبع في SQLite).
- الإرسال يحاكي الإنسان: تأخير عشوائي، مؤشر كتابة للرسائل النصية، وتسلسل إرسال
  لكل محادثة حتى لا تصل عشرات الردود في اللحظة نفسها.
- الأخطاء والمهام الميتة تُسجّل في `logs/errors.log` مع stack trace، بينما تبقى
  سجلات التشغيل العادية في مخرجات pino.

## أمثلة

| السيناريو | الأمر | النتيجة |
|---|---|---|
| صورة | `#sticker` أو إرسال مباشر في `AUTO` | ملصق WebP 512×512 |
| فيديو | `#sticker` | ملصق متحرك بدون صوت |
| فيديو | `#audio` | ملصق صوتي واحد، أو رسالة خطأ واضحة |
| رسالة صوتية | `#audio` | ملصق غلاف بصوت، أو رسالة خطأ واضحة |
| GIF / WebP | `#sticker` | ملصق متحرك/ثابت |
| مجموعة | `#mode auto` | تحويل تلقائي (مشرف فقط) |
| حقوق | `#name` / `#author` | اسم ومؤلف الحزمة |

أمثلة كاملة مع الصور في [`examples/README.md`](examples/README.md).
واجهة تفاعلية على [الموقع](https://rn0x.github.io/whatsapp-sticker/).

## الأسئلة الشائعة

**هل البوت رسمي من واتساب؟**
لا. `whatsapp-web.js` عميل غير رسمي، وقد يخالف شروط خدمة واتساب. استخدمه على
مسؤوليتك.

**هل رقم البوت ثابت؟**
لا. قد يتغير عند حظر الحساب. تحقق من [الموقع](https://rn0x.github.io/whatsapp-sticker/)
أو [المجموعة](https://chat.whatsapp.com/GioKV9P2pwwFdfnN04qBlT).

**كيف أرسل ملصقًا صوتيًا؟**
ردّ على فيديو أو رسالة صوتية بـ`#audio` أو `#sound`. راجع [ملصقات الصوت](#ملصقات-الصوت).

**هل يعمل في المجموعات؟**
نعم. الأوضاع: `OFF`، `AUTO`، `MENTION_ONLY`، `COMMAND_ONLY`. المشرف يغيّرها
بـ`#mode`.

**هل يحفظ محتوى الرسائل؟**
لا يحفظ نص الرسائل. تُحفظ حالات المهام في SQLite، وتُستخدم الوسائط مؤقتًا
للمعالجة والكاش. راجع [`docs/PRIVACY.md`](docs/PRIVACY.md).

**كيف أشغّله بنفسي؟**
راجع [التشغيل السريع](#التشغيل-السريع) و[`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

## المراقبة

```text
GET /healthz   → 200 دائماً إذا كانت العملية حية
GET /readyz    → 200 فقط إذا كانت SQLite قابلة للكتابة والواتساب متصل
GET /metrics   → Prometheus: عدّادات المهام، الحصص، الكاش، uptime
```

مقاييس مهمة: `sticker_bot_ready`, `sticker_bot_jobs{state="dead"}`,
`sticker_bot_jobs{state="queued"}`, `sticker_bot_dead_total`,
`sticker_bot_media_cache_bytes`.

## الاختبارات

```bash
npm test
```

يستخدم `node:test` فقط، ويغطي معايير القبول التسعة:

| المعيار | الملف |
|---|---|
| ذرّية الحصة: 100 حجز متوازٍ عند حد 10 | `test/quota.test.mjs` |
| استعادة مهمة `running` بعد إعادة تشغيل | `test/restart.test.mjs` |
| منع تحويل نفس الوسائط مرتين | `test/media.test.mjs` |
| عدم احتكار مستخدم واحد للعمال | `test/fairness.test.mjs` |
| كسر حد المعدل = تأجيل لا فقدان | `test/ratelimit.test.mjs` |
| رفض `#mode` من غير مشرف | `test/modes.test.mjs` |
| ترحيب مرة واحدة تحت التزامن | `test/onboarding.test.mjs` |
| وسائط تالفة = خطأ لطيف بلا crash | `test/media.test.mjs` |
| إيقاف لطيف بلا lease عالق | `test/shutdown.test.mjs` |

توجد أيضًا اختبارات إضافية للترحيب عند أول رسالة نصية، ومنع ازدواج أول
`#help`، وأمر `#audio` على فيديو/رسالة صوتية، والرسائل الميتة.

## بنية المشروع

```text
sticker-bot/
├─ src/
│  ├─ index.mjs                # التشغيل والإيقاف اللطيف
│  ├─ config.mjs               # zod لكل متغيرات البيئة
│  ├─ logger.mjs
│  ├─ db/                      # connection, migrations, repositories
│  ├─ queue/                   # queue, scheduler, states
│  ├─ whatsapp/                # client, router, triggers, sender
│  ├─ sticker/                 # pipeline, audio-sticker, sound-sticker, metadata, limits
│  ├─ domain/                  # modes, settings, quota, ratelimit, dedup, onboarding
│  ├─ commands/                # كل أمر + registry
│  ├─ http/health.mjs
│  └─ util/
├─ test/
├─ docs/                       # ARCHITECTURE, COMMANDS, DATABASE, DEPLOYMENT, TROUBLESHOOTING, NSFW_FILTER, PRIVACY
├─ site/                       # landing page (GitHub Pages) + manifest/robots/sitemap
├─ assets/                     # banner, logo, architecture, screenshots, group card
├─ examples/                   # أمثلة الاستخدام
├─ .github/                    # CI + Pages workflows + issue/PR templates
├─ .env.example
├─ Dockerfile
├─ docker-compose.yml
├─ package.json
└─ README.md
```

## ترقية الحزم

كل النسخ مثبّتة **exact** بدون `^`. للتحقق من توفر إصدار أحدث:

```bash
npm outdated
npm view whatsapp-web.js version
npm view better-sqlite3 version
```

خطوات الترقية الآمنة:

1. خذ نسخة احتياطية من `data/` و`.wwebjs_auth/`.
2. أوقف البوت بلطف (SIGTERM).
3. حدّث النسخ في `package.json`، ثم `npm install` لتحديث القفل.
4. `npm ci && npm test && npm run migrate`.
5. أعد التشغيل واختبر صورة وفيديو وGIF وأمرًا إداريًا.

> `whatsapp-web.js` يتتبع داخليات WhatsApp Web؛ لا تحدّثه دون اختبار يدوي،
> وأعد فحص دعم ملصقات الصوت بعد كل ترقية.

### ملاحظة `npm audit`

عند فحص النسخ المثبتة حاليًا، يبلّغ `npm audit --omit=dev` عن **16 ثغرة
(11 high، 5 moderate، لا critical)**، وكلها في تبعيات غير مباشرة تأتي عبر
`whatsapp-web.js`/`puppeteer` وحزمة `chromium-bidi` (منها نسخة zod قديمة
داخلية). `npm audit fix` يقترح **تخفيض** `whatsapp-web.js` إلى `1.34.2`، وهو
ليس إصلاحًا حقيقيًا ولا يتوافق مع النسخة المثبّتة في الخطة؛ لذلك لم يُطبّق.
راقب التنبيهات، وحدّث الحزم دفعة واحدة بعد اختبار يدوي شامل، ولا تشغّل
`npm audit fix --force` على الإنتاج.

## التوثيق

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — التصميم، الطوابير، الحصص، الأمان.
- [`docs/COMMANDS.md`](docs/COMMANDS.md) — كل أمر وصلاحياته وأمثلته.
- [`docs/DATABASE.md`](docs/DATABASE.md) — المخطط، الفهارس، النسخ الاحتياطي.
- [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) — Docker وsystemd وPM2 والترقية.
- [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md) — QR، Chromium، ffmpeg، الصوت، الطوابير.
- [`docs/NSFW_FILTER.md`](docs/NSFW_FILTER.md) — الفحص المحلي، النموذج، المراجعة، والأداء.
- [`docs/PRIVACY.md`](docs/PRIVACY.md) — الخصوصية والبيانات والاحتفاظ.
- [`examples/README.md`](examples/README.md) — أمثلة الاستخدام والنتائج.
- [`site/README.md`](site/README.md) — نشر صفحة GitHub Pages والتحقق من SEO.
- [`CONTRIBUTING.md`](CONTRIBUTING.md) و[`SECURITY.md`](SECURITY.md) و[`CHANGELOG.md`](CHANGELOG.md).

## المساهمة

نرحب بالمساهمات الصغيرة والمركزة. اقرأ [`CONTRIBUTING.md`](CONTRIBUTING.md)
قبل فتح Pull Request، ولا ترفع `.env` أو `data/` أو `.wwebjs_auth/` أو وسائط
خاصة. للثغرات الأمنية اتبع [`SECURITY.md`](SECURITY.md).

## المتبقي يدويًا

- نسخ `.env.example` إلى `.env` وتعبئة `ADMIN_NUMBERS` و`PAIRING_NUMBER` عند الحاجة.
- مسح QR أو إدخال رمز الاقتران مرة واحدة.
- ضبط النسخ الاحتياطي الدوري لـ`data/` و`.wwebjs_auth/`.
- تحديث رقم البوت وروابط الموقع عند تغيّر الحساب أو المجموعة.
- تفعيل GitHub Pages من **Settings ← Pages ← GitHub Actions**.
- مراجعة الشروط القانونية لواتساب قبل الاستخدام الإنتاجي.

## الترخيص

[MIT](LICENSE) © 2026 rn0x. المشروع غير رسمي وغير مرتبط بشركة WhatsApp/Meta.

---

## English summary

A production-oriented, crash-safe WhatsApp sticker bot built with
`whatsapp-web.js` and SQLite. Every job (download, conversion, send, welcome,
notice) is persisted before execution; leases, heartbeats and startup sweeps
recover work after crashes. It provides atomic rolling 24-hour quotas,
three-scope token-bucket rate limiting, fair scheduling with per-user
concurrency limits and aging, SHA-256 deduplication, and a sharp/ffmpeg media
pipeline producing 512×512 WebP stickers under 1 MB.

Features include English commands with Arabic replies, per-user/group/global
rights inheritance, private and group chat modes, one-time onboarding, pino
JSON logs, `/healthz`, `/readyz`, `/metrics`, Docker Compose, systemd and PM2
examples. A local ONNX classifier screens every visual source in a worker
thread before conversion; blocked media is held for human review and global
admins can approve or reject it with `#nsfw`. Audio stickers are **not**
officially supported by `whatsapp-web.js@1.34.8`; the feature is opt-in and
capability-detected. The explicit `#audio` command (or `#sound`) sends a single
embedded sound sticker, and if the experimental bridge or the send fails, the
bot replies with a clear error and sends no partial sticker or voice note —
there is no two-message fallback.

**Links:** [Landing page](https://rn0x.github.io/whatsapp-sticker/) ·
[Bot](https://wa.me/966569697241) ·
[Sticker World group](https://chat.whatsapp.com/GioKV9P2pwwFdfnN04qBlT) ·
[GitHub](https://github.com/rn0x/whatsapp-sticker).

**Bot number:** `+966 56 969 7241` — this number can change if the account is
banned. Check the landing page or the WhatsApp group before messaging.

Quick start: `npm ci`, `cp .env.example .env`, `npm test`, `npm start`, then scan
the QR code. See the docs above for production deployment and troubleshooting.
The `site/` directory contains a static Arabic-first landing page deployed with
GitHub Actions to GitHub Pages.

**Privacy:** message text is not archived; job state and media are stored for
processing and cache. See `docs/PRIVACY.md`.

**License:** MIT. This project is unofficial and not affiliated with WhatsApp or
Meta.

**Legal:** `whatsapp-web.js` is unofficial and may violate WhatsApp's Terms of
Service. Use at your own risk.
