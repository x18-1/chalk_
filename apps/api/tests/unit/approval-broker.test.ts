import { withRun, type ToolApprovalRequest } from '@chalk/agent-harness';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApprovalBroker } from '../../src/agent/approval-broker';
import { ToolApprovalAlreadyDecidedError, ToolApprovalNotActiveError } from '../../src/db/errors';

const run = { id: 'run', userId: 'student', conversationId: 'conversation' };
const request: ToolApprovalRequest = {
  toolCallId: 'call', toolName: 'tool', label: 'Tool', args: {},
  context: { conversationId: run.conversationId, sessionId: 'session', ownerId: run.userId },
};

function setup() {
  const store = {
    create: vi.fn().mockResolvedValue({ id: 'approval' }),
    getStatus: vi.fn().mockResolvedValue('pending'),
    updateStatus: vi.fn().mockResolvedValue({}),
  };
  return { store, broker: new ApprovalBroker(run.userId, store, 1_000) };
}

describe('ApprovalBroker', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('checks the owner and run before creating a pending approval', async () => {
    const { store, broker } = setup();
    await expect(broker.request({
      ...request, context: { ...request.context, ownerId: 'other' },
    })).resolves.toMatchObject({ approved: false });
    await expect(withRun({ ...run, conversationId: 'other' }, () => broker.request(request)))
      .rejects.toBeInstanceOf(ToolApprovalNotActiveError);
    expect(store.create).not.toHaveBeenCalled();
  });

  it('observes a peer decision on the exact approval and clears the timeout', async () => {
    vi.useFakeTimers();
    const { store, broker } = setup();
    store.getStatus.mockResolvedValueOnce('approved');
    const pending = withRun(run, () => broker.request(request));
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(pending).resolves.toEqual({ approved: true });
    expect(store.create).toHaveBeenCalledWith(run.userId, expect.objectContaining({ runId: run.id }));
    expect(store.getStatus).toHaveBeenCalledExactlyOnceWith(run.userId, 'approval');
    expect(store.updateStatus).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('targets the inserted row for local decisions, ignoring reused tool call IDs', async () => {
    const { store, broker } = setup();
    vi.useFakeTimers();
    const pending = broker.request(request);
    await vi.advanceTimersByTimeAsync(0);
    await broker.decide(run.conversationId, request.toolCallId, true);
    await expect(pending).resolves.toEqual({ approved: true });
    expect(store.updateStatus).toHaveBeenCalledExactlyOnceWith(run.userId, 'approval', 'approved');
    await expect(broker.decide(run.conversationId, request.toolCallId, false))
      .rejects.toBeInstanceOf(ToolApprovalNotActiveError);
  });

  it('returns the persisted decision to the tool when another worker wins the race', async () => {
    vi.useFakeTimers();
    const { store, broker } = setup();
    const pending = withRun(run, () => broker.request(request));
    await vi.advanceTimersByTimeAsync(0);
    const conflict = new ToolApprovalAlreadyDecidedError(request.toolCallId, 'approved');
    store.updateStatus.mockRejectedValueOnce(conflict);
    await expect(broker.decide(run.conversationId, request.toolCallId, false)).rejects.toBe(conflict);
    await expect(pending).resolves.toMatchObject({ approved: true });
    expect(vi.getTimerCount()).toBe(0);
  });
});
