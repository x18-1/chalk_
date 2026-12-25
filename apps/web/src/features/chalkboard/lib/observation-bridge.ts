export const CHALK_OBSERVATION_READ = "chalk:observation:read:v1";
export const CHALK_OBSERVATION_RESULT = "chalk:observation:result:v1";
export const CHALK_MEDIA_PLAY = "chalk:media:play:v1";
export const CHALK_MEDIA_CONTROL = "chalk:media:control:v1";
export const CHALK_RUNTIME_ERROR = "chalk:runtime:error:v1";
export const CHALK_INTERACTIVE_SELECT = "chalk:interactive:select:v1";

export type ChalkInteractiveBridgeIdentity = {
  documentId: string;
  sceneId: string;
};

export type InteractiveControlSnapshot = {
  id?: string;
  label: string;
  type: string;
  value: string;
};

export type InteractiveObservationSnapshot = {
  sceneId: string;
  summary?: string;
  controls?: InteractiveControlSnapshot[];
  data?: Record<string, unknown>;
};

export type InteractiveSelectedElement = {
  sceneId: string;
  elementId: string;
  tagName: string;
  label: string;
  preview?: string;
};

const VALID_ID = /^[a-zA-Z0-9_.:-]{1,160}$/;

function assertValidId(value: string, label: string) {
  if (!VALID_ID.test(value)) {
    throw new Error(`Invalid interactive bridge ${label}`);
  }
}

