export type ToolVisualKind =
  | "skill"
  | "classroom_create"
  | "classroom_scene"
  | "classroom_open"
  | "chalkboard_scene"
  | "knowledge"
  | "memory"
  | "generic";

export type ToolPresentation = {
  kind: ToolVisualKind;
  /** Primary short verb / tool title shown in bold. */
  label: string;
  /** Human subject (e.g. skill display name, classroom title, scene title). */
  subject?: string;
  /** Optional concise status chips (e.g. scene type, page count, action count). */
  chips: string[];
  /** Live or terminal status line. */
  detail: string;
};

const SKILL_DISPLAY_NAMES: Record<string, string> = {
  "stage-design": "课堂设计",
  "slide-craft": "页面设计",
  "predict-observe-explain": "预测-观察-解释 (POE)",
  "feynman-learning": "费曼学习法",
  "k12-core-literacy-planning": "K12 核心素养课标规划",
  "deep-interactive": "深度交互教学设计",
  "zone-of-proximal-development": "最近发展区 (ZPD)",
  "understanding-by-design": "逆向教学设计 (UbD)",
  "spiral-curriculum": "螺旋式课程设计",
  "classroom-explanation": "课堂讲解表达",
  "lecture-style": "大师讲授",
  "workshop-style": "工作坊探究",
  "learning-to-learn": "元认知学习方法",
};

export type AskUserCardOption = {
  id: string;
  label: string;
  recommended?: true;
};

export type AskUserCardData = {
  question: string;
  details?: string;
  options?: AskUserCardOption[];
  multiSelect?: boolean;
};

