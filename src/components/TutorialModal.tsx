import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  Crop,
  Download,
  FileUp,
  FolderOpen,
  Keyboard,
  MousePointer2,
  Paintbrush,
  PanelLeft,
  PanelRight,
  Pipette,
  ScanText,
  Search,
  ShieldCheck,
  X,
  Eye,
  Undo2,
  Wand2,
  Camera,
  Sliders,
} from 'lucide-react';

interface TutorialModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface TutorialItem {
  id: string;
  title: string;
  summary: string;
  steps: string[];
  tip?: string;
}

interface TutorialSection {
  id: string;
  title: string;
  shortTitle: string;
  description: string;
  icon: React.FC<{ className?: string }>;
  items: TutorialItem[];
}

const TUTORIAL_SECTIONS: TutorialSection[] = [
  {
    id: 'start',
    title: 'البداية واستيراد الملفات والصور',
    shortTitle: 'الاستيراد والبداية',
    description: 'طريقة فتح ملفات PDF، واستيراد صور الكاميرا غير الممسوحة ضوئياً، والوصول إلى الملفات الأخيرة داخل مجلد ClarityPDF.',
    icon: FileUp,
    items: [
      {
        id: 'import-pdf',
        title: 'استيراد ملف PDF (رقمي أو ممسوح)',
        summary: 'يمكنك سحب ملف PDF وإفلاته داخل مربع الرفع في الصفحة الرئيسية أو النقر لاختيار ملف من جهازك.',
        steps: [
          'اسحب الملف إلى المنطقة البيضاء في الصفحة الرئيسية أو اضغط على زر «اختيار ملف PDF أو صورة».',
          'تُفتح الصفحة فوراً وتظهر مصغّرات باقي الصفحات في الشريط الجانبي إذا كان المستند متعدد الصفحات.',
          'لتبديل الملف لاحقاً دون إغلاق البرنامج، اضغط على زر «PDF / صورة» في الشريط العلوي.',
          'في ملفات PDF الرقمية يُستخرج النص مباشرة وبسرعة فائقة؛ وفي الصفحات المصوّرة أو الممسوحة ضوئياً اضغط على «مسح الصفحة» أو ارسم مربعاً حول الجزء المطلوب.',
        ],
        tip: 'يفضّل استخدام أداة «تحديد منطقة» عند تعديل رقم أو تاريخ أو اسم واحد فقط داخل صفحة ممسوحة لتسريع العمل ورفع الدقة.',
      },
      {
        id: 'import-photo',
        title: 'استيراد صور الكاميرا والهاتف (غير الممسوحة ضوئياً)',
        summary: 'يدعم التطبيق صور JPG و PNG و WebP، ويكتشف تلقائياً إذا كانت الصورة ملتقطة بكاميرا مائلة أو مظلّمة أو ذات خلفية.',
        steps: [
          'اختر الصورة العادية كما هي من جهازك أو اسحبها إلى منطقة الرفع.',
          'إذا كانت الصورة غير ممسوحة ضوئياً، تظهر نافذة «تحسين الصورة وتحويلها إلى مسح ضوئي» تلقائياً.',
          'اسحب الزوايا الأربع لإحاطة حدود الورقة الحقيقية فقط وتصحيح الميلان والمنظور.',
          'اختر وضع الإضاءة المناسب: «مستند أبيض ناصع» لإزالة الظلال وتوضيح الحبر، أو «أبيض وأسود حاد» للوصولات والفواتير، أو «ألوان محسّنة» لحفظ الأختام والتوقيعات الملوّنة.',
          'اضغط تأكيد لتحويل الصورة إلى PDF نظيف جاهز للتعديل، أو اختر «الإبقاء على الأصل» لفتحها دون معالجة.',
        ],
      },
      {
        id: 'local-folder',
        title: 'مجلد ClarityPDF والملفات الأخيرة',
        summary: 'ينشئ تطبيق سطح المكتب تلقائياً مجلداً خاصاً بشركتك داخل مجلد المستندات لحفظ نسخة من ملفاتك التي تعمل عليها.',
        steps: [
          'المسار على Windows: Documents\\ClarityPDF\\ — وعلى macOS: ~/Documents/ClarityPDF/.',
          'داخل المجلد ستجد مجلد files/ للنسخ المحفوظة من ملفات PDF، وملف db.json لفهرس الملفات الأخيرة، وملف الترخيص الدائم.',
          'تظهر قائمة «الملفات الأخيرة» مباشرة في الصفحة الرئيسية لتفتح أي مستند بنقرة واحدة، مع زر لإزالته من القائمة أو فتح المجلد مباشرة.',
          'جميع الملفات والتعديلات تبقى على جهازك فقط ولا تُرسل إلى أي خادم خارجي.',
        ],
      },
    ],
  },
  {
    id: 'topbar-canvas',
    title: 'الشريط العلوي وأدوات اللوحة الوسطى',
    shortTitle: 'الأدوات واللوحة',
    description: 'كل أداة في الشريط العلوي وشريط الأدوات العائم أسفل الصفحة وكيفية التحكم الدقيق بالنصوص والصور.',
    icon: MousePointer2,
    items: [
      {
        id: 'topbar',
        title: 'عناصر الشريط العلوي',
        summary: 'التحكم السريع بالملف المفتوح والألواح الجانبية وحفظ النتيجة النهائية.',
        steps: [
          'زر «المحرر» (عند إخفائه): يُعيد فتح الشريط الأيمن للتحرير اليدوي.',
          'اسم الملف وعدد الصفحات: يوضح المستند المفتوح حالياً.',
          'زر «الدليل»: يفتح هذا الشرح الكامل في أي وقت دون فقدان تعديلاتك.',
          'زر «PDF / صورة»: يفتح ملفاً جديداً أو صورة جديدة.',
          'زر «تنزيل PDF»: يظهر بجانبه عدد التعديلات ويفتح نافذة معاينة صور قبل وبعد لكل تغيير قبل الحفظ.',
          'زر «المساعد» (عند إخفائه): يُعيد فتح الشريط الأيسر لأوامر التحرير السريعة.',
        ],
      },
      {
        id: 'tool-select',
        title: 'أداة التحرير (Select)',
        summary: 'الأداة الافتراضية لاختيار النصوص وتعديل موقعها وحجمها وزاويتها مباشرة فوق الصفحة.',
        steps: [
          'انقر على أي نص في الصفحة أو في القائمة اليمنى لتحديده.',
          'اسحب الإطار من الوسط لتحريك النص، وستظهر أدلة محاذاة تلقائية لتوسيطه أو موازنته مع السطور المجاورة.',
          'اسحب المقابض الجانبية أو الزوايا لتكبير أو تصغير مساحة الإطار.',
          'اسحب المقبض الدائري أعلى الإطار لتدوير النص ومطابقته مع ميل الصفحة.',
          'اضغط على مفتاح Esc في أي لحظة للعودة إلى أداة التحديد أو إلغاء التحديد الحالي.',
        ],
      },
      {
        id: 'tool-region',
        title: 'أداة تحديد منطقة (OCR / إضافة نص جديد)',
        summary: 'ارسم مربعاً محكماً حول أي نص أو رقم لم يظهر في المسح التلقائي، أو فوق مساحة فارغة لكتابة نص جديد.',
        steps: [
          'فعّل أداة «تحديد منطقة» من الشريط العائم أسفل الصفحة.',
          'اسحب مربعاً ضيقاً يحيط بالنص أو الرقم المطلوب بدقة مع أقل هامش زائد ممكن.',
          'إذا احتوت المنطقة على نص، يتم استخراجه تلقائياً مع تقدير اتجاهه وحجمه ولونه ولون خلفيته.',
          'إذا كانت المنطقة فارغة تماماً، يضيف البرنامج مربع نص جديداً يمكنك الكتابة فيه مباشرة.',
        ],
        tip: 'لتفادي أخطاء قراءة الأرقام والتواريخ المدمجة مع العربية، اجعل المربع محكماً حول القيمة أو العبارة المطلوبة فقط.',
      },
      {
        id: 'tool-brush',
        title: 'أداة فرشاة الخلفية (Brush)',
        summary: 'رسم حر بلون خلفية الورقة لإخفاء آثار الخطوط القديمة أو البقع أو الحبر المتبقي حول التعديل.',
        steps: [
          'اضغط زر «فرشاة» من الشريط السفلي أو «ابدأ الرسم» من الشريط الأيمن.',
          'يظهر شريط تحكم علوي يتيح اختيار اللون مباشرة أو الضغط على مربع لون الخلفية المكتشف أو استخدام «التقاط» لأخذ لون الورقة من أي نقطة.',
          'اضبط سُمك الفرشاة من 2px إلى 20px حسب حجم الأثر المراد إخفاؤه.',
          'اختر طبقة الرسم: «خلف النص» لتظليل الورقة تحت النص المعدّل، أو «فوق النص» لتغطية جزء من نص أو خط.',
          'يمكنك التراجع عن آخر ضربة أو مسح ضربات الفرشاة بالكامل من الشريط الأيمن، ثم اضغط «تم».',
        ],
      },
      {
        id: 'tool-scan-zoom-compare',
        title: 'مسح الصفحة، التكبير، المقارنة، والتراجع',
        summary: 'أدوات المعاينة والتحكم الكامل بالتعديلات في الشريط السفلي العائم.',
        steps: [
          'التنقل بين الصفحات: أسهم السابق/التالي أو النقر على مصغّر الصفحة في الشريط الجانبي (للمستندات متعددة الصفحات).',
          'التكبير والتصغير (+ / -): يمكنك الضغط على نسبة التكبير لملاءمة عرض الصفحة تلقائياً داخل الشاشة.',
          'زر «مسح الصفحة»: يقرأ جميع النصوص والأرقام في الصفحة مع الحفاظ التلقائي على أي تعديلات أجريتها مسبقاً.',
          'زر «مقارنة»: اضغط مع الاستمرار لإخفاء جميع التعديلات مؤقتاً ورؤية الصفحة الأصلية للمقارنة المباشرة.',
          'التراجع والإعادة (Undo / Redo): يدعم التراجع والإعادة عبر الأزرار أو باختصارات Ctrl+Z و Ctrl+Shift+Z.',
        ],
      },
    ],
  },
  {
    id: 'right-sidebar',
    title: 'الشريط الأيمن (المحرر اليدوي الكامل)',
    shortTitle: 'الشريط الأيمن',
    description: 'دليل مفصّل لكل قسم وحقل داخل الشريط الأيمن لضبط النص والخط واللون والقص والملمس بدقة احترافية.',
    icon: PanelRight,
    items: [
      {
        id: 'right-list',
        title: 'قائمة النصوص والبحث وتبويبا الكل / المعدّل',
        summary: 'عند عدم تحديد نص، يعرض الشريط الأيمن فهرساً كاملاً لجميع النصوص المكتشفة في الصفحة.',
        steps: [
          'استخدم حقل «ابحث عن نص أو رقم…» للعثور الفوري على اسم أو تاريخ أو مبلغ داخل صفحة مزدحمة.',
          'انتقل بين تبويب «الكل» وتبويب «المعدّل» لمراجعة العناصر التي غيّرتها فقط.',
          'عند تمرير المؤشر فوق أي عنصر في القائمة، يبرز إطاره مباشرة على الصفحة لتتعرف عليه قبل النقر.',
          'انقر على أي عنصر للانتقال إلى صفحة تحريره الكاملة، واستخدم زر «كل النصوص» للعودة إلى القائمة.',
        ],
      },
      {
        id: 'right-text-style',
        title: 'تحرير النص، نوع الخط، الحجم، السُمك، المحاذاة والاتجاه',
        summary: 'تحكم كامل بمحتوى الكتلة النصية وتنسيقها لتندمج تماماً مع خط المستند الأصلي.',
        steps: [
          'حقل «محتوى النص»: اكتب النص البديل مباشرةً. يظهر أسفله النص الأصلي للمقارنة، وزر السهم الدائري في الأعلى لاستعادة الأصل.',
          '«نوع الخط»: مقسّم إلى خطوط عربية (مثل Noto Naskh Arabic و Amiri و Noto Sans Arabic) وخطوط لاتينية.',
          '«الحجم (نقطة)»: عدّل حجم الخط بدقة تصل إلى 0.5 نقطة.',
          '«السُمك»: اختر من خفيف (300) حتى عريض جداً (800) لمطابقة سماكة الحبر الأصلي.',
          'صف «المحاذاة والمائل والاتجاه»: اختر يمين/وسط/يسار، فعّل الخط المائل (I)، أو بدّل اتجاه الكتابة يدوياً بين «عربي» و«لاتيني» عند الحاجة.',
          'للنصوص المضافة يدوياً يظهر زر سلة المهملات أعلى الشريط لحذف الكتلة بالكامل.',
        ],
      },
      {
        id: 'right-color',
        title: 'لون الحبر والقطارة (Eyedropper)',
        summary: 'طابق لون الحبر الحقيقي في المستند بدلاً من الاكتفاء باللون الأسود الصريح.',
        steps: [
          'اختر اللون من مربع الألوان أو اكتب رمز HEX يدوياً (مثل #1a1a1a).',
          'اضغط زر «التقاط» لتفعيل القطارة، ثم انقر فوق أي حرف واضح داخل الصفحة لنسخ لونه الحقيقي فوراً.',
        ],
        tip: 'في المستندات المصوّرة يكون لون الحبر غالباً رمادياً داكناً أو أزرق مائلاً للأسود؛ استخدام «التقاط» يمنحك تطابقاً طبيعياً.',
      },
      {
        id: 'right-cutpad',
        title: 'القص خارج الإطار (إزالة بقايا الحروف)',
        summary: 'يتحكم في مقدار توسيع مساحة مسح النص الأصلي خارج حدود الإطار بالضبط.',
        steps: [
          'مرّر المؤشر فوق قسم «القص خارج الإطار» ليظهر خط إرشادي واضح على الصفحة يبيّن حدود المسح الفعلية.',
          'اسحب شريط «جميع الجوانب» لتوسيع المسح بالتساوي (من 0 إلى 12 نقطة).',
          'أو عدّل كل جهة بشكل مستقل: أعلى، يمين، أسفل، يسار (حتى 24 نقطة) لإزالة ذيل حرف أو علامة قديمة دون المساس بالسطر المجاور.',
          'القيمة 0 تعني القص داخل الإطار فقط. اضغط «إعادة ضبط ٠» للعودة السريعة.',
        ],
      },
      {
        id: 'right-brush',
        title: 'قسم فرشاة الخلفية داخل الشريط الأيمن',
        summary: 'إدارة كاملة لأداة التغطية الحرة من نفس مكان تحرير النص.',
        steps: [
          'اضغط «ابدأ الرسم» لتفعيل الفرشاة على الصفحة، ثم اضغط «إيقاف الرسم» عند الانتهاء.',
          'استخدم مربع اللون أو المربع الصغير للون الخلفية المكتشف تلقائياً أو زر «التقاط».',
          'اضبط السُمك (2px – 20px) واختر «خلف النص» أو «فوق النص».',
          'تظهر أزرار التراجع عن آخر ضربة ومسح كل الضربات فور وجود رسم على الصفحة.',
        ],
      },
      {
        id: 'right-optical',
        title: 'الضبط البصري والموضع الدقيق',
        summary: 'قسم قابل للطي يجعل النص الجديد يبدو وكأنه مطبوع أو ممسوح ضوئياً مع نفس الورقة.',
        steps: [
          'وضع الملاءمة: اختر «ملاءمة الإطار» لجعل النص يملأ عرض الإطار تلقائياً، أو «حفظ الحجم الأصلي» لتثبيت حجم النقطة كما أدخلته.',
          '«تباعد الأحرف»: لتضييق أو توسيع المسافة بين الأحرف ومطابقة طول السطر الأصلي.',
          '«نعومة المسح»: لإضافة نعومة خفيفة تحاكي دقة الماسح الضوئي بدلاً من الحواف الحادة.',
          '«ملمس الورق»: لدمج تحبّب الورقة الطبيعي داخل الحروف المعدّلة.',
          '«زاوية الميل»: لتدوير النص بدقة 0.2 درجة لمطابقة الورقة المائلة.',
          '«كثافة الحبر»: لتعديل شفافية الحبر (من 35% إلى 100%).',
          '«تحريك النص»: أزرار الأسهم الأربعة لتحريك النص بمقدار نصف نقطة (0.5 pt) لكل نقرة.',
        ],
      },
    ],
  },
  {
    id: 'left-sidebar',
    title: 'الشريط الأيسر (المساعد السريع والذاكرة)',
    shortTitle: 'الشريط الأيسر',
    description: 'كيف تستخدم أوامر التحرير السريعة والمطابقة التلقائية وذاكرة التعلّم المحلية لعرض صور قبل وبعد.',
    icon: PanelLeft,
    items: [
      {
        id: 'left-commands',
        title: 'كتابة أوامر التعديل السريعة',
        summary: 'اكتب طلبك بلغة طبيعية بالعربية أو الإنجليزية لتنفيذ التعديلات فوراً داخل جهازك.',
        steps: [
          'حدد النص أولاً (اختياري) أو اكتب طلبك مباشرة مثل: «غيّر المجموع إلى 600 الف» أو «أنحف قليلاً وأغمق» أو «أكبر بمقدار نقطتين».',
          'إذا لم تكن الصفحة ممسوحة بعد، سيقوم المساعد بمسحها تلقائياً قبل تنفيذ الأمر.',
          'يمكنك أيضاً استخدام الأزرار المقترحة السريعة عند فتح محادثة جديدة، أو زر «إلغاء» أثناء التنفيذ.',
        ],
      },
      {
        id: 'left-match',
        title: 'زر «مطابقة» وصور قبل / بعد',
        summary: 'عند تعديل أي نص، يظهر زر «مطابقة» أعلى الشريط الأيسر لتحسين التناسق مع الأصل.',
        steps: [
          'اضغط «مطابقة» لمقارنة شكل التعديل مع الأصل وضبط الخط والسُمك والكثافة والتباعد والنعومة والميل تلقائياً.',
          'يعرض كل ردّ صور مقارنة مصغّرة «قبل» و«بعد» إلى جانب ملخص القيم التي تم تغييرها.',
        ],
      },
      {
        id: 'left-memory',
        title: 'ذاكرة التعلّم المحلية',
        summary: 'يتذكّر التطبيق تفضيلاتك في نوع الخط والسُمك والنعومة والموضع عبر تعديلاتك اليدوية السابقة.',
        steps: [
          'اضغط أيقونة الذاكرة بجانب عنوان «المساعد السريع» لعرض عدد التعديلات التي تم التعلّم منها.',
          'تُحفظ التفضيلات حسب نوع الكتابة (عربي / إنجليزي / أرقام) وآخر تصحيحاتك اليدوية.',
          'يمكنك في أي وقت الضغط على «مسح» لإعادة ضبط الذاكرة بالكامل.',
        ],
      },
    ],
  },
  {
    id: 'export-license-updates',
    title: 'المراجعة، التصدير، الترخيص والتحديثات',
    shortTitle: 'التصدير والترخيص',
    description: 'تأكيد كل تعديل بصرياً قبل التنزيل، وإدارة الترخيص الدائم، والتحديث للإصدارات الجديدة.',
    icon: Download,
    items: [
      {
        id: 'export-review',
        title: 'معاينة قبل / بعد وتنزيل ملف PDF',
        summary: 'قبل حفظ الملف النهائي، يعرض لك التطبيق كل تعديل أجريته في صور واضحة للمراجعة والتأكيد.',
        steps: [
          'اضغط على زر «تنزيل PDF» في الشريط العلوي.',
          'تفتح نافذة المراجعة وتعرض جميع التعديلات (النصوص وضربات الفرشاة) مع صورة «قبل» وصورة «بعد» لكل عنصر.',
          'اضغط على أي عنصر للانتقال مباشرة إلى صفحته وتعديله إذا لاحظت أي ملاحظة.',
          'بعد التأكد، اضغط «تأكيد وتنزيل PDF» لحفظ النسخة النهائية على جهازك وتحديث قائمة الملفات الأخيرة داخل مجلد ClarityPDF.',
        ],
      },
      {
        id: 'license',
        title: 'الترخيص الدائم (.claritylic)',
        summary: 'تفعيل مرة واحدة فقط بدون تسجيل دخول وبدون تاريخ انتهاء.',
        steps: [
          'من الصفحة الرئيسية اضغط «الترخيص» واختر أو اسحب ملف .claritylic المرسل لشركتك.',
          'يتحقق التطبيق من صحة التوقيع الرقمي محلياً بالكامل ثم يحفظ الترخيص داخل مجلد ClarityPDF.',
          'بعد التفعيل يعمل التطبيق مدى الحياة دون أي حاجة لإعادة الاستيراد أو تسجيل الدخول.',
        ],
      },
      {
        id: 'updates',
        title: 'التحقق من التحديثات',
        summary: 'تحديث سلس إلى الإصدارات الأحدث مع بقاء ملفاتك وترخيصك كما هما.',
        steps: [
          'من الصفحة الرئيسية اضغط زر «التحديثات» للبحث عن أي إصدار جديد.',
          'عند توفر إصدار جديد يظهر شريط يتيح لك تنزيله ثم إعادة تشغيل التطبيق لتثبيته.',
          'لا تتأثر ملفاتك في مجلد Documents/ClarityPDF ولا ملف الترخيص أثناء التحديث.',
        ],
      },
    ],
  },
  {
    id: 'shortcuts',
    title: 'اختصارات لوحة المفاتيح ونصائح سريعة',
    shortTitle: 'الاختصارات',
    description: 'اختصارات عملية لتسريع العمل اليومي على المستندات.',
    icon: Keyboard,
    items: [
      {
        id: 'keys',
        title: 'أهم الاختصارات',
        summary: 'تعمل الاختصارات مباشرة أثناء العمل على الصفحة (خارج حقول الكتابة).',
        steps: [
          'Ctrl + Z (أو Cmd + Z على Mac): تراجع عن آخر تعديل.',
          'Ctrl + Shift + Z (أو Cmd + Shift + Z على Mac): إعادة التعديل الذي تم التراجع عنه.',
          'Esc: الرجوع إلى أداة التحرير أو إلغاء تحديد الكتلة الحالية.',
          'Enter (داخل مربع أوامر المساعد الأيسر): إرسال الأمر · Shift + Enter لإضافة سطر جديد.',
        ],
      },
    ],
  },
];

