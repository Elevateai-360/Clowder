// Which models can be shown a picture. Only the ones known not to are ruled out: new vision models appear all the time.
const NO_IMAGES = /embed|whisper|tts|-audio|o1-mini|o3-mini|deepseek-(r1|v3|chat|reasoner)|gpt-3\.5/i;

export function canSeeImages(_kind: string, modelId: string): boolean {
  return !NO_IMAGES.test(modelId);
}

/** Chief's instructions for the screen_ tools; a model that can't see images is told to ask for one that can. */
export function screenGuidance(canSee: boolean): string {
  return canSee
    ? "Use the control list first. Use the screen_ tools when the list doesn't have what you need, a click by number changed nothing, or the task is visual: a game, a canvas, a map, a slider, drawing or dragging. Always say what you're aiming at in target."
    : "You can't see the screen with this model. If a task needs looking at the screen (a game, a canvas, a map), tell the user to switch to a model that can see images.";
}
