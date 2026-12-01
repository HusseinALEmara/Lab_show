# تشغيل التجارب على نواة واحدة / Running experiments on one CPU core

الهدف: ألّا تأخذ تجارب Lab show وقتاً من أنوية مشاريع أخرى على نفس الجهاز (مثل خادم Kaggle).

## الأسهل
```sh
sh tools/run-on-one-core.sh npm test        # النواة 0
CORE=3 sh tools/run-on-one-core.sh npm run e2e
```
اختر نواة غير مشغولة (`nproc` لعدد الأنوية، و`top` ثم الضغط على `1` لرؤية الحمل).

## بدائل
- Docker: `docker run --cpuset-cpus=3 --memory=1g ...`
- systemd: `systemd-run --scope -p AllowedCPUs=3 -p MemoryMax=1G <command>`
- Python داخل نوتبوك: `os.sched_setaffinity(0, {3})` ثم تشغيل العملية الفرعية

## حدود صريحة
- هذا يقيّد **المعالج فقط**. الذاكرة والقرص والشبكة تبقى مشتركة؛ استعمل `--memory` / `MemoryMax` إن كان الخادم مزدحماً.
- لا يضمن أن المشاريع الأخرى لن تستعمل نفس النواة؛ لعزل كامل يجب أن يُحجز الرقم لك من إدارة الخادم.
- لم أستطع الوصول إلى خادم Kaggle الخاص بك من بيئتي؛ جُرِّب السكربت هنا فقط (`Cpus_allowed_list: 0`).