function installChalkInteractiveBridge(identity: { documentId: string; sceneId: string }) {
  const READ = "chalk:observation:read:v1";
  const RESULT = "chalk:observation:result:v1";
  const MEDIA_PLAY = "chalk:media:play:v1";
  const MEDIA_CONTROL = "chalk:media:control:v1";
  const RUNTIME_ERROR = "chalk:runtime:error:v1";
  const SELECT = "chalk:interactive:select:v1";
  const MAX_JSON_BYTES = 32768;
  let reportedErrorCount = 0;
  const recentClicks: string[] = [];

  function clamp(value: unknown, limit: number): string {
    const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
    return text.length <= limit ? text : text.slice(0, limit);
  }

  function readLabel(element: Element): string {
    const aria = element.getAttribute("aria-label");
    if (aria && aria.trim()) return clamp(aria, 120);
    const id = element.getAttribute("id");
    if (id) {
      const labelNode = document.querySelector('label[for="' + id.replace(/"/g, '\\"') + '"]');
      if (labelNode && labelNode.textContent) return clamp(labelNode.textContent, 120);
    }
    const closestLabel = element.closest("label");
    if (closestLabel && closestLabel.textContent) return clamp(closestLabel.textContent, 120);
    const title = element.getAttribute("title") || element.getAttribute("name") || id;
    if (title) return clamp(title, 120);
    return clamp(element.textContent, 80) || element.tagName.toLowerCase();
  }

  function collectObservation() {
    let data: Record<string, unknown> | undefined;
    const experimentRoot = document.getElementById("experiment");
    const outlet =
      (experimentRoot &&
        (experimentRoot.querySelector('script[type="application/json"][data-maic-observation]') ||
          experimentRoot.querySelector('script[type="application/json"][data-chalk-observation]'))) ||
      document.querySelector('script[type="application/json"][data-maic-observation]') ||
      document.querySelector('script[type="application/json"][data-chalk-observation]');
    if (outlet && outlet.textContent) {
      const raw = outlet.textContent.trim();
      if (raw && raw.length <= MAX_JSON_BYTES) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            data = parsed as Record<string, unknown>;
          }
        } catch {
          // Fall back to DOM control sampling below.
        }
      }
    }

    if (data) {
      const declaredSummary =
        typeof (data as { summary?: unknown }).summary === "string"
          ? clamp((data as { summary: string }).summary, 900)
          : "";
      return {
        sceneId: identity.sceneId,
        ...(declaredSummary ? { summary: declaredSummary } : {}),
        data,
      };
    }

    const controls: Array<{ id?: string; label: string; type: string; value: string }> = [];
    const inputs = document.querySelectorAll(
      'input:not([type="hidden"]):not([type="password"]), select, textarea, [role="slider"], button[aria-pressed]',
    );
    for (let i = 0; i < inputs.length && controls.length < 20; i += 1) {
      const el = inputs[i];
      if (!el) continue;
      const tag = el.tagName.toLowerCase();
      const type = el.getAttribute("type") || el.getAttribute("role") || tag;
      let value = "";
      if (tag === "input") {
        const inputEl = el as HTMLInputElement;
        value =
          inputEl.type === "checkbox" || inputEl.type === "radio"
            ? String(inputEl.checked)
            : clamp(inputEl.value, 160);
      } else if (tag === "select") {
        const selectEl = el as HTMLSelectElement;
        const opt = selectEl.options[selectEl.selectedIndex];
        value = clamp(opt ? opt.text : selectEl.value, 160);
      } else if (tag === "textarea") {
        value = clamp((el as HTMLTextAreaElement).value, 160);
      } else if (el.hasAttribute("aria-pressed")) {
        value = String(el.getAttribute("aria-pressed"));
      } else if (el.hasAttribute("aria-valuenow")) {
        value = clamp(el.getAttribute("aria-valuenow"), 80);
      }
      const idAttr = el.getAttribute("id") || undefined;
      controls.push({
        ...(idAttr ? { id: clamp(idAttr, 100) } : {}),
        label: readLabel(el),
        type: clamp(type, 32),
        value,
      });
    }

    const readouts: string[] = [];
    const readoutNodes = document.querySelectorAll(
      'output, [role="status"], [aria-live], [data-readout], [class*="result"], [class*="selected"], [class*="active"], h1, h2, h3',
    );
    for (let j = 0; j < readoutNodes.length && readouts.length < 10; j += 1) {
      const node = readoutNodes[j] as HTMLElement | undefined;
      if (!node || node.hidden) continue;
      const text = clamp(node.textContent, 140);
      if (text && readouts.indexOf(text) === -1) readouts.push(text);
    }
    if (recentClicks.length > 0) {
      readouts.push("最近点击：" + recentClicks.join(" → "));
    }

    return {
      sceneId: identity.sceneId,
      ...(readouts.length > 0 ? { summary: clamp(readouts.join(" | "), 900) } : {}),
      ...(controls.length > 0 ? { controls } : {}),
    };
  }

  document.addEventListener(
    "play",
    function (event) {
      if (typeof HTMLMediaElement !== "undefined" && event.target instanceof HTMLMediaElement) {
        window.parent.postMessage({ type: MEDIA_PLAY, documentId: identity.documentId }, "*");
      }
    },
    true,
  );

  window.addEventListener("error", function (event) {
    if (reportedErrorCount >= 3) return;
    reportedErrorCount += 1;
    const msg = clamp(event.message || "Interactive runtime error", 200);
    window.parent.postMessage(
      { type: RUNTIME_ERROR, documentId: identity.documentId, sceneId: identity.sceneId, message: msg },
      "*",
    );
  });

  window.addEventListener("unhandledrejection", function (event) {
    if (reportedErrorCount >= 3) return;
    reportedErrorCount += 1;
    const reason = event.reason;
    const msg = clamp(
      reason && typeof reason === "object" && "message" in reason
        ? String((reason as { message?: unknown }).message)
        : String(reason || "Interactive promise rejection"),
      200,
    );
    window.parent.postMessage(
      { type: RUNTIME_ERROR, documentId: identity.documentId, sceneId: identity.sceneId, message: msg },
      "*",
    );
  });

  document.addEventListener(
    "click",
    function (event) {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (!event.altKey) {
        const clickable = target.closest(
          'button, [role="button"], [class*="option"], [class*="choice"], [class*="card"], [data-choice], [data-option]',
        );
        if (clickable) {
          const text = clamp(clickable.textContent || clickable.getAttribute("aria-label"), 64);
          if (text) {
            recentClicks.push(text);
            if (recentClicks.length > 5) recentClicks.shift();
          }
        }
        return;
      }
      const interactive =
        target.closest("[data-element-id], [id], button, input, select, canvas, svg") || target;
      const elementId =
        interactive.getAttribute("data-element-id") ||
        interactive.getAttribute("id") ||
        interactive.tagName.toLowerCase();
      const label = readLabel(interactive);
      event.preventDefault();
      event.stopPropagation();
      window.parent.postMessage(
        {
          type: SELECT,
          documentId: identity.documentId,
          sceneId: identity.sceneId,
          elementId: clamp(elementId, 120),
          tagName: interactive.tagName.toLowerCase(),
          label,
          preview: clamp(interactive.textContent, 160) || label,
        },
        "*",
      );
    },
    true,
  );

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    const msg = event.data;
    if (!msg || typeof msg !== "object" || msg.documentId !== identity.documentId) return;

    if (msg.type === MEDIA_CONTROL && msg.action === "pause") {
      document.querySelectorAll("audio, video").forEach(function (mediaEl) {
        if (typeof (mediaEl as HTMLMediaElement).pause === "function") {
          (mediaEl as HTMLMediaElement).pause();
        }
      });
      return;
    }

    if (
      msg.type === READ &&
      msg.sceneId === identity.sceneId &&
      typeof msg.requestId === "string" &&
      msg.requestId.length <= 128
    ) {
      window.parent.postMessage(
        {
          type: RESULT,
          requestId: msg.requestId,
          documentId: identity.documentId,
          sceneId: identity.sceneId,
          state: collectObservation(),
        },
        "*",
      );
    }
  });
}

