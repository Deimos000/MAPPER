/**
 * Public surface of the map lane.
 *
 * `MapStage` is the whole of it: a round goes in, a committed stroke comes out,
 * and the imperative handle drives undo/clear from whatever controls the shell
 * puts on screen.
 */

export { MapStage } from './MapStage';
export type { MapStageHandle, MapStageProps } from './MapStage';
export type { MapSurfacePalette, MapMotion } from './theme';
/** The camera's limits, so a shell drawing its own controls can grey them out
 *  at the same places the built-in cluster does. */
export { MAX_ZOOM, MIN_ZOOM, ZOOM_STEP } from './camera';
