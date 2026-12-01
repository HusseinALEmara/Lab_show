// Every refusal the session server sends carries a stable `error` key (translated by the
// interface, see src/ui/i18n.js: `err.<key>`) and an Arabic `message` kept for older
// clients. A test checks that every key here has an Arabic and an English translation.
const MESSAGES = {
    'host-only': 'هذا الإجراء متاح من نافذة التطبيق على هذا الجهاز فقط.',
    'bad-code': 'الرمز غير صحيح أو منتهي.',
    'code-taken': 'هذا الرمز مستخدم بالفعل؛ اختر رمزاً آخر.',
    'bad-password': 'كلمة السر غير صحيحة.',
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
    'session-full': 'وصل البث إلى الحد الأقصى للمشاهدين (20 شخصاً).',
    'not-in-session': 'لست ضمن هذه الجلسة.',
    'relay-attach-failed': 'تعذر ربط جهاز الإعادة بالوالد.',
    'no-public-address': 'تعذر إنشاء رابط عالمي؛ تأكد من اتصال الإنترنت ثم أعد المحاولة.',
    'no-room': 'لا يوجد بث عمومي بهذا الرمز.',
    'bad-token': 'رابط البث العمومي غير صالح.',
    'room-full': 'البث العمومي ممتلئ.',
    'not-in-room': 'لست داخل هذا البث العمومي.',
    'empty-comment': 'اكتب تعليقاً أولاً.',
    'comment-rate': 'تعليقات كثيرة؛ انتظر قليلاً.',
    'bad-request': 'طلب غير صالح.',
    'no-session': 'لا توجد جلسة بث واحد نشطة.',
    'weak-password': 'كلمة السر غير مقبولة: من 6 إلى 32 حرفاً إنجليزياً أو رقماً أو - _ ، وغير شائعة.',
    'too-many-attempts': 'محاولات خاطئة كثيرة؛ انتظر بضع دقائق ثم أعد المحاولة.'
};

module.exports = { MESSAGES };
