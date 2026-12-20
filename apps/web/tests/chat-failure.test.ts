import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyFailure } from '../src/features/chat/chat-failure';

test('execution limits preserve the teaching message and never suggest resubmission or credentials', () => {
  for (const code of ['run_timeout', 'max_turns', 'repeated_tool_call', 'output_truncated', 'context_overflow']) {
    const error = '请检查已完成的步骤。';
    const failure = classifyFailure({ code, category: 'provider', error, retryable: true });
    assert.equal(failure.detail, error);
    assert.equal(failure.action, 'none');
  }
});

test('only confirmed transient model failures allow another attempt', () => {
  for (const code of ['model_timeout', 'model_rate_limit', 'model_unavailable', 'model_error']) {
    for (const retryable of [false, true, undefined]) {
      const failure = classifyFailure({ code, error: '模型暂时不可用', retryable });
      assert.equal(failure.action, retryable ? 'retry' : 'none');
      assert.equal(failure.detail, '模型暂时不可用');
    }
  }
  assert.equal(classifyFailure({ code: 'model_auth', error: '凭据不可用' }).action, 'settings');
});
