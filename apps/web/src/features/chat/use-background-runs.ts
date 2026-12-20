import { useCallback, useEffect, useState } from "react";
import { chatApi, type Conversation } from "../../api";

// Recover indicators for conversations that were already running when this
// page opened. Only the selected conversation needs history and an SSE stream.
export function useBackgroundRuns() {
  const [background, setBackground] = useState<ReadonlySet<string>>(() => new Set());

  const restore = useCallback((rows: Conversation[]) => {
    setBackground(new Set(rows.filter((row) => row.activeRunId).map((row) => row.id)));
  }, []);

  // Once opened, the conversation's own observer takes over. A delayed list
  // response may retire a marker, but cannot bring a stopped run back.
  const forget = useCallback((id: string) => {
    setBackground((current) => {
      if (!current.has(id)) return current;
      const updated = new Set(current);
      updated.delete(id);
      return updated;
    });
  }, []);

  useEffect(() => {
    if (!background.size) return;
    const controller = new AbortController();
    let timer: number;
    async function refresh() {
      try {
        const { conversations } = await chatApi.list(controller.signal);
        if (controller.signal.aborted) return;
        const active = new Set(conversations.filter((row) => row.activeRunId).map((row) => row.id));
        setBackground((current) => new Set([...current].filter((id) => active.has(id))));
      } catch {
        // Keep the last confirmed state during brief connectivity gaps.
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 5_000);
      }
    }
    timer = window.setTimeout(refresh, 5_000);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [background.size]);

  return { background, restore, forget };
}