export function buildInteractiveBridgeScript(identity: ChalkInteractiveBridgeIdentity): string {
  assertValidId(identity.documentId, "documentId");
  assertValidId(identity.sceneId, "sceneId");
  const serializedIdentity = JSON.stringify(identity).replace(/</g, "\\u003c");
  return `<script data-chalk-interactive-bridge="${identity.documentId}">(${installChalkInteractiveBridge.toString()})(${serializedIdentity});</script>`;
}

export function parseObservationResult(
  raw: unknown,
  expectedSceneId: string,
): InteractiveObservationSnapshot | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record.sceneId !== expectedSceneId) return null;

  const summary =
    typeof record.summary === "string" && record.summary.trim()
      ? record.summary.trim().slice(0, 1_000)
      : undefined;

  const controls = Array.isArray(record.controls)
    ? record.controls
        .flatMap((entry): InteractiveControlSnapshot[] => {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
          const item = entry as Record<string, unknown>;
          const label = typeof item.label === "string" ? item.label.trim().slice(0, 160) : "";
          const type = typeof item.type === "string" ? item.type.trim().slice(0, 40) : "";
          if (!label || !type) return [];
          const id =
            typeof item.id === "string" && item.id.trim() ? item.id.trim().slice(0, 120) : undefined;
          const value = typeof item.value === "string" ? item.value.slice(0, 240) : String(item.value ?? "");
          return [{ ...(id ? { id } : {}), label, type, value }];
        })
        .slice(0, 24)
    : undefined;

  let data: Record<string, unknown> | undefined;
  if (record.data && typeof record.data === "object" && !Array.isArray(record.data)) {
    try {
      const serialized = JSON.stringify(record.data);
      if (serialized.length <= 24_000) {
        data = JSON.parse(serialized) as Record<string, unknown>;
      }
    } catch {
      data = undefined;
    }
  }

  if (!summary && (!controls || controls.length === 0) && !data) return null;
  return {
    sceneId: expectedSceneId,
    ...(summary ? { summary } : {}),
    ...(controls && controls.length > 0 ? { controls } : {}),
    ...(data ? { data } : {}),
  };
}

