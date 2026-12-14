import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import NaghamOrb from './NaghamOrb.js';
import type { OrbMood } from './NaghamOrb.js';
import NaghamOnboarding from './NaghamOnboarding.js';
import {
  actionToEvent,
  activityToEvent,
  askNagham,
  clearCompanionData,
  deriveProactiveEvents,
  fetchFallbackStatus,
  fetchPendingActions,
  fetchSystemStatus,
  formatRelativeTime,
  haptic,
  loadActivity,
  loadCompanionDraft,
  loadCompanionProfile,
  PREFERENCE_SUGGESTIONS,
  pushProfileToMemory,
  recordActivity,
  resolvePendingAction,
  saveCompanionProfile,
  toolLabel,
} from '../lib/nagham.js';
import type {
  ActivityRecord,
  CompanionProfile,
  FallbackInfo,
  NaghamEvent,
  NaghamTone,
  PendingAction,
  SystemStatus,
} from '../lib/nagham.js';

interface NaghamCompanionProps {
  onBack?: () => void;
}

type ConnState = 'connecting' | 'online' | 'offline';

const POLL_INTERVAL_MS = 5000;

const TONE_STYLES: Record<NaghamTone, string> = {
  violet: 'border-violet-400/30 bg-violet-500/20 text-violet-200',
  amber: 'border-amber-400/30 bg-amber-500/20 text-amber-200',
  sky: 'border-sky-400/30 bg-sky-500/20 text-sky-200',
  pink: 'border-pink-400/30 bg-pink-500/20 text-pink-200',
  neutral: 'border-white/15 bg-white/10 text-neutral-300',
};

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}

function BackIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

function GearIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}

function RefreshIcon({ spinning }: { spinning: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className={`h-4 w-4 ${spinning ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M23 4v6h-6" />
      <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 19V5" />
      <path d="M5 12l7-7 7 7" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 6L9 17l-5-5" />
    </svg>
  );
}

function Spinner({ className = 'h-4 w-4' }: { className?: string }) {
  return <span className={`${className} inline-block animate-spin rounded-full border-2 border-white/30 border-t-white`} />;
}

interface FeedCardProps {
  event: NaghamEvent;
  now: number;
  expanded: boolean;
  busy: boolean;
  onToggleExpand: () => void;
  onResolve: (action: PendingAction, approved: boolean) => void;
}

function FeedCard({ event, now, expanded, busy, onToggleExpand, onResolve }: FeedCardProps) {
  const hasSnippets = event.kind === 'approval' && event.action;
  return (
    <motion.article
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28, ease: 'easeOut' }}
      className="rounded-2xl border border-white/10 bg-neutral-900/70 p-4 shadow-2xl backdrop-blur-xl"
    >
      <div className="flex items-center justify-between">
        <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${TONE_STYLES[event.tone]}`}>
          {event.badge}
        </span>
        <span className="text-[11px] text-neutral-500">{formatRelativeTime(event.time, now)}</span>
      </div>

      <h3 className="mt-2 break-words text-[15px] font-semibold text-neutral-100">{event.title}</h3>
      <p className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-neutral-400">
        {clip(event.body, 1400)}
      </p>

      {hasSnippets && event.action && (
        <div className="mt-3 space-y-2">
          <div className="rounded-xl border border-white/10 bg-black/40 p-3">
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">الوضع الحالي</div>
            <pre className={`whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed text-neutral-300 ${expanded ? '' : 'line-clamp-4'}`}>
              {clip(event.action.targetSnippet || '(مقطع غير متوفر)', 1600)}
            </pre>
          </div>
          <div className="rounded-xl border border-emerald-400/20 bg-emerald-500/10 p-3">
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-emerald-300/80">المقترح</div>
            <pre className={`whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed text-emerald-100/90 ${expanded ? '' : 'line-clamp-4'}`}>
              {clip(event.action.replacementSnippet || '(فارغ)', 1600)}
            </pre>
          </div>
          <button
            type="button"
            onClick={() => {
              haptic('tap');
              onToggleExpand();
            }}
            className="text-[11px] font-medium text-indigo-300 transition active:scale-95"
          >
            {expanded ? 'عرض أقل' : 'عرض المقاطع كاملة'}
          </button>
        </div>
      )}

      {hasSnippets && event.action && (
        <div className="mt-4 flex gap-3 border-t border-white/5 pt-3">
          <button
            type="button"
            disabled={busy}
            onClick={() => onResolve(event.action as PendingAction, true)}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-indigo-600 py-2.5 text-xs font-semibold text-white shadow-lg shadow-indigo-600/30 transition active:scale-[0.97] disabled:opacity-50"
          >
            {busy ? <Spinner className="h-3.5 w-3.5" /> : <CheckIcon />}
            موافقة وتنفيذ
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onResolve(event.action as PendingAction, false)}
            className="rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-xs font-medium text-neutral-300 transition active:scale-[0.97] disabled:opacity-50"
          >
            رفض
          </button>
        </div>
      )}
    </motion.article>
  );
}

