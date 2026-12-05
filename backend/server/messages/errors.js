// Every refusal the session server sends carries a stable `error` key (translated by the
// interface, see frontend/language/i18n.js: `err.<key>`) and an Arabic `message` kept for older
// clients. A test checks that every key here has an Arabic and an English translation.
const MESSAGES = {
    'host-only': 'هذا الإجراء متاح من نافذة التطبيق على هذا الجهاز فقط.',
    'bad-code': 'كلمة السر غير صحيحة أو انتهت صلاحية الرابط.',
    'code-taken': 'هذا الرمز مستخدم بالفعل؛ اختر رمزاً آخر.',
    'incompatible': 'إصدارات التطبيق غير متوافقة؛ حدّث كلا الجهازين إلى النسخة نفسها.',
    'global-auth': 'رابط الجلسة غير صالح لهذا الرمز.',
    'bad-name': 'أدخل اسماً من 3 إلى 32 حرفاً أو رقماً.',
    'no-active-share': 'لا توجد مشاركة نشطة.',
    'start-sharing-first': 'ابدأ بث الشاشة أولاً.',
    'control-local-only': 'التحكم بالمفاتيح متاح داخل الشبكة المحلية فقط، وممنوع في الوضع العالمي.',
    'not-broadcasting': 'هذا البث غير متاح حالياً.',
    'peer-gone': 'لم يعد هذا الجهاز متصلاً.',
    'key-not-allowed': 'هذا المفتاح غير مسموح.',
    'control-not-allowed': 'لم يفعّل صاحب البث التحكم.',
    'session-full': 'وصل البث إلى الحد الأقصى للمشاهدين.',
    'device-busy': 'جهاز صاحب البث لا يتحمل أكثر من هذا العدد من المشاهدين الآن.',
    'bad-feed': 'عنوان البث المرسل غير صالح.',
    'not-in-session': 'لست ضمن هذه الجلسة.',
    'relay-attach-failed': 'تعذر ربط جهاز الإعادة بالوالد.',
    'no-public-address': 'تعذر إنشاء رابط عالمي؛ تأكد من اتصال الإنترنت ثم أعد المحاولة.',
    'tunnel-rate-limited': 'خدمة النفق المجانية من Cloudflare ترفض مؤقتاً روابط جديدة من هذه الشبكة لكثرتها. أعد المحاولة بعد بضع دقائق، أو اضبط نطاق مؤسستك في ملف .env.',
    'create-cancelled': 'تم إيقاف إنشاء الرابط.',
    'no-room': 'لا يوجد بث عمومي بهذا الرمز.',
    'bad-token': 'رابط البث العمومي غير صالح.',
    'room-full': 'البث العمومي ممتلئ.',
    'not-in-room': 'لست داخل هذا البث العمومي.',
    'empty-comment': 'اكتب تعليقاً أولاً.',
    'comment-rate': 'تعليقات كثيرة؛ انتظر قليلاً.',
    'bad-request': 'طلب غير صالح.',
    'no-session': 'لا توجد جلسة بث واحد نشطة.',
    'too-many-attempts': 'محاولات خاطئة كثيرة؛ انتظر بضع دقائق ثم أعد المحاولة.',
    'link-paused': 'محاولات خاطئة كثيرة على هذا الرابط من أجهزة عدة؛ أُوقف الانضمام إليه بضع دقائق.',
    'tls-unavailable': 'تعذر تجهيز التشفير على هذا الجهاز، فلم يُنشأ الرابط. أعد تشغيل التطبيق ثم حاول مجدداً.'
};

module.exports = { MESSAGES };
