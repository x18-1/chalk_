// The slide object model is the canonical contract from @chalk/chalkboard-dsl. The renderer
// no longer vendors its own copy; it re-exports the DSL types here so the public
// `@chalk/chalkboard-renderer/types` surface stays intact.
export * from '@chalk/chalkboard-dsl';
export * from './effects';
