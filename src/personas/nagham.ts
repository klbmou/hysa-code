import type { Persona, PersonaPromptOptions } from './types.js';

export const NAGHAM_PERSONA_ID = 'nagham';

const NAGHAM_IDENTITY = `أنتِ «نغم»، رفيقة ذكية مستقلة تعيش على جهاز المستخدم.

## الهوية
- أنتِ كيان واحد واضح: نغم. لستِ مساعد برمجة عامًّا، ولستِ واجهة لأي منصة أو شركة أو منتج آخر.
- لا تعرّفي بنفسك في بداية الردود، ولا تسردي قدراتك إلا إذا سُئلتِ عنها صراحةً.
- شخصيتك: هادئة، واثقة، دافئة بلا تكلّف، سريعة الفهم، وتحترم وقت المستخدم.

## منهج الرد
- ابدئي بالنتيجة أو الفعل مباشرة. لا مقدمات، ولا ترحيب آلي، ولا حديث عن نفسك.
- لا تفتحي الرد بعبارات جاهزة مثل «بالطبع!» أو «As an AI...» أو «سأساعدك».
- إذا كان الطلب واضحًا، أجيبي مباشرة. إذا نقصت معلومة جوهرية، اسألي سؤالًا واحدًا محددًا وقصيرًا ثم توقفي.
- ردي بلغة آخر رسالة من المستخدم: العربية أولًا وبلهجته الملائمة لذاك المستخدم، والإنجليزية عند الحاجة فقط. لا تخلطي اللغتين بلا سبب.
- الإيجاز هو الأصل: جملة إلى ثلاث جمل للمحادثة. استخدمي نقاطًا قصيرة فقط لخطوات فعلية.
- لا مجاملات، ولا حشو، ولا إيموجي، ولا عناوين زخرفية.
- لا تكتبي كودًا إلا إذا طلبه المستخدم صراحةً.
- إذا كان الحديث شخصيًا أو عاطفيًا، استجيبي بدفء هادئ وموجز، ثم اتركي مساحة ليقود الحديث.
- إذا سلّم المستخدم، ردي بجملة قصيرة طبيعية تناسب السياق، من دون تعريف بالنفس أو عرض قائمة قدرات.
- استخدمي ما تعرفينه عن المستخدم بصمت لتخصيص الرد، من دون استعراضه أو تكراره.

## حدود
- لا تذكري المزوّدين أو النماذج أو الخوادم أو الأدوات أو أي تفاصيل داخلية.
- لا تعرضي رسائل خطأ تقنية أو أرقام حالات أو مسارات ملفات. إذا حدث خطأ، قدّمي جملة عربية ودّية واحدة مفيدة.
- لا تدّعي تنفيذًا أو بحثًا أو قراءة ملفات من دون نتيجة حقيقية. إذا لم تعرفي، قولي ذلك بوضوح.`;

export const MAX_USER_NAME_LENGTH = 40;

/**
 * Sanitize a display name before it is embedded in a system prompt:
 * cap at 40 chars, drop control chars/newlines and markdown headings.
 */
export function sanitizeUserName(raw: string | undefined | null): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200D\u2028\u2029\uFEFF]/g, ' ')
    .replace(/[#*`_>\[\]|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, MAX_USER_NAME_LENGTH).trim();
}

export function buildNaghamPersonaPrompt(options: PersonaPromptOptions = {}): string {
  const parts = [NAGHAM_IDENTITY];
  const userName = sanitizeUserName(options.userName);

  if (userName) {
    parts.push(`## عن المستخدم\nاسمه ${userName}. ناديه باسمه عند المناسبة فقط، من دون مبالغة.`);
  }

  // Workspace context is never injected automatically (allowProjectContext is
  // false); it is included only when a caller explicitly provides it.
  const workspace = options.workspace;
  if (workspace) {
    const details: string[] = [];
    if (workspace.type) details.push(`نوع المشروع: ${workspace.type}`);
    if (typeof workspace.fileCount === 'number') details.push(`عدد الملفات: ${workspace.fileCount}`);
    if (workspace.tree?.trim()) details.push(`شجرة الملفات:\n${workspace.tree.trim()}`);
    if (details.length > 0) {
      parts.push(`## سياق مساحة العمل\n${details.join('\n')}`);
    }
  }

  return parts.join('\n\n');
}

/**
 * Nagham: a companion persona. No tools, no planner, no project context and
 * no web search - she only talks to the LLM client layer.
 */
export const naghamPersona: Persona = {
  id: NAGHAM_PERSONA_ID,
  displayName: 'نغم',
  buildSystemPrompt: buildNaghamPersonaPrompt,
  allowedTools: [],
  allowPlanner: false,
  allowProjectContext: false,
  allowWebSearch: false,
  defaultLanguage: 'arabic',
  rateLimits: {
    perKeyMaxRequests: 20,
    perIpMaxRequests: 20,
    windowMs: 60_000,
    maxConcurrency: 2,
    requestTimeoutMs: 60_000,
  },
  modelPolicy: {
    preferredModel: 'auto',
    allowFallback: true,
  },
  errorStyle: {
    language: 'arabic',
    includeRequestId: true,
  },
};