interface CompanionHomeProps {
  profile: CompanionProfile;
  onProfileChange: (profile: CompanionProfile) => void;
  onReset: () => void;
  onBack?: () => void;
}

function CompanionHome({ profile, onProfileChange, onReset, onBack }: CompanionHomeProps) {
  const [pending, setPending] = useState<PendingAction[]>([]);
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [fallback, setFallback] = useState<FallbackInfo | null>(null);
  const [conn, setConn] = useState<ConnState>('connecting');
  const [sessionEvents, setSessionEvents] = useState<NaghamEvent[]>([]);
  const [proactiveEvents, setProactiveEvents] = useState<NaghamEvent[]>([]);
  const [activity, setActivity] = useState<ActivityRecord[]>(() => loadActivity());
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const sessionStartRef = useRef<number>(Date.now());
  const feedRef = useRef<HTMLDivElement | null>(null);

  const sync = useCallback(async (): Promise<boolean> => {
    try {
      const [nextPending, nextStatus, nextFallback] = await Promise.all([
        fetchPendingActions(),
        fetchSystemStatus(),
        fetchFallbackStatus(),
      ]);
      setPending(nextPending);
      setStatus(nextStatus);
      setFallback(nextFallback);
      setConn('online');
      return true;
    } catch {
      setConn('offline');
      return false;
    }
  }, []);

  useEffect(() => {
    void sync();
    const interval = window.setInterval(() => {
      if (document.hidden) return;
      void sync();
    }, POLL_INTERVAL_MS);
    const onVisible = () => {
      if (!document.hidden) void sync();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [sync]);

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    const candidates = deriveProactiveEvents({
      profile,
      pending,
      status,
      fallback,
      sessionStart: sessionStartRef.current,
      now,
    });
    setProactiveEvents((prev) => {
      const seen = new Set(prev.map((e) => e.dedupeKey ?? e.id));
      const additions = candidates.filter((e) => !seen.has(e.dedupeKey ?? e.id));
      if (additions.length === 0) return prev;
      return [...prev, ...additions].slice(-20);
    });
  }, [profile, pending, status, fallback, now]);

  const feed = useMemo(() => {
    const events = [
      ...proactiveEvents,
      ...pending.map(actionToEvent),
      ...activity.map(activityToEvent),
      ...sessionEvents,
    ];
    events.sort((a, b) => b.time - a.time);
    return events.slice(0, 40);
  }, [proactiveEvents, pending, activity, sessionEvents]);

  const headId = feed[0]?.id;
  useEffect(() => {
    feedRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }, [headId]);

  const orbEnergy = Math.min(
    1,
    0.25 + (sending ? 0.35 : 0) + (pending.length > 0 ? 0.2 : 0) + (input.trim() ? 0.15 : 0),
  );
  const orbMood: OrbMood = conn === 'offline' ? 'alert' : sending ? 'active' : pending.length > 0 ? 'happy' : 'calm';

  const statusText =
    conn === 'connecting'
      ? 'جارٍ الاتصال…'
      : conn === 'offline'
        ? 'غير متصل — أحاول إعادة الاتصال'
        : [status?.provider, status?.model].filter(Boolean).join(' • ') || 'متصل';
  const connDot =
    conn === 'online' ? 'bg-emerald-400' : conn === 'connecting' ? 'bg-amber-400' : 'bg-rose-500';

  const handleRefresh = async () => {
    haptic('tap');
    setRefreshing(true);
    await sync();
    setRefreshing(false);
  };

  const handleResolve = async (action: PendingAction, approved: boolean) => {
    haptic(approved ? 'approve' : 'reject');
    setBusyActionId(action.actionId);
    const ok = await resolvePendingAction(action.actionId, approved);
    if (ok) {
      setPending((prev) => prev.filter((a) => a.actionId !== action.actionId));
      const verb = approved ? 'وافقت على' : 'رفضت';
      setActivity(recordActivity(`${verb} ${toolLabel(action.tool)} في ${action.path}`));
    } else {
      setSessionEvents((prev) => [
        {
          id: `err-${Date.now()}`,
          kind: 'system',
          title: 'تعذر تنفيذ القرار',
          body: 'لم يتمكن الخادم من تسجيل قرارك على هذا الطلب. قد يكون منتهي الصلاحية أو نُفذ مسبقاً.',
          time: Date.now(),
          badge: 'حالة النظام',
          tone: 'amber',
        },
        ...prev,
      ]);
    }
    setBusyActionId(null);
  };

  const handleSend = async () => {
    const text = input.trim();
    if (!text || sending) return;
    haptic('send');
    setInput('');
    setSending(true);
    setSessionEvents((prev) => [
      {
        id: `you-${Date.now()}`,
        kind: 'reply',
        title: 'أنت',
        body: text,
        time: Date.now(),
        badge: 'أنت',
        tone: 'neutral',
      },
      ...prev,
    ]);
    try {
      const reply = await askNagham(text);
      setSessionEvents((prev) => [
        {
          id: `nagham-${Date.now()}`,
          kind: 'reply',
          title: 'نغم',
          body: reply,
          time: Date.now(),
          badge: 'نغم',
          tone: 'pink',
        },
        ...prev,
      ]);
      haptic('tap');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'تعذر الوصول إلى المزود';
      setSessionEvents((prev) => [
        {
          id: `err-${Date.now()}`,
          kind: 'system',
          title: 'تعذر إرسال الرسالة',
          body: message,
          time: Date.now(),
          badge: 'حالة النظام',
          tone: 'amber',
        },
        ...prev,
      ]);
      haptic('warn');
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      dir="rtl"
      className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-[#07070C] font-sans text-white select-none touch-manipulation"
      style={{
        backgroundImage:
          'radial-gradient(120% 55% at 50% -12%, rgba(99,102,241,0.18), transparent 62%), radial-gradient(90% 45% at 50% 112%, rgba(168,85,247,0.12), transparent 65%)',
      }}
    >
      <header className="flex items-center gap-3 px-4 pb-3 pt-[max(0.9rem,env(safe-area-inset-top))]">
        {onBack && (
          <button
            type="button"
            onClick={() => {
              haptic('tap');
              onBack();
            }}
            aria-label="العودة إلى المحادثة"
            className="flex h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-white/[0.05] text-neutral-300 transition active:scale-95"
          >
            <BackIcon />
          </button>
        )}
        <div className="h-11 w-11 shrink-0">
          <NaghamOrb mood={orbMood} energy={orbEnergy} interactive onTap={() => haptic('tap')} />
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base font-bold tracking-tight">نغم • Nagham</h1>
          <div className="mt-0.5 flex items-center gap-1.5">
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${connDot}`} />
            <p className="truncate text-[11px] text-neutral-400">{statusText}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void handleRefresh()}
          aria-label="تحديث الآن"
          className="flex h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-white/[0.05] text-neutral-300 transition active:scale-95"
        >
          <RefreshIcon spinning={refreshing} />
        </button>
        <button
          type="button"
          onClick={() => {
            haptic('tap');
            setSettingsOpen(true);
          }}
          aria-label="الإعدادات"
          className="flex h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-white/[0.05] text-neutral-300 transition active:scale-95"
        >
          <GearIcon />
        </button>
      </header>

      {feed.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-6 px-8 pb-10 text-center">
          <motion.div
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.5 }}
            className="h-[46vw] max-h-56 w-[46vw] max-w-56"
          >
            <NaghamOrb mood={orbMood} energy={orbEnergy} interactive onTap={() => haptic('tap')} />
          </motion.div>
          <div>
            <p className="text-base font-semibold text-neutral-200">
              {conn === 'connecting' ? 'أجمع الأحداث الحقيقية…' : 'لا توجد أحداث بعد'}
            </p>
            <p className="mt-1.5 text-sm leading-relaxed text-neutral-500">
              سأظهر هنا فور وصول طلبات موافقة أو تنبيهات حقيقية من الوكيل. يمكنك أيضاً كتابة رسالة
              لي في الأسفل.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleRefresh()}
            className="flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.06] px-4 py-2 text-xs text-neutral-200 transition active:scale-95"
          >
            <RefreshIcon spinning={refreshing} />
            تحقق الآن
          </button>
        </div>
      ) : (
        <div
          ref={feedRef}
          aria-live="polite"
          className="flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 pb-4"
          style={{ WebkitOverflowScrolling: 'touch' }}
        >
          {feed.map((event) => (
            <FeedCard
              key={event.id}
              event={event}
              now={now}
              expanded={expandedId === event.id}
              busy={busyActionId === event.action?.actionId}
              onToggleExpand={() => setExpandedId((prev) => (prev === event.id ? null : event.id))}
              onResolve={(action, approved) => void handleResolve(action, approved)}
            />
          ))}
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSend();
        }}
        className="px-4 pb-[max(0.8rem,env(safe-area-inset-bottom))] pt-1"
      >
        <div className="flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.06] p-1.5 pl-2 backdrop-blur-xl">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="اكتب رسالة قصيرة لـ نغم…"
            enterKeyHint="send"
            className="min-w-0 flex-1 bg-transparent px-3 py-2 text-sm text-white outline-none placeholder:text-neutral-500"
          />
          <button
            type="submit"
            disabled={!input.trim() || sending}
            aria-label="إرسال"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-white shadow-lg shadow-indigo-600/30 transition active:scale-95 disabled:opacity-40"
          >
            {sending ? <Spinner /> : <SendIcon />}
          </button>
        </div>
      </form>

      <AnimatePresence>
        {settingsOpen && (
          <SettingsSheet
            profile={profile}
            onClose={() => setSettingsOpen(false)}
            onSave={(next) => {
              const saved = saveCompanionProfile(next);
              pushProfileToMemory(saved);
              onProfileChange(saved);
              setActivity(recordActivity('حدّثت ملف التعريف والاهتمامات.'));
              haptic('success');
              setSettingsOpen(false);
            }}
            onReset={() => {
              haptic('warn');
              onReset();
            }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

interface SettingsSheetProps {
  profile: CompanionProfile;
  onClose: () => void;
  onSave: (data: { name: string; age: string; preferences: string[] }) => void;
  onReset: () => void;
}

function SettingsSheet({ profile, onClose, onSave, onReset }: SettingsSheetProps) {
  const [name, setName] = useState(profile.name);
  const [age, setAge] = useState(profile.age);
  const [preferences, setPreferences] = useState<string[]>(profile.preferences);
  const [customPref, setCustomPref] = useState('');
  const [resetArmed, setResetArmed] = useState(false);

  useEffect(() => {
    if (!resetArmed) return;
    const timeout = window.setTimeout(() => setResetArmed(false), 3000);
    return () => window.clearTimeout(timeout);
  }, [resetArmed]);

  const nameValid = name.trim().length >= 2;
  const ageValid = /^\d{1,3}$/.test(age.trim()) && Number(age) >= 1 && Number(age) <= 120;

  const togglePreference = (item: string) => {
    haptic('tap');
    setPreferences((prev) => (prev.includes(item) ? prev.filter((x) => x !== item) : [...prev, item]));
  };

  const addCustomPreference = () => {
    const value = customPref.trim();
    if (!value) return;
    haptic('tap');
    setPreferences((prev) => (prev.includes(value) ? prev : [...prev, value]));
    setCustomPref('');
  };

  const customOnly = preferences.filter(
    (p) => !(PREFERENCE_SUGGESTIONS as readonly string[]).includes(p),
  );

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 flex items-end justify-center"
    >
      <div
        onClick={() => {
          haptic('tap');
          onClose();
        }}
        className="absolute inset-0 bg-black/60 backdrop-blur-sm"
      />
      <motion.div
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={{ type: 'spring', damping: 28, stiffness: 320 }}
        className="relative max-h-[85dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl border-t border-white/10 bg-[#0D0D14] px-5 pb-[max(1.2rem,env(safe-area-inset-bottom))] pt-4"
      >
        <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-white/15" />
        <h2 className="text-lg font-bold">الإعدادات</h2>

        <div className="mt-4 space-y-4">
          <div>
            <label className="text-xs font-medium text-neutral-400">الاسم</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-white/10 bg-white/[0.06] px-4 py-3 text-sm outline-none transition focus:border-indigo-400/50"
            />
            {!nameValid && name.length > 0 && (
              <p className="mt-1 text-[11px] text-amber-300/90">حرفان على الأقل.</p>
            )}
          </div>

          <div>
            <label className="text-xs font-medium text-neutral-400">العمر</label>
            <input
              value={age}
              onChange={(e) => setAge(e.target.value.replace(/[^\d]/g, '').slice(0, 3))}
              inputMode="numeric"
              className="mt-1.5 w-28 rounded-xl border border-white/10 bg-white/[0.06] px-4 py-3 text-center text-sm tabular-nums outline-none transition focus:border-indigo-400/50"
            />
            {!ageValid && age.length > 0 && (
              <p className="mt-1 text-[11px] text-amber-300/90">بين 1 و 120.</p>
            )}
          </div>

          <div>
            <label className="text-xs font-medium text-neutral-400">الاهتمامات</label>
            <div className="mt-2 flex flex-wrap gap-2">
              {PREFERENCE_SUGGESTIONS.map((item) => {
                const active = preferences.includes(item);
                return (
                  <button
                    key={item}
                    type="button"
                    onClick={() => togglePreference(item)}
                    className={`rounded-full border px-3.5 py-1.5 text-xs transition-all active:scale-95 ${
                      active
                        ? 'border-indigo-400/60 bg-indigo-500/25 text-indigo-100'
                        : 'border-white/10 bg-white/[0.05] text-neutral-300'
                    }`}
                  >
                    {item}
                  </button>
                );
              })}
              {customOnly.map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => togglePreference(item)}
                  className="rounded-full border border-indigo-400/60 bg-indigo-500/25 px-3.5 py-1.5 text-xs text-indigo-100 transition-all active:scale-95"
                >
                  {item} ×
                </button>
              ))}
            </div>
            <div className="mt-2 flex items-center gap-2">
              <input
                value={customPref}
                onChange={(e) => setCustomPref(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addCustomPreference()}
                placeholder="اهتمام آخر…"
                className="min-w-0 flex-1 rounded-xl border border-white/10 bg-white/[0.06] px-4 py-2.5 text-xs outline-none transition focus:border-indigo-400/50"
              />
              <button
                type="button"
                onClick={addCustomPreference}
                disabled={!customPref.trim()}
                className="rounded-xl border border-white/10 bg-white/[0.08] px-3.5 py-2.5 text-xs text-neutral-200 transition active:scale-95 disabled:opacity-40"
              >
                إضافة
              </button>
            </div>
          </div>

          <button
            type="button"
            disabled={!nameValid || !ageValid}
            onClick={() => onSave({ name: name.trim(), age: age.trim(), preferences })}
            className="w-full rounded-2xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-lg shadow-indigo-600/30 transition active:scale-[0.98] disabled:opacity-40"
          >
            حفظ التعديلات
          </button>

          <button
            type="button"
            onClick={() => {
              if (resetArmed) {
                onReset();
                return;
              }
              haptic('tap');
              setResetArmed(true);
            }}
            className={`w-full rounded-2xl border py-3 text-sm font-medium transition active:scale-[0.98] ${
              resetArmed
                ? 'border-rose-400/60 bg-rose-500/20 text-rose-200'
                : 'border-white/10 bg-white/[0.04] text-neutral-400'
            }`}
          >
            {resetArmed ? 'اضغط مرة أخرى للتأكيد — سيُحذف كل شيء' : 'حذف بياناتي وإعادة التعريف'}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}

export default function NaghamCompanion({ onBack }: NaghamCompanionProps) {
  const [profile, setProfile] = useState<CompanionProfile | null>(() => loadCompanionProfile());
  const [draft, setDraft] = useState<Partial<CompanionProfile>>(() => loadCompanionDraft());

  const handleOnboardingComplete = (data: {
    name: string;
    age: string;
    preferences: string[];
  }) => {
    const saved = saveCompanionProfile(data);
    pushProfileToMemory(saved);
    recordActivity('اكتمل التعريف — حفظتُ اسمك وعمرك واهتماماتك وصرتُ جاهزة للمتابعة.');
    setDraft({});
    setProfile(saved);
  };

  const handleReset = () => {
    clearCompanionData();
    setDraft({});
    setProfile(null);
  };

  if (!profile) {
    return <NaghamOnboarding initial={draft} onComplete={handleOnboardingComplete} />;
  }

  return (
    <CompanionHome
      profile={profile}
      onProfileChange={setProfile}
      onReset={handleReset}
      onBack={onBack}
    />
  );
}
