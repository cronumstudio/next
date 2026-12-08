/**
 * The lines on screen, by the name their view gives them (`keep`, graph.js): a line drawn again in
 * place (a live notice, the server's answer after the device's copy) takes over from the one it
 * replaces what the person had done with it, instead of starting over at its end with only what the
 * board brought: where it was slid to and the older steps it had loaded.
 *
 * Apart from graph.js and with no imports: state.js asks hasWholeLine, and Cronum Work's shell loads
 * state.js through fresh.js for a Next that isn't on screen, without the drawing.
 */
export const lines = new Map();

/** Whether the board's line of a project has its whole history (slid back into it): a notice brings it all. */
export function hasWholeLine(projectId) {
  const line = lines.get(`board:${projectId}`);
  return Boolean(line?.node.isConnected && line.whole());
}
