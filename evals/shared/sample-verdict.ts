export type EvalSample =
  | { status: 'passed' }
  | { status: 'failed' }
  | { status: 'invalid'; errorCode: string };

export type SampleSummary = {
  status: 'passed' | 'failed' | 'invalid';
  totalSamples: number;
  usableSamples: number;
  passedSamples: number;
  failedSamples: number;
  invalidSamples: number;
  passRate: number | null;
  reason: string;
};

export function summarizeSamples(
  samples: readonly EvalSample[],
  options: { minimumUsableSamples: number; passThreshold: number },
): SampleSummary {
  if (options.passThreshold < 0 || options.passThreshold > 1) {
    throw new Error('passThreshold must be between 0 and 1');
  }
  if (!Number.isInteger(options.minimumUsableSamples) || options.minimumUsableSamples < 1) {
    throw new Error('minimumUsableSamples must be a positive integer');
  }
  const passedSamples = samples.filter((sample) => sample.status === 'passed').length;
  const failedSamples = samples.filter((sample) => sample.status === 'failed').length;
  const invalidSamples = samples.filter((sample) => sample.status === 'invalid').length;
  const usableSamples = passedSamples + failedSamples;

  if (usableSamples < options.minimumUsableSamples) {
    return {
      status: 'invalid',
      totalSamples: samples.length,
      usableSamples,
      passedSamples,
      failedSamples,
      invalidSamples,
      passRate: null,
      reason: `${usableSamples} usable samples; at least ${options.minimumUsableSamples} required`,
    };
  }

  const passRate = passedSamples / usableSamples;
  const status = invalidSamples > 0
    ? 'invalid'
    : passRate >= options.passThreshold ? 'passed' : 'failed';
  return {
    status,
    totalSamples: samples.length,
    usableSamples,
    passedSamples,
    failedSamples,
    invalidSamples,
    passRate,
    reason: invalidSamples > 0
      ? `${invalidSamples} invalid samples; the run cannot pass`
      : `${passedSamples}/${usableSamples} usable samples passed; threshold ${options.passThreshold}`,
  };
}
