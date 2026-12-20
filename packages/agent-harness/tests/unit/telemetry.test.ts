import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import { expect, it } from "vitest";

import { createRuntimeTelemetryContext } from "../../src/telemetry/telemetry";

it("keeps overlapping tool spans as siblings when they complete out of order", async () => {
  const recorder = new InMemoryTelemetryContext();
  const context = createRuntimeTelemetryContext(recorder);
  await context.startSpan({ name: "run" }, async () => {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const first = context.startSpan({ name: "first" }, async () => {
      await wait;
      await context.startSpan({ name: "nested" }, () => undefined);
    });
    const second = context.startSpan({ name: "second" }, async () => {
      release();
      await first;
    });
    await Promise.all([first, second]);
  });
  const spans = (await recorder.findTraces()).traces.flatMap((trace) => trace.spans);
  const find = (name: string) => spans.find((span) => span.name === name)!;
  expect(find("first").parentId).toBe(find("run").id);
  expect(find("second").parentId).toBe(find("run").id);
  expect(find("nested").parentId).toBe(find("first").id);
});