export type ChalkInteractiveBridgeSession = {
  captureObservation(options?: { timeoutMs?: number }): Promise<InteractiveObservationSnapshot | null>;
  pauseMedia(): void;
  dispose(): void;
};

export function createChalkInteractiveBridge(
  iframe: HTMLIFrameElement,
  identity: ChalkInteractiveBridgeIdentity,
  callbacks: {
    onMediaPlay?: () => void;
    onRuntimeError?: (message: string) => void;
    onElementSelect?: (selection: InteractiveSelectedElement) => void;
  } = {},
): ChalkInteractiveBridgeSession {
  let disposed = false;
  const pendingResolvers = new Map<
    string,
    (snapshot: InteractiveObservationSnapshot | null) => void
  >();

  const onMessage = (event: MessageEvent) => {
    if (disposed || !iframe.contentWindow || event.source !== iframe.contentWindow) return;
    const data = event.data as Record<string, unknown> | null;
    if (!data || typeof data !== "object" || data.documentId !== identity.documentId) return;

    if (data.type === CHALK_MEDIA_PLAY) {
      callbacks.onMediaPlay?.();
      return;
    }

    if (data.type === CHALK_RUNTIME_ERROR) {
      const message =
        typeof data.message === "string" && data.message.trim()
          ? data.message.trim().slice(0, 200)
          : "互动组件运行出现异常";
      callbacks.onRuntimeError?.(message);
      return;
    }

    if (data.type === CHALK_INTERACTIVE_SELECT && data.sceneId === identity.sceneId) {
      const elementId = typeof data.elementId === "string" ? data.elementId.trim() : "";
      const label = typeof data.label === "string" ? data.label.trim() : "";
      if (elementId && label) {
        callbacks.onElementSelect?.({
          sceneId: identity.sceneId,
          elementId: elementId.slice(0, 120),
          tagName: typeof data.tagName === "string" ? data.tagName.slice(0, 40) : "div",
          label: label.slice(0, 160),
          ...(typeof data.preview === "string" && data.preview.trim()
            ? { preview: data.preview.trim().slice(0, 200) }
            : {}),
        });
      }
      return;
    }

    if (
      data.type === CHALK_OBSERVATION_RESULT &&
      data.sceneId === identity.sceneId &&
      typeof data.requestId === "string"
    ) {
      const resolver = pendingResolvers.get(data.requestId);
      if (!resolver) return;
      pendingResolvers.delete(data.requestId);
      resolver(parseObservationResult(data.state, identity.sceneId));
    }
  };

  window.addEventListener("message", onMessage);

  return {
    captureObservation({ timeoutMs = 500 } = {}) {
      if (disposed || !iframe.isConnected || !iframe.contentWindow) {
        return Promise.resolve(null);
      }
      const requestId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `obs-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      return new Promise<InteractiveObservationSnapshot | null>((resolve) => {
        const timer = window.setTimeout(() => {
          if (!pendingResolvers.has(requestId)) return;
          pendingResolvers.delete(requestId);
          resolve(null);
        }, timeoutMs);

        pendingResolvers.set(requestId, (snapshot) => {
          window.clearTimeout(timer);
          resolve(snapshot);
        });

        try {
          iframe.contentWindow?.postMessage(
            {
              type: CHALK_OBSERVATION_READ,
              requestId,
              documentId: identity.documentId,
              sceneId: identity.sceneId,
            },
            "*",
          );
        } catch {
          window.clearTimeout(timer);
          pendingResolvers.delete(requestId);
          resolve(null);
        }
      });
    },

    pauseMedia() {
      if (disposed || !iframe.isConnected || !iframe.contentWindow) return;
      try {
        iframe.contentWindow.postMessage(
          { type: CHALK_MEDIA_CONTROL, documentId: identity.documentId, action: "pause" },
          "*",
        );
      } catch {
        // Ignore cross-frame messaging errors on detached frames.
      }
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      window.removeEventListener("message", onMessage);
      for (const resolve of pendingResolvers.values()) resolve(null);
      pendingResolvers.clear();
    },
  };
}