export function extractAskUserFromToolDetails(details: unknown): AskUserCardData | null {
  const record = asRecord(details);
  if (record.type !== "ask_user") return null;
  const question = nonEmptyString(record.question);
  if (!question) return null;
  const detailsText = nonEmptyString(record.details);
  const rawOptions = Array.isArray(record.options) ? record.options : [];
  const options: AskUserCardOption[] = rawOptions
    .map((item) => {
      const opt = asRecord(item);
      const id = nonEmptyString(opt.id);
      const label = nonEmptyString(opt.label);
      if (!id || !label) return null;
      return {
        id,
        label,
        ...(opt.recommended === true ? { recommended: true as const } : {}),
      };
    })
    .filter((item): item is AskUserCardOption => item !== null);
  return {
    question,
    ...(detailsText ? { details: detailsText } : {}),
    ...(options.length > 0 ? { options } : {}),
    ...(record.multiSelect === true ? { multiSelect: true } : {}),
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function skillDisplayName(skillId: string): string {
  return SKILL_DISPLAY_NAMES[skillId] ?? skillId;
}

export function sceneTypeDisplayName(type?: string): string {
  if (type === "interactive") return "互动实验";
  if (type === "quiz") return "随堂小测";
  if (type === "slide") return "讲解页";
  return type ?? "页面";
}

export function fallbackToolLabel(name: string): string {
  const labels: Record<string, string> = {
    ask_user: "确认课程方案",
    run_subagent: "专项分析",
    render_chalkboard: "Chalkboard Scene",
    create_classroom: "创建 Chalkboard 课堂",
    generate_classroom_scene: "生成课堂页面",
    start_classroom_generation: "生成课堂大纲",
    open_classroom: "打开 Chalkboard 课堂",
    search_learning_resources: "搜索学习资料",
    search_knowledge_base: "检索知识库",
    read_resource: "读取资源",
    read_uploaded_file: "读取附件",
    read_skill: "读取教学技能",
    read_memory: "读取学习记忆",
    write_memory: "更新学习记忆",
    rename_current_conversation: "更新会话标题",
  };
  if (labels[name]) return labels[name];
  if (name.startsWith("mcp__")) {
    const displayName = name.split("__").filter(Boolean).at(-1)?.replaceAll("_", " ") ?? "工具";
    return `MCP · ${displayName}`;
  }
  return name.replaceAll("_", " ");
}

export function presentToolActivity(input: {
  toolName: string;
  label: string;
  state: "running" | "approval" | "complete" | "error" | "rejected";
  args?: unknown;
  details?: unknown;
  progressMessage?: string;
}): ToolPresentation {
  const args = asRecord(input.args);
  const details = asRecord(input.details);
  const terminalDetail = (doneText: string, runningText: string) => {
    if (input.state === "approval") return "等待你的确认。";
    if (input.state === "error") return "这一步暂时没有完成。";
    if (input.state === "rejected") return "这一步已跳过。";
    if (input.state === "running") return input.progressMessage || runningText;
    return doneText;
  };

  if (input.toolName === "ask_user") {
    const question = nonEmptyString(details.question) ?? nonEmptyString(args.question);
    return {
      kind: "classroom_create",
      label: "确认课程方案",
      subject: question,
      chips: [],
      detail: terminalDetail(
        "已展示课程方案确认卡片，等待你的选择。",
        "正在整理课程方案…",
      ),
    };
  }

  if (input.toolName === "read_skill") {
    const rawSkill = nonEmptyString(details.skillName) ?? nonEmptyString(args.name);
    const reference = nonEmptyString(details.reference) ?? nonEmptyString(args.reference);
    const subject = rawSkill ? skillDisplayName(rawSkill) : undefined;
    const chips = [
      ...(rawSkill && subject !== rawSkill ? [rawSkill] : []),
      ...(reference ? [`参考 · ${reference.replace(/^references\//, "")}`] : []),
    ];
    return {
      kind: "skill",
      label: "读取教学技能",
      subject,
      chips,
      detail: terminalDetail(
        subject ? `已加载教学策略「${subject}」。` : "已加载教学技能。",
        subject ? `正在加载「${subject}」…` : "正在读取教学技能…",
      ),
    };
  }

  if (input.toolName === "start_classroom_generation") {
    const title = nonEmptyString(details.title) ?? nonEmptyString(args.title);
    return {
      kind: "classroom_create",
      label: "生成课堂大纲",
      subject: title,
      chips: ["可视化大纲"],
      detail: terminalDetail(
        "已在右侧展开可视化课程大纲，可审阅修改并确认生成整堂课。",
        title ? `正在生成「${title}」课程大纲…` : "正在生成可视化课程大纲…",
      ),
    };
  }

  if (input.toolName === "create_classroom") {
    const title = nonEmptyString(details.title) ?? nonEmptyString(args.title);
    const plannedCount = Array.isArray(details.plannedScenes)
      ? details.plannedScenes.length
      : Array.isArray(args.plannedScenes)
        ? args.plannedScenes.length
        : undefined;
    const chips = plannedCount ? [`规划 ${plannedCount} 页`] : [];
    return {
      kind: "classroom_create",
      label: "创建课堂",
      subject: title,
      chips,
      detail: terminalDetail(
        "已在右侧 Chalkboard 舞台建立课堂框架。",
        title ? `正在建立课堂「${title}」…` : "正在建立课堂框架…",
      ),
    };
  }

  if (input.toolName === "generate_classroom_scene") {
    const order = finiteNumber(details.order) ?? finiteNumber(args.order);
    const sceneTitle = nonEmptyString(details.sceneTitle) ?? nonEmptyString(args.title);
    const sceneType = nonEmptyString(details.sceneType) ?? nonEmptyString(args.type);
    const actionCount = finiteNumber(details.actionCount);
    const sceneCount = finiteNumber(details.sceneCount);
    const plannedCount = finiteNumber(details.plannedCount);
    const chips: string[] = [];
    if (sceneType) chips.push(sceneTypeDisplayName(sceneType));
    if (actionCount !== undefined && input.state === "complete") {
      chips.push(`${actionCount} 条讲解动作`);
    }
    if (sceneCount !== undefined && plannedCount !== undefined && input.state === "complete") {
      chips.push(`${sceneCount}/${plannedCount} 页就绪`);
    }
    const label = order !== undefined ? `生成第 ${order} 页` : "生成课堂页面";
    return {
      kind: "classroom_scene",
      label,
      subject: sceneTitle,
      chips,
      detail: terminalDetail(
        "已写入右侧课堂，可立即查看与播放。",
        `正在生成第 ${order ?? ""} 页课件与讲解…`.replace("第  页", "本页"),
      ),
    };
  }

  if (input.toolName === "open_classroom") {
    const title = nonEmptyString(details.title) ?? nonEmptyString(args.query);
    const sceneCount = finiteNumber(details.sceneCount);
    const isList = details.type === "classroom_list";
    const listCount = Array.isArray(details.classrooms) ? details.classrooms.length : undefined;
    return {
      kind: "classroom_open",
      label: isList ? "查询已有课堂" : "打开课堂",
      subject: title,
      chips: isList
        ? listCount !== undefined
          ? [`找到 ${listCount} 节`]
          : []
        : sceneCount !== undefined
          ? [`共 ${sceneCount} 页`]
          : [],
      detail: terminalDetail(
        isList ? "已列出当前账号下的课堂。" : "已在右侧舞台打开课堂。",
        title ? `正在打开「${title}」…` : "正在查询课堂…",
      ),
    };
  }

  if (input.toolName === "render_chalkboard") {
    const scene = asRecord(details.scene);
    const sceneTitle = nonEmptyString(scene.title) ?? nonEmptyString(args.title);
    const sceneType = nonEmptyString(scene.type) ?? nonEmptyString(args.type);
    return {
      kind: "chalkboard_scene",
      label: input.label,
      subject: sceneTitle,
      chips: sceneType ? [sceneTypeDisplayName(sceneType)] : [],
      detail: terminalDetail(
        `${input.label}已完成。`,
        sceneTitle ? `正在绘制「${sceneTitle}」…` : `正在调用 ${input.label}…`,
      ),
    };
  }

  if (input.toolName === "search_knowledge_base" || input.toolName === "search_learning_resources") {
    const query = nonEmptyString(args.query);
    return {
      kind: "knowledge",
      label: input.label,
      subject: query,
      chips: [],
      detail: terminalDetail(`${input.label}已完成。`, `正在调用 ${input.label}…`),
    };
  }

  if (input.toolName === "read_memory" || input.toolName === "write_memory") {
    return {
      kind: "memory",
      label: input.label,
      chips: [],
      detail: terminalDetail(`${input.label}已完成。`, `正在调用 ${input.label}…`),
    };
  }

  return {
    kind: "generic",
    label: input.label,
    chips: [],
    detail: terminalDetail(`${input.label}已完成。`, `正在调用 ${input.label}…`),
  };
}

export type ToolGroupSummary = {
  status: "running" | "approval" | "done" | "error";
  count: number;
  failedCount: number;
  liveLine: string;
  settledLine: string;
  previewLabels: string[];
};

export function summarizeToolGroup(
  items: ReadonlyArray<{
    toolName: string;
    label: string;
    state: "running" | "approval" | "complete" | "error" | "rejected";
    args?: unknown;
    details?: unknown;
    progressMessage?: string;
  }>,
): ToolGroupSummary {
  const presentations = items.map((item) => ({ item, p: presentToolActivity(item) }));
  const failedCount = items.filter((item) => item.state === "error" || item.state === "rejected").length;
  const approvalItem = presentations.find(({ item }) => item.state === "approval");
  const runningItem = [...presentations].reverse().find(({ item }) => item.state === "running");

  const status: ToolGroupSummary["status"] = approvalItem
    ? "approval"
    : runningItem
      ? "running"
      : failedCount > 0 && failedCount === items.length
        ? "error"
        : "done";

  const active = approvalItem ?? runningItem ?? presentations.at(-1);
  const liveLine = active
    ? [active.p.label, active.item.progressMessage || active.p.subject].filter(Boolean).join(" · ")
    : "正在处理…";

  const previewLabels = presentations
    .map(({ p }) => (p.subject ? `${p.label}·${p.subject}` : p.label))
    .filter((value, index, arr) => arr.indexOf(value) === index)
    .slice(0, 2);

  const settledLine =
    items.length === 1 && presentations[0]
      ? [presentations[0].p.label, presentations[0].p.subject].filter(Boolean).join(" · ")
      : `已完成 ${items.length} 个步骤`;

  return {
    status,
    count: items.length,
    failedCount,
    liveLine,
    settledLine,
    previewLabels,
  };
}
