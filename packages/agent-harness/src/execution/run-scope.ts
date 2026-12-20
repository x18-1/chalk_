import { AsyncLocalStorage } from "node:async_hooks";

export type RunKey = { id: string; userId: string; conversationId: string };

const scope = new AsyncLocalStorage<RunKey>();

export const currentRun = () => scope.getStore();
export const withRun = <T>(run: RunKey, callback: () => T) =>
  scope.run({ id: run.id, userId: run.userId, conversationId: run.conversationId }, callback);
