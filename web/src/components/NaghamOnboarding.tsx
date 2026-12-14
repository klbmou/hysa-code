import { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import NaghamOrb from './NaghamOrb.js';
import type { OrbMood } from './NaghamOrb.js';
import { haptic, PREFERENCE_SUGGESTIONS, saveCompanionDraft } from '../lib/nagham.js';
import type { CompanionProfile } from '../lib/nagham.js';

interface NaghamOnboardingProps {
  initial: Partial<CompanionProfile>;
  onComplete: (profile: { name: string; age: string; preferences: string[] }) => void;
}

const STEP_COUNT = 4;

function ChevronNext() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M15 6l-6 6 6 6" />
    </svg>
  );
}

function ChevronBack() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

export default function NaghamOnboarding({ initial, onComplete }: NaghamOnboardingProps) {
  const [step, setStep] = useState(0);
  const [name, setName] = useState(initial.name ?? '');
  const [age, setAge] = useState(initial.age ?? '');
  const [preferences, setPreferences] = useState<string[]>(initial.preferences ?? []);
  const [customPref, setCustomPref] = useState('');
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const ageInputRef = useRef<HTMLInputElement | null>(null);

  const nameValid = name.trim().length >= 2;
  const ageValid = /^\d{1,3}$/.test(age.trim()) && Number(age) >= 1 && Number(age) <= 120;

  useEffect(() => {
    saveCompanionDraft({ name, age, preferences });
  }, [name, age, preferences]);

  useEffect(() => {
    if (step === 1) nameInputRef.current?.focus();
    if (step === 2) ageInputRef.current?.focus();
  }, [step]);

  const mode: OrbMood = step === 0 ? 'calm' : step === 3 ? 'happy' : 'active';
  const orbEnergy = useMemo(() => {
    if (step === 0) return 0.3;
    if (step === 1) return name.trim() ? 0.65 : 0.4;
    if (step === 2) return /^\d+$/.test(age.trim()) ? 0.65 : 0.45;
    return 0.55;
  }, [step, name, age]);

  const canAdvance =
    step === 0 || (step === 1 && nameValid) || (step === 2 && ageValid) || step === 3;

  const goNext = () => {
    if (!canAdvance) {
      haptic('warn');
      return;
    }
    if (step < STEP_COUNT - 1) {
      haptic('step');
      setStep((s) => s + 1);
      return;
    }
    haptic('success');
    onComplete({
      name: name.trim(),
      age: age.trim(),
      preferences: preferences.map((p) => p.trim()).filter(Boolean),
    });
  };

  const goBack = () => {
    if (step === 0) return;
    haptic('tap');
    setStep((s) => s - 1);
  };

  const togglePreference = (item: string) => {
    haptic('tap');
    setPreferences((prev) =>
      prev.includes(item) ? prev.filter((x) => x !== item) : [...prev, item],
    );
  };

  const addCustomPreference = () => {
    const value = customPref.trim();
    if (!value) return;
    haptic('tap');
    setPreferences((prev) => (prev.includes(value) ? prev : [...prev, value]));
    setCustomPref('');
  };

  const actionLabel = step === STEP_COUNT - 1 ? 'حفظ وابدأ ✨' : 'التالي';

  return (
    <div
      dir="rtl"
      className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-[#07070C] font-sans text-white select-none"
      style={{
        backgroundImage:
          'radial-gradient(120% 60% at 50% -10%, rgba(99,102,241,0.22), transparent 60%), radial-gradient(90% 50% at 50% 110%, rgba(168,85,247,0.14), transparent 65%)',
      }}
    >
      <div className="flex flex-1 flex-col items-center px-6 pt-[max(1.25rem,env(safe-area-inset-top))]">
        <motion.div
          initial={{ opacity: 0, scale: 0.85 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.6, ease: 'easeOut' }}
          className="mt-6 h-[42vw] max-h-52 w-[42vw] max-w-52"
        >
          <NaghamOrb mood={mode} energy={orbEnergy} interactive onTap={() => haptic('tap')} />
        </motion.div>

        <AnimatePresence mode="wait">
          <motion.div
            key={step}
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -14 }}
            transition={{ duration: 0.28, ease: 'easeOut' }}
            className="mt-6 flex w-full max-w-md flex-1 flex-col items-center text-center"
          >
            {step === 0 && (
              <>
                <h1 className="text-2xl font-bold tracking-tight">أهلاً، أنا نغم</h1>
                <p className="mt-3 max-w-xs text-sm leading-relaxed text-neutral-400">
                  رفيقتك الذكية على هذا الجهاز. قبل أن نبدأ، دعيني أتعرّف عليك — دقيقة واحدة فقط،
                  وسأحفظ إجاباتك لتصبح تجربتك أكثر شخصية.
                </p>
              </>
            )}

            {step === 1 && (
              <>
                <h1 className="text-2xl font-bold tracking-tight">ما اسمك؟</h1>
                <p className="mt-2 text-sm text-neutral-400">سأناديك به دائماً.</p>
                <input
                  ref={nameInputRef}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && goNext()}
                  placeholder="اكتب اسمك…"
                  enterKeyHint="next"
                  autoComplete="name"
                  className="mt-6 w-full rounded-2xl border border-white/10 bg-white/[0.06] px-5 py-4 text-center text-lg outline-none backdrop-blur-md transition placeholder:text-neutral-500 focus:border-indigo-400/50 focus:bg-white/[0.09]"
                />
                {!nameValid && name.length > 0 && (
                  <p className="mt-2 text-xs text-amber-300/90">الاسم قصير جداً — حرفان على الأقل.</p>
                )}
              </>
            )}

            {step === 2 && (
              <>
                <h1 className="text-2xl font-bold tracking-tight">كم عمرك؟</h1>
                <p className="mt-2 text-sm text-neutral-400">يساعدني ذلك في تخصيص أسلوبي معك.</p>
                <input
                  ref={ageInputRef}
                  value={age}
                  onChange={(e) => setAge(e.target.value.replace(/[^\d]/g, '').slice(0, 3))}
                  onKeyDown={(e) => e.key === 'Enter' && goNext()}
                  placeholder="مثال: 27"
                  inputMode="numeric"
                  enterKeyHint="next"
                  className="mt-6 w-40 rounded-2xl border border-white/10 bg-white/[0.06] px-5 py-4 text-center text-2xl tabular-nums outline-none backdrop-blur-md transition placeholder:text-neutral-600 focus:border-indigo-400/50 focus:bg-white/[0.09]"
                />
                {!ageValid && age.length > 0 && (
                  <p className="mt-2 text-xs text-amber-300/90">أدخل عمراً بين 1 و 120.</p>
                )}
              </>
            )}

            {step === 3 && (
              <>
                <h1 className="text-2xl font-bold tracking-tight">ما الذي يهمّك؟</h1>
                <p className="mt-2 text-sm text-neutral-400">
                  اختر اهتماماتك — اختياري ويمكن تعديلها لاحقاً من الإعدادات.
                </p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  {PREFERENCE_SUGGESTIONS.map((item) => {
                    const active = preferences.includes(item);
                    return (
                      <button
                        key={item}
                        type="button"
                        onClick={() => togglePreference(item)}
                        className={`rounded-full border px-4 py-2 text-sm transition-all active:scale-95 ${
                          active
                            ? 'border-indigo-400/60 bg-indigo-500/25 text-indigo-100 shadow-lg shadow-indigo-500/20'
                            : 'border-white/10 bg-white/[0.05] text-neutral-300'
                        }`}
                      >
                        {item}
                      </button>
                    );
                  })}
                  {preferences
                    .filter((p) => !(PREFERENCE_SUGGESTIONS as readonly string[]).includes(p))
                    .map((item) => (
                      <button
                        key={item}
                        type="button"
                        onClick={() => togglePreference(item)}
                        className="rounded-full border border-indigo-400/60 bg-indigo-500/25 px-4 py-2 text-sm text-indigo-100 shadow-lg shadow-indigo-500/20 transition-all active:scale-95"
                      >
                        {item} ×
                      </button>
                    ))}
                </div>
                <div className="mt-4 flex w-full max-w-sm items-center gap-2">
                  <input
                    value={customPref}
                    onChange={(e) => setCustomPref(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && addCustomPreference()}
                    placeholder="أضف اهتماماً آخر…"
                    enterKeyHint="done"
                    className="flex-1 rounded-2xl border border-white/10 bg-white/[0.06] px-4 py-3 text-sm outline-none backdrop-blur-md transition placeholder:text-neutral-500 focus:border-indigo-400/50"
                  />
                  <button
                    type="button"
                    onClick={addCustomPreference}
                    disabled={!customPref.trim()}
                    className="rounded-2xl border border-white/10 bg-white/[0.08] px-4 py-3 text-sm text-neutral-200 transition active:scale-95 disabled:opacity-40"
                  >
                    إضافة
                  </button>
                </div>
                <p className="mt-4 text-xs text-neutral-500">
                  🔒 تبقى إجاباتك محفوظة على جهازك وتُستخدم لتخصيص التنبيهات فقط.
                </p>
              </>
            )}
          </motion.div>
        </AnimatePresence>

        <div className="mb-4 flex items-center gap-2">
          {Array.from({ length: STEP_COUNT }).map((_, index) => (
            <span
              key={index}
              className={`h-1.5 rounded-full transition-all duration-300 ${
                index === step ? 'w-6 bg-indigo-400' : 'w-1.5 bg-white/20'
              }`}
            />
          ))}
        </div>

        <div className="mb-[max(1rem,env(safe-area-inset-bottom))] flex w-full max-w-md items-center gap-3 pb-2">
          <button
            type="button"
            onClick={goBack}
            disabled={step === 0}
            aria-label="رجوع"
            className={`flex h-12 w-12 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.05] text-neutral-300 transition active:scale-95 ${
              step === 0 ? 'invisible' : ''
            }`}
          >
            <ChevronBack />
          </button>
          <button
            type="button"
            onClick={goNext}
            disabled={!canAdvance}
            className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-2xl bg-indigo-600 text-sm font-semibold text-white shadow-lg shadow-indigo-600/30 transition active:scale-[0.98] disabled:opacity-40"
          >
            {actionLabel}
            <ChevronNext />
          </button>
        </div>
      </div>
    </div>
  );
}
