import type { ContextOptions } from '@chalk/agent-harness';
import { AuthRequiredError } from '../../db/errors';
import type { MemoryService } from '../../modules/memory/services/memory.service';

type TeachingMemory = Pick<MemoryService, 'read' | 'getMemoryInjectionEnabled'>;

const genericTerms = new Set([
  '怎么', '如何', '什么', '这个', '可以', '帮我', '请问', '练习', '复习', '学习', '题目', '计算', '解题', '解释',
  'and', 'are', 'can', 'could', 'does', 'explain', 'for', 'help', 'how', 'learn', 'practice', 'please',
  'problem', 'question', 'review', 'solve', 'that', 'the', 'this', 'use', 'what', 'with', 'would', 'you',
]);

// Han bigrams allow compound terms such as 等腰三角形 to match 三角形.
// A shared number, variable, or generic request for practice carries little topic evidence.
function topicTerms(input: string) {
  const terms = new Set<string>();
  const normalized = input.normalize('NFKC').toLowerCase();
  for (const [word] of normalized.matchAll(/\p{Script=Han}{2,}|[a-z]{3,}/gu)) {
    if (/^[a-z]/.test(word)) {
      const term = word.length > 4 ? word.replace(/([^s])s$/, '$1') : word;
      if (!genericTerms.has(term)) terms.add(term);
    } else {
      const chars = Array.from(word);
      for (let i = 1; i < chars.length; i++) {
        const pair = chars[i - 1]! + chars[i]!;
        if (!genericTerms.has(pair)) terms.add(pair);
      }
    }
  }
  return terms;
}

export function createTeachingContext(memory: TeachingMemory, userId: string): ContextOptions {
  if (!userId) throw new AuthRequiredError();
  return {
    policy: {
      maxSupplementTokens: 2_000,
      sources: {
        'current-task': { priority: 4, maxTokens: 800 },
        'learning-context': { priority: 3, maxTokens: 1_100 },
        preferences: { priority: 2, maxTokens: 600 },
        profile: { priority: 1, maxTokens: 300 },
      },
    },
    providers: [{
      id: 'teaching-memory',
      // One stable snapshot per question, including explicit steering. New preferences apply next turn.
      refresh: 'run',
      async provide({ query, signal }) {
        signal?.throwIfAborted();
        const enabled = await memory.getMemoryInjectionEnabled(userId);
        signal?.throwIfAborted();
        if (!enabled) return [];
        const { entries } = await memory.read(userId);
        signal?.throwIfAborted();
        const topics = topicTerms(query);
        // The manager preserves provider order on ties and applies the shared
        // token budget. Return each original entry whole, newest first.
        return entries.slice().sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()).flatMap((item) => {
          if (item.userId !== userId || item.layer !== 'L3' || item.status !== 'active') return [];
          if (!item.slot || !['preferences', 'profile', 'scope', 'recent'].includes(item.slot)) return [];
          const terms = topicTerms(item.section + ' ' + item.text);
          let matches = 0;
          for (const term of terms) if (topics.has(term)) matches++;
          const durable = item.slot === 'preferences' ? 2 : item.slot === 'profile' ? 1 : 0;
          if (!durable && !matches) return [];
          const source = durable ? item.slot : 'learning-context';
          return [{ id: item.id, text: item.text, priority: matches * 3 + durable, source }];
        });
      },
    }],
  };
}
