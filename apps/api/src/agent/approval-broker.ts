import { currentRun, type ApprovalPort, type ToolApprovalDecision } from '@chalk/agent-harness';

import type { createToolApprovalsDal } from '../db/dal';
import { ToolApprovalAlreadyDecidedError, ToolApprovalNotActiveError } from '../db/errors';

type ApprovalStore = Pick<ReturnType<typeof createToolApprovalsDal>, 'create' | 'getStatus' | 'updateStatus'>;

type PendingApproval = {
  rowId: string;
  resolve: (decision: ToolApprovalDecision) => void;
  reject: (error: Error) => void;
};

export class ApprovalBroker implements ApprovalPort {
  private readonly pending = new Map<string, PendingApproval>();

  constructor(
    private readonly userId: string,
    private readonly approvals: ApprovalStore,
    private readonly timeoutMs: number,
  ) {}

  async request(
    request: Parameters<ApprovalPort['request']>[0],
    signal?: AbortSignal,
    onPending?: () => void,
  ): Promise<ToolApprovalDecision> {
    const conversationId = request.context.conversationId;
    if (!conversationId || request.context.ownerId !== this.userId) {
      return { approved: false, reason: 'Approval requires a conversation context', errorCode: 'approval_rejected' };
    }

    const run = currentRun();
    if (run && (run.userId !== this.userId || run.conversationId !== conversationId)) {
      throw new ToolApprovalNotActiveError(request.toolCallId);
    }
    const approvals = this.approvals;
    const row = await approvals.create(this.userId, {
      runId: run?.id,
      conversationId,
      toolCallId: request.toolCallId,
      toolName: request.toolName,
      args: request.args,
    });
    const key = `${conversationId}:${request.toolCallId}`;

    return new Promise<ToolApprovalDecision>((resolveDecision, rejectDecision) => {
      let settled = false;
      let poll: NodeJS.Timeout | undefined;
      // The timer is assigned after cleanup is defined so an already-aborted signal stays safe.
      // eslint-disable-next-line prefer-const
      let timeout: NodeJS.Timeout | undefined;

      const cleanup = () => {
        if (this.pending.get(key)?.rowId === row.id) this.pending.delete(key);
        signal?.removeEventListener('abort', abort);
        if (timeout) clearTimeout(timeout);
        if (poll) clearTimeout(poll);
      };
      const resolve = (decision: ToolApprovalDecision) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolveDecision(decision);
      };
      const reject = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        rejectDecision(error);
      };
      const abort = () => {
        void approvals
          .updateStatus(
            this.userId,
            row.id,
            'rejected',
          )
          .catch(() => undefined)
          .finally(() => reject(new Error('Tool approval was aborted')));
      };

      if (signal?.aborted) {
        abort();
        return;
      }
      signal?.addEventListener('abort', abort, { once: true });
      this.pending.set(key, { rowId: row.id, resolve, reject });

      timeout = setTimeout(async () => {
        if (settled) return;
        try {
          await approvals.updateStatus(
            this.userId,
            row.id,
            'rejected',
          );
          resolve({ approved: false, reason: 'Tool approval timed out', errorCode: 'approval_timed_out' });
        } catch (error) {
          if (error instanceof ToolApprovalAlreadyDecidedError) {
            resolve({
              approved: error.status === 'approved',
              reason: `Tool approval was already ${error.status}`,
              ...(error.status === 'approved' ? {} : { errorCode: 'approval_rejected' as const }),
            });
            return;
          }
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      }, this.timeoutMs);
      onPending?.();
      // Other API instances can decide this approval without the local Promise.
      const readDecision = async () => {
        if (settled) return;
        try {
          const status = await approvals.getStatus(this.userId, row.id);
          if (status !== 'pending') {
            resolve(status === 'approved' ? { approved: true } :
              { approved: false, reason: 'Approval rejected', errorCode: 'approval_rejected' });
            return;
          }
        } catch {
          reject(new Error('Unable to verify approval'));
          return;
        }
        if (!settled) poll = setTimeout(readDecision, 350);
      };
      if (run) poll = setTimeout(readDecision, 350);
    });
  }

  async decide(conversationId: string, toolCallId: string, approved: boolean, reason?: string) {
    const pending = this.pending.get(`${conversationId}:${toolCallId}`);
    if (!pending) {
      throw new ToolApprovalNotActiveError(toolCallId);
    }

    try {
      await this.approvals.updateStatus(
        this.userId,
        pending.rowId,
        approved ? 'approved' : 'rejected',
      );
    } catch (error) {
      if (error instanceof ToolApprovalAlreadyDecidedError) {
        pending.resolve({
          approved: error.status === 'approved',
          reason: `Tool approval was already ${error.status}`,
          ...(error.status === 'approved' ? {} : { errorCode: 'approval_rejected' as const }),
        });
      }
      throw error;
    }
    pending.resolve({ approved, ...(reason ? { reason } : {}) });
  }

  rejectAll() {
    for (const [key, pending] of this.pending) {
      this.pending.delete(key);
      pending.reject(new Error('Agent runtime was closed'));
    }
  }
}