export const TutorialModal: React.FC<TutorialModalProps> = ({ isOpen, onClose }) => {
  const [activeSectionId, setActiveSectionId] = useState(TUTORIAL_SECTIONS[0].id);
  const [query, setQuery] = useState('');

  const filteredSections = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return TUTORIAL_SECTIONS;
    return TUTORIAL_SECTIONS.map((section) => ({
      ...section,
      items: section.items.filter(
        (item) =>
          item.title.toLowerCase().includes(q) ||
          item.summary.toLowerCase().includes(q) ||
          item.steps.some((s) => s.toLowerCase().includes(q)) ||
          (item.tip && item.tip.toLowerCase().includes(q)),
      ),
    })).filter((s) => s.items.length > 0);
  }, [query]);

  if (!isOpen) return null;

  const isSearching = query.trim().length > 0;
  const activeSection =
    filteredSections.find((s) => s.id === activeSectionId) ?? filteredSections[0] ?? null;

  const quickLegend = [
    { icon: FileUp, label: 'استيراد PDF' },
    { icon: Camera, label: 'تحسين صورة كاميرا' },
    { icon: ScanText, label: 'مسح الصفحة' },
    { icon: Crop, label: 'تحديد منطقة' },
    { icon: Pipette, label: 'التقاط اللون' },
    { icon: Paintbrush, label: 'فرشاة الخلفية' },
    { icon: Sliders, label: 'الضبط البصري' },
    { icon: Wand2, label: 'مطابقة تلقائية' },
    { icon: Eye, label: 'مقارنة الأصل' },
    { icon: Undo2, label: 'تراجع / إعادة' },
    { icon: FolderOpen, label: 'مجلد ClarityPDF' },
    { icon: ShieldCheck, label: 'ترخيص دائم' },
  ];

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-2 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="دليل استخدام ClarityPDF الكامل"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[980px] h-[min(90dvh,760px)] rounded-2xl bg-white border border-[#e2e5ea] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-6 py-3.5 border-b border-[#e2e5ea] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#eef2ff] text-[#2563eb] flex items-center justify-center shrink-0">
              <BookOpen className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-[15px] font-bold text-[#111827] truncate">
                دليل استخدام ClarityPDF الكامل
              </h2>
              <p className="text-[11px] text-[#6b7280] truncate">
                شرح مفصّل لكل أداة وخيار في الشريط الأيمن والأيسر واستيراد الصور والتصدير
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق الدليل"
            className="w-8 h-8 rounded-lg text-[#6b7280] hover:text-[#111827] hover:bg-[#f3f4f6] flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search + Body */}
        <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
          {/* Sidebar Navigation */}
          <nav className="w-full md:w-[240px] shrink-0 border-b md:border-b-0 md:border-l border-[#e2e5ea] bg-[#fafbfc] flex flex-col min-h-0">
            <div className="p-3 border-b border-[#eceff3]">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#9ca3af] absolute right-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="ابحث داخل الدليل…"
                  className="w-full h-9 rounded-lg border border-[#d8dde6] bg-white pr-8 pl-3 text-xs text-[#111827] placeholder:text-[#9ca3af] focus:border-[#2563eb] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex md:flex-col overflow-x-auto md:overflow-y-auto p-2 gap-1">
              {filteredSections.map((section) => {
                const Icon = section.icon;
                const active = !isSearching && section.id === (activeSection?.id ?? '');
                return (
                  <button
                    key={section.id}
                    type="button"
                    onClick={() => {
                      setQuery('');
                      setActiveSectionId(section.id);
                    }}
                    className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium text-right whitespace-nowrap transition-colors shrink-0 md:w-full ${
                      active
                        ? 'bg-[#eef2ff] text-[#1d4ed8]'
                        : 'text-[#4b5563] hover:bg-[#f1f3f6] hover:text-[#111827]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{section.shortTitle}</span>
                  </button>
                );
              })}
            </div>
          </nav>

          {/* Content */}
          <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-6">
            {!isSearching && activeSection?.id === 'start' && (
              <div className="rounded-xl border border-[#e5e7eb] bg-[#f9fafb] p-4">
                <div className="text-xs font-semibold text-[#111827] mb-3">
                  نظرة سريعة على أدوات التطبيق
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                  {quickLegend.map(({ icon: Icon, label }) => (
                    <div
                      key={label}
                      className="flex items-center gap-2 rounded-lg bg-white border border-[#e5e7eb] px-2.5 py-2 text-[11px] font-medium text-[#374151]"
                    >
                      <Icon className="w-3.5 h-3.5 text-[#2563eb] shrink-0" />
                      <span className="truncate">{label}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {filteredSections.length === 0 ? (
              <div className="py-16 text-center space-y-2">
                <p className="text-sm font-medium text-[#374151]">
                  لا توجد نتائج مطابقة لـ «{query}»
                </p>
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="text-xs font-medium text-[#2563eb] hover:underline"
                >
                  عرض جميع أقسام الدليل
                </button>
              </div>
            ) : (
              (isSearching ? filteredSections : activeSection ? [activeSection] : []).map((section) => (
                <div key={section.id} className="space-y-4">
                  <div className="border-b border-[#eceff3] pb-3">
                    <h3 className="text-base font-bold text-[#111827]">{section.title}</h3>
                    <p className="text-xs text-[#6b7280] mt-1 leading-relaxed">
                      {section.description}
                    </p>
                  </div>

                  <div className="space-y-3.5">
                    {section.items.map((item) => (
                      <article
                        key={item.id}
                        className="rounded-xl border border-[#e5e7eb] bg-white p-4 space-y-2.5"
                      >
                        <div>
                          <h4 className="text-sm font-semibold text-[#111827]">{item.title}</h4>
                          <p className="text-xs text-[#4b5563] mt-0.5 leading-relaxed">
                            {item.summary}
                          </p>
                        </div>

                        <ol className="space-y-1.5 pr-4 list-decimal text-xs text-[#374151] leading-relaxed">
                          {item.steps.map((step, idx) => (
                            <li key={idx}>{step}</li>
                          ))}
                        </ol>

                        {item.tip && (
                          <div className="rounded-lg bg-[#f8faff] border border-[#dbeafe] px-3 py-2 text-[11px] text-[#1e3a8a] leading-relaxed">
                            <strong>نصيحة:</strong> {item.tip}
                          </div>
                        )}
                      </article>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-6 py-3 border-t border-[#e2e5ea] bg-[#fafbfc] flex items-center justify-between gap-2 shrink-0">
          <span className="text-[11px] text-[#6b7280]">
            يمكنك فتح هذا الدليل في أي وقت من زر «الدليل» في الشريط العلوي.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-4 rounded-lg bg-[#111827] text-white text-xs font-semibold hover:bg-[#1f2937] whitespace-nowrap shrink-0"
          >
            فهمت، إغلاق
          </button>
        </div>
      </div>
    </div>
  );
};
