/**
 * What Settings shows of Next under Your AI, and where its website is: the same on its own and in
 * Cronum Work, where every module's are listed together. The page passes these to the kit
 * (settings.js) and server/module.js declares them to the host. Keys of the catalogs.
 *
 * The instruction to paste into the assistant's own instructions: connecting Next is not enough,
 * a clean assistant only looked at it when a project was named. Its English text is
 * STANDING_INSTRUCTION in server/mcp-prompts.js; the smoke test keeps them equal.
 *
 * Under it, what to say to the assistant, and the prompt that closes a session (STANDING_MORE).
 */
const EXAMPLES = ['resume', 'milestone', 'branch', 'handover', 'overview', 'agent'];

export const STANDING = 'settings.standing.text';

export const STANDING_MORE = Object.freeze([
  'settings.standing.examplesTitle',
  ...EXAMPLES.map((k) => [`settings.standing.examples.${k}`, `settings.standing.examples.${k}Ask`]),
  'settings.standing.close',
]);

export const SITE = 'https://cronumstudio.com/work/next/';
