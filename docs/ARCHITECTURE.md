# Lab show — خريطة الملفات / File map

نسخة 2026-12-01 (فرع `hardening/2026-12-01`). هذا ملف جديد؛ لا يستبدل README.md بل يشرح أين يوجد كل شيء.

## الجذر
| الملف | عمله |
|---|---|
| `main.js` | نافذة Electron، تشغيل الخادم المحلي، إخفاء إشعارات ويندوز أثناء المشاركة (مع نسخة احتياطية تُستعاد بعد أي انهيار) |
| `preload.js` | الجسر الآمن بين الواجهة وبين `main.js` |
| `renderer/` | صفحات الواجهة (`index.html`, `room.js`, `styles.css`) |
| `tools/` | سكربتات مساعدة: `run-on-one-core.sh` (نواة واحدة)، `fetch-cloudflared.js`، `global-relay.js`، `preview-server.js` |
| `tests/` | الاختبارات (`npm test`) و`tests/e2e/` (يحتاج Docker) |

## `src/network/` — الشبكة والخادم
| الملف | عمله |
|---|---|
| `server.js` | **خادم الجلسة** (express + socket.io): معالجات الأحداث وربط بقية الوحدات. ما زال أكبر ملف (~1000 سطر) |
| `socket-helpers.js` | دوال صغيرة بلا حالة: `fail`, `safeCallback`, `safePayload`, `on`, `isMediaChunk` |
| `join-page.js` | صفحة `/j` التي تفتح عند لصق الرابط في متصفح (تُنظِّف الرمز: حروف وأرقام فقط، 12 كحد أقصى) |
| `lan-probe.js` | فحص UDP على الشبكة المحلية: هل الرمز مستخدم عند جهاز آخر؟ + ثابت المنفذ `41234` |
| `errors.js` | جدول رسائل الأخطاء (`MESSAGES`) |
| `net-utils.js` | عناوين الشبكة: loopback، الشبكة الفرعية، `clientAddress` (يثق بترويسة Cloudflare فقط إذا جاءت من الجهاز نفسه) |
| `session-store.js` / `room-store.js` | حالة الجلسات وغرف البث |
| `links.js` | بناء الروابط (محلي / عالمي) |
| `tunnel.js` | نفق Cloudflare Quick Tunnel |
| `upnp.js` | فتح/إغلاق منافذ الراوتر (`map`, `unmap`, `release`) |
| `turn-server.js` | مرحّل TURN للحالات التي يفشل فيها الاتصال المباشر |
| `discovery.js` | اكتشاف الأجهزة في الشبكة المحلية |
| `global-relay.js` | مرحّل اختياري للروابط العالمية |
| `backend.js` | يجمع tunnel + upnp + إعدادات التشغيل |

## `src/security/` — الحماية
| الملف | عمله |
|---|---|
| `attempt-limiter.js` | حد المحاولات الفاشلة لكل عنوان زائر (15 خطأ / 5 دقائق ← قفل 5 دقائق) |
| `password-policy.js` | سياسة كلمة السر على الخادم: فارغة، أو 6–32 حرفاً `A-Za-z0-9_-`، وغير شائعة |
| `traffic-limiter.js` | حد معدّل الرسائل لكل اتصال |
| `notifications.js` | إخفاء الإشعارات + النسخة الاحتياطية والاستعادة |
| `keyboard-controls.js` | قائمة المفاتيح المسموح بالتحكم بها عن بُعد |

## `src/ui/`، `src/media/`، `src/config/`
واجهة (`app.js`, `i18n.js`, `settings.js`, `screen-adapter.js`)، الوسائط (`ws-media.js` مسار WebSocket الاحتياطي، `adaptive-quality.js`)، والإعدادات (`protocol.js`, `session-fields.js`, `app-storage.js`, `app-lifecycle.js`).

## أوامر
- `npm run check` — فحص صياغة كل الملفات
- `npm test` — كل الاختبارات
- `npm run test:1core` — نفس الاختبارات على نواة واحدة (انظر `docs/ONE-CORE.md`)
