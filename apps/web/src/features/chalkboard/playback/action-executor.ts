import type { Action } from '@chalk/chalkboard';

export type ActionEffect =
  | { kind: 'speech'; text: string }
  | { kind: 'spotlight'; elementId: string }
  | { kind: 'laser'; elementId: string }
  | { kind: 'play_video'; elementId: string }
  | { kind: 'discussion'; topic: string; prompt?: string; agentId?: string }
  | { kind: 'widget_highlight'; target: string; content?: string }
  | { kind: 'widget_set_state'; state: Record<string, unknown>; content?: string }
  | { kind: 'widget_annotation'; target: string; content?: string }
  | { kind: 'widget_reveal'; target: string; content?: string }
  | { kind: 'live_chalkboard'; action: Action };

export interface ActionExecutor {
  speak(text: string): void | Promise<void>;
  spotlight(elementId: string): void | Promise<void>;
  laser?(elementId: string): void | Promise<void>;
  playVideo?(elementId: string): void | Promise<void>;
  discussion(input: { topic: string; prompt?: string; agentId?: string }): void | Promise<void>;
  widgetHighlight(input: { target: string; content?: string }): void | Promise<void>;
  widgetSetState?(input: { state: Record<string, unknown>; content?: string }): void | Promise<void>;
  widgetAnnotation?(input: { target: string; content?: string }): void | Promise<void>;
  widgetReveal?(input: { target: string; content?: string }): void | Promise<void>;
  liveChalkboard?(action: Action): void | Promise<void>;
}

export type ActionExecutionResult =
  | { ok: true; effect: ActionEffect }
  | { ok: false; error: { code: 'UNSUPPORTED_ACTION'; actionType: string } };

export function toActionEffect(action: Action): ActionEffect | null {
  if (action.type.startsWith('wb_')) return { kind: 'live_chalkboard', action };
  switch (action.type) {
    case 'speech':
      return { kind: 'speech', text: action.text as string };
    case 'spotlight':
      return { kind: 'spotlight', elementId: action.elementId as string };
    case 'laser':
      return { kind: 'laser', elementId: action.elementId as string };
    case 'play_video':
      return { kind: 'play_video', elementId: action.elementId as string };
    case 'discussion':
      return {
        kind: 'discussion',
        topic: action.topic as string,
        ...(typeof action.prompt === 'string' ? { prompt: action.prompt } : {}),
        ...(typeof action.agentId === 'string' ? { agentId: action.agentId } : {}),
      };
    case 'widget_highlight':
      return {
        kind: 'widget_highlight',
        target: action.target as string,
        ...(typeof action.content === 'string' ? { content: action.content } : {}),
      };
    case 'widget_setState':
      return {
        kind: 'widget_set_state',
        state: (typeof action.state === 'object' && action.state !== null && !Array.isArray(action.state))
          ? action.state as Record<string, unknown>
          : {},
        content: typeof action.content === 'string' ? action.content : undefined,
      };
    case 'widget_annotation':
      return {
        kind: 'widget_annotation',
        target: action.target as string,
        content: typeof action.content === 'string' ? action.content : undefined,
      };
    case 'widget_reveal':
      return {
        kind: 'widget_reveal',
        target: action.target as string,
        content: typeof action.content === 'string' ? action.content : undefined,
      };
    default:
      return null;
  }
}

export async function executeAction(
  action: Action,
  executor: ActionExecutor,
): Promise<ActionExecutionResult> {
  const effect = toActionEffect(action);
  if (!effect) {
    return { ok: false, error: { code: 'UNSUPPORTED_ACTION', actionType: action.type } };
  }

  switch (effect.kind) {
    case 'speech':
      await executor.speak(effect.text);
      break;
    case 'spotlight':
      await executor.spotlight(effect.elementId);
      break;
    case 'laser':
      if (!executor.laser) return { ok: false, error: { code: 'UNSUPPORTED_ACTION', actionType: action.type } };
      await executor.laser(effect.elementId);
      break;
    case 'play_video':
      if (!executor.playVideo) return { ok: false, error: { code: 'UNSUPPORTED_ACTION', actionType: action.type } };
      await executor.playVideo(effect.elementId);
      break;
    case 'discussion':
      await executor.discussion(effect);
      break;
    case 'widget_highlight':
      await executor.widgetHighlight(effect);
      break;
    case 'widget_set_state':
      if (!executor.widgetSetState) return { ok: false, error: { code: 'UNSUPPORTED_ACTION', actionType: action.type } };
      await executor.widgetSetState(effect);
      break;
    case 'widget_annotation':
      if (!executor.widgetAnnotation) return { ok: false, error: { code: 'UNSUPPORTED_ACTION', actionType: action.type } };
      await executor.widgetAnnotation(effect);
      break;
    case 'widget_reveal':
      if (!executor.widgetReveal) return { ok: false, error: { code: 'UNSUPPORTED_ACTION', actionType: action.type } };
      await executor.widgetReveal(effect);
      break;
    case 'live_chalkboard':
      if (!executor.liveChalkboard) return { ok: false, error: { code: 'UNSUPPORTED_ACTION', actionType: action.type } };
      await executor.liveChalkboard(effect.action);
      break;
  }
  return { ok: true, effect };
}
