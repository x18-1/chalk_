import type { Database } from '../../../db/client';
import { createAgentRunObservationsDal } from '../../../db/dal';

export class TelemetryQueryService {
  private readonly observations;

  constructor(db: Database) {
    this.observations = createAgentRunObservationsDal(db);
  }

  async listRecentSpans(adminUserId: string, traceId?: string) {
    return { spans: await this.observations.spansForAdmin(adminUserId, traceId) };
  }

  async listConversations(adminUserId: string, limit: number, offset: number) {
    return {
      conversations: await this.observations.listConversationSummariesForAdmin(
        adminUserId,
        limit,
        offset,
      ),
    };
  }

  async getConversation(adminUserId: string, conversationId: string, limit: number) {
    const summary = await this.observations.getConversationSummaryForAdmin(
      adminUserId,
      conversationId,
    );
    if (!summary) return { summary: null, runs: [] };
    return {
      summary,
      runs: await this.observations.listForConversationForAdmin(
        adminUserId,
        conversationId,
        limit,
      ),
    };
  }
}
