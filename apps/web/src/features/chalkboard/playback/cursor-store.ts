import { CursorSnapshotSchema, type RuntimeSnapshot } from '@chalk/chalkboard';

export interface CursorSnapshotStore {
  load(stageId: string): Promise<unknown>;
  save(stageId: string, snapshot: RuntimeSnapshot): Promise<void>;
  clear(stageId: string): Promise<void>;
}

export async function saveCursorSnapshot(
  snapshot: RuntimeSnapshot,
  store: CursorSnapshotStore,
): Promise<void> {
  CursorSnapshotSchema.parse(snapshot);
  await store.save(snapshot.stageId, snapshot);
}

export async function loadCursorSnapshot(
  stageId: string,
  store: CursorSnapshotStore,
): Promise<RuntimeSnapshot | null> {
  const value = await store.load(stageId);
  const result = CursorSnapshotSchema.safeParse(value);
  if (!result.success || result.data.stageId !== stageId) return null;
  return result.data;
}

export function clearCursorSnapshot(stageId: string, store: CursorSnapshotStore): Promise<void> {
  return store.clear(stageId);
}

export const saveCursor = saveCursorSnapshot;
export const loadCursor = loadCursorSnapshot;
export const clearCursor = clearCursorSnapshot;
