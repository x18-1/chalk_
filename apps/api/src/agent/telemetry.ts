import { AsyncLocalStorage } from 'node:async_hooks';
import { InMemoryTelemetryContext, NOOP_TELEMETRY_CONTEXT, type TelemetryContext } from '@earendil-works/pi-telemetry';

import { getDb } from '../db/client';
import { createAgentRunObservationsDal } from '../db/dal/agent-run-observations';
import type { RunKey } from '@chalk/agent-harness';

const context = new AsyncLocalStorage<TelemetryContext>();

// One recorder per turn. Never retain a process-wide log of learner activity.
export const runtimeTelemetry: TelemetryContext = {
  startSpan(options, callback) {
    return (context.getStore() ?? NOOP_TELEMETRY_CONTEXT).startSpan(options, callback);
  },
};

export async function traceRun<T extends { status: string }>(run: RunKey, execute: () => Promise<T>) {
  const recorder = new InMemoryTelemetryContext();
  try {
    return await recorder.startSpan({ name: 'chalk.chat.request' }, async (root) => {
      const result = await context.run(root, execute);
      root.setAttributes({ status: result.status });
      if (result.status === 'failed') root.setStatus({ status: 'error' });
      return result;
    });
  } finally {
    try {
      const { traces } = await recorder.findTraces();
      await createAgentRunObservationsDal(getDb()).saveTrace(run, traces.flatMap((trace) => trace.spans));
    } catch {
      // Tracing is best effort. Never replay a finished tool or expose database errors.
      console.warn('Could not persist Chat trace');
    }
  }
}
