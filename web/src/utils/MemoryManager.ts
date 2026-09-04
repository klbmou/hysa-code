export interface MemoryFact {
  fact: string;
  createdAt: number;
}

const MEMORY_PATTERNS = [
  // English Patterns
  {
    regex: /(?:my name is|i am called|call me)\s+([a-zA-Z0-9\s._-]+)/i,
    template: "User's name is {match}."
  },
  {
    regex: /(?:i prefer|i like)\s+([a-zA-Z0-9\s._-]+)\s+(?:over|more than|instead of)\s+([a-zA-Z0-9\s._-]+)/i,
    template: "User prefers {match1} over {match2}."
  },
  {
    regex: /(?:i prefer|i like)\s+([a-zA-Z0-9\s._-]+)/i,
    template: "User prefers {match}."
  },
  {
    regex: /(?:i am working on|i work on|i am developing)\s+([a-zA-Z0-9\s._-]+)/i,
    template: "User is working on {match}."
  },
  {
    regex: /(?:i live in|i am located in|i am from)\s+([a-zA-Z0-9\s._-]+)/i,
    template: "User is located in {match}."
  },
  {
    regex: /i am a\s+([a-zA-Z0-9\s._-]+)/i,
    template: "User is a {match}."
  },

  // Arabic Patterns
  {
    regex: /(?:اسمي|أنا اسمي|يدعونني)\s+([\u0600-\u06FFa-zA-Z0-9\s._-]+)/i,
    template: "اسم المستخدم هو {match}."
  },
  {
    regex: /(?:أفضل|أحب)\s+([\u0600-\u06FFa-zA-Z0-9\s._-]+)\s+(?:على|بدلاً من)\s+([\u0600-\u06FFa-zA-Z0-9\s._-]+)/i,
    template: "المستخدم يفضل {match1} على {match2}."
  },
  {
    regex: /(?:أفضل|أحب)\s+([\u0600-\u06FFa-zA-Z0-9\s._-]+)/i,
    template: "المستخدم يفضل {match}."
  },
  {
    regex: /(?:أعمل على|أقوم بتطوير|أشتغل على)\s+([\u0600-\u06FFa-zA-Z0-9\s._-]+)/i,
    template: "المستخدم يعمل على {match}."
  },
  {
    regex: /(?:أعيش في|أنا من|أقيم في)\s+([\u0600-\u06FFa-zA-Z0-9\s._-]+)/i,
    template: "المستخدم يقيم في {match}."
  },
  {
    regex: /(?:أنا)\s+([\u0600-\u06FFa-zA-Z0-9\s._-]+)/i,
    template: "المستخدم هو {match}."
  }
];

// Per-user localStorage key with a fallback to the legacy global key.
function memoryKey(userId?: string): string {
  return userId ? `hysa_user_memory_${userId}` : 'hysa_user_memory';
}

interface MemoryActions {
  getMemories(): MemoryFact[];
  saveMemories(memories: MemoryFact[]): void;
  extractAndStore(text: string): string[];
  addCustomFact(fact: string): void;
  updateMemory(index: number, newFact: string): void;
  deleteMemory(index: number): void;
  getSystemContextString(): string;
}

function createMemoryActions(userId?: string): MemoryActions {
  const key = memoryKey(userId);

  function getMemories(): MemoryFact[] {
    try {
      const data = localStorage.getItem(key);
      return data ? JSON.parse(data) : [];
    } catch {
      return [];
    }
  }

  function saveMemories(memories: MemoryFact[]): void {
    try {
      localStorage.setItem(key, JSON.stringify(memories));
    } catch (e) {
      console.error('Error saving user memory:', e);
    }
  }

  function extractAndStore(text: string): string[] {
    if (!text || typeof text !== 'string') return [];
    const memories = getMemories();
    const newFacts: string[] = [];

    for (const pattern of MEMORY_PATTERNS) {
      const match = text.match(pattern.regex);
      if (match) {
        let fact = pattern.template;
        if (match[2]) {
          fact = fact.replace('{match1}', match[1].trim()).replace('{match2}', match[2].trim());
        } else {
          fact = fact.replace('{match}', match[1].trim());
        }

        if (!memories.some(m => m.fact.toLowerCase() === fact.toLowerCase())) {
          memories.push({ fact, createdAt: Date.now() });
          newFacts.push(fact);
        }
      }
    }

    if (newFacts.length > 0) {
      saveMemories(memories);
    }

    return newFacts;
  }

  function addCustomFact(fact: string): void {
    const trimmed = fact.trim();
    if (!trimmed) return;
    const memories = getMemories();
    if (!memories.some(m => m.fact.toLowerCase() === trimmed.toLowerCase())) {
      memories.push({ fact: trimmed, createdAt: Date.now() });
      saveMemories(memories);
    }
  }

  function updateMemory(index: number, newFact: string): void {
    const memories = getMemories();
    if (memories[index]) {
      memories[index].fact = newFact.trim();
      saveMemories(memories);
    }
  }

  function deleteMemory(index: number): void {
    const memories = getMemories();
    memories.splice(index, 1);
    saveMemories(memories);
  }

  function getSystemContextString(): string {
    const memories = getMemories();
    if (memories.length === 0) return '';
    const facts = memories.map(m => m.fact).join(', ');
    return `User Facts: [${facts}]`;
  }

  return {
    getMemories,
    saveMemories,
    extractAndStore,
    addCustomFact,
    updateMemory,
    deleteMemory,
    getSystemContextString,
  };
}

// Backward-compatible default (global key). Prefer MemoryManager.bind(userId).
export const MemoryManager = {
  ...createMemoryActions(undefined),
  bind(userId?: string): MemoryActions {
    return createMemoryActions(userId || undefined);
  },
};
