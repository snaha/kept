// How the visualizer gives way on a machine that cannot keep up (no graphics card, a heavy preset): it draws fewer
// pixels, and it rests between slow frames as long as they took, so clicks, keys and playback always get their turn.

// The share of the full resolution to start at: sharpened within a few frames where they are fast.
export const START_SCALE = 0.25
export const MIN_SCALE = 0.125
export const FULL_SCALE = 1
// From drawing a frame to the next one being due: 40 ms keeps up (a screen held to 30 a second gives 33), 50 ms does not.
export const FAST_FRAME_MS = 40
export const SLOW_FRAME_MS = 50
// One slow frame alone is a preset being built or the page busy with something else.
export const FRAMES_TO_JUDGE = 2
// A hidden window draws nothing, so its next frame seems to take as long as it was hidden: the rest has an end.
export const MAX_REST_MS = 1000
const STEP = 2

export class VisualizerPace {
  scale = START_SCALE
  private slow = 0
  private fast = 0
  private lowered = false

  // A preset costs what it costs: after a heavy one, a lighter one may be sharp again.
  presetChanged() {
    this.slow = 0
    this.fast = 0
    this.lowered = false
  }

  // cost: how long the last frame took, in ms. Returns how long to rest before the next one; scale is the one to draw it at.
  // A preset that was too slow is not sharpened again, so the picture never swings between two sizes.
  frame(cost: number): number {
    this.slow = cost > SLOW_FRAME_MS ? this.slow + 1 : 0
    this.fast = cost <= FAST_FRAME_MS ? this.fast + 1 : 0
    if (this.slow >= FRAMES_TO_JUDGE && this.scale > MIN_SCALE) {
      this.scale /= STEP
      this.slow = 0
      this.lowered = true
    } else if (this.fast >= FRAMES_TO_JUDGE && this.scale < FULL_SCALE && !this.lowered) {
      this.scale *= STEP
      this.fast = 0
    }
    return cost > SLOW_FRAME_MS ? Math.min(cost, MAX_REST_MS) : 0
  }
}
