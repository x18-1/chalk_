// Chalkboard owns cross-app lesson contracts, validation, package normalization,
// and deterministic presentation/whiteboard state projections.
// Interactive browser playback runtime & action execution live in apps/web.
export {
  ActionSchema,
  SceneContentSchema,
  SceneSchema,
  StageDocumentSchema,
  StageMetadataSchema,
  StageSchema,
  parseStageDocument,
  validateStageDocument,
} from './schema';
export type {
  Action,
  CanvasElement,
  QuizQuestion,
  Scene,
  SceneType,
  SlideContent,
  Stage,
  StageDocument,
} from './schema';
export { classroomPackageMediaReferences, normalizeClassroomPackageManifest } from './import/classroom-package';
export type { ClassroomPackageManifest, ClassroomPackageOptions } from './import/classroom-package';
export {
  CursorSnapshotSchema,
  createInitialCursor,
  validateCursorForDocument,
} from './cursor';
export type {
  CursorValidationResult,
  RuntimeMode,
  RuntimeSnapshot,
} from './cursor';
export {
  normalizeClassroomDocument,
  participantsFromClassroom,
  toSceneView,
} from './document';
export type { ClassroomParticipant, SceneView } from './document';
export {
  applyLiveChalkboardAction,
  emptyScenePresentation,
  projectScenePresentation,
} from './presentation-state';
export type {
  ScenePresentationState,
  LiveChalkboardPresentationState,
  WidgetPresentationState,
} from './presentation-state';
export {
  applyLiveChalkboardCommand,
  describeChalkboardState,
  emptyChalkboardState,
  replayLiveChalkboardActions,
} from './live-chalkboard';
export type { LiveChalkboardAction, LiveChalkboardRejection } from './live-chalkboard';
export {
  AUTOMATED_EDIT_LIMITS,
  ELEMENT_DEFAULTS,
  ELEMENT_EDIT_RANGES,
  ElementTypes,
  INPUT_PATH_LIMITS,
  RENDER_PATH_LIMITS,
  SAFE_MATH_MAX_EXPAND,
  liveChalkboardActionToElement,
  normalizeSlideCanvas,
  safeKatexOptions,
  sanitizeGeneratedSlideElements,
  shapeToTextFallback,
  validateCanvasElementsForWrite,
  validateShapeGeometry,
  validateSvgPath,
} from './slide-dsl';
export type {
  CanvasElementValidationIssue,
  ChartData,
  ChartType,
  CodeLine,
  GeometryError,
  LinePoint,
  LineStyleType,
  NormalizeSlideCanvasOptions,
  PPTChartElement,
  PPTCodeElement,
  PPTElement,
  PPTElementOutline,
  PPTImageElement,
  PPTLatexElement,
  PPTLineElement,
  PPTShapeElement,
  PPTTableElement,
  PPTTextElement,
  PPTVideoElement,
  PathLimits,
  PathValidation,
  Slide,
  SlideBackground,
  SlideTheme,
  TableCell,
} from './slide-dsl';
