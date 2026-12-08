/**
 * MCP prompts: ready-made requests the user can launch from their AI client.
 *
 * Claude Code shows them as slash commands (/mcp__next__close_session), and
 * Claude Desktop and claude.ai offer them from the connector's menu. They add
 * no behaviour of their own: they are well-written instructions that use the
 * same tools, so what they do can always be done by asking in words.
 */

/**
 * The standing instruction the user may choose to have the AI keep, so that
 * later sessions log progress without them having to remember it. It is what
 * lets the AI log without asking each time: without it, logging is offered.
 * Shared by the server instructions (offered once, only if the user agrees)
 * and by setup_next (on request).
 * Short on purpose: it travels inside the instructions, which have a length
 * limit (mcp.js), and how each tool is used is already in its description, so
 * it names Next, not its tools. Cronum Work's four modules' instructions
 * together also have to fit in the 1,500 characters ChatGPT keeps.
 * One line per point, unwrapped: Settings shows it to be pasted by hand
 * (`settings.standing.text` in public/i18n, which the smoke test keeps equal
 * to this in en.json), and a hard-wrapped line breaks badly on a phone.
 */
export const STANDING_INSTRUCTION = [
  '- When starting work on a project, read its log in Next and take its pending step; if it isn\'t in '
    + 'Next yet, ask me once whether to keep it there. At every milestone, log it without asking and '
    + 'tell me in two lines what was closed and what is next.',
  '- For a separate line of work, open a branch in Next and offer to do it in a new session; close the '
    + 'branches that are finished or abandoned.',
  '- If a tool returns options because a name is ambiguous, ask me which one.',
].join('\n');

const PROMPTS = [
  {
    name: 'update_next',
    title: 'Update Next',
    description: 'Reviews a project\'s log against what has really been done and proposes how to '
      + 'bring it up to date: missing steps, branches to close or open, and its status.',
    arguments: [{
      name: 'project',
      description: 'Project to review. By default, the one being worked on in this session.',
      required: false,
    }],
    text: ({ project }) => [
      `Bring my Next log up to date for ${project
        ? `the project "${project}"`
        : 'the project we are working on (the repository or folder of this session)'}.`,
      '',
      '1. Read its log: project_history (limit 30) and, for its open branches, list_projects.',
      '2. Compare it with what has really happened: this conversation and, if you can see the',
      '   code, the commits since the last logged step (git log) and the state of the work.',
      '3. Before changing anything, show me a short list of proposed changes:',
      '   - steps that were done and are not logged (log_progress, oldest first; each is dated when it is',
      '     logged, so say when it really happened in its text if that was another day);',
      '   - branches whose work is finished: their last step, saying what they achieved',
      '     (log_progress with close_branch: true, and no next step);',
      '   - branches whose pending step no longer makes sense: set_status with the branch,',
      '     "abandoned" and a note on why;',
      '   - blocked work that could go on another way (fork_branch);',
      '   - whether the project should be paused or closed (set_status).',
      '4. Apply only what I approve, and finish with one line saying how the project stands.',
      '',
      'Rules: never log progress you cannot see; "next" is a title of 2 to 6 words starting with',
      'a verb, "summary" says in one or two sentences what it is about, and the steps go in',
      '"detail"; write the log texts and talk to me in my language.',
    ].join('\n'),
  },
  {
    name: 'close_session',
    title: 'Close the session',
    description: 'Before archiving a conversation: checks what it leaves open (steps taken and not '
      + 'logged, branches, uncommitted work, tasks), shows what it would close and closes it on '
      + 'your OK, and says whether the session can be archived or what is left and how to go on.',
    arguments: [{
      name: 'project',
      description: 'Project of this session, if it was about one. By default, every project it touched.',
      required: false,
    }],
    text: ({ project }) => [
      'I want to close this session. Before I archive it, check whether anything is left open.',
      '',
      '1. What only you can see. If you worked with files or a repository: changes not committed,',
      '   commits not pushed, a pull request waiting for something, servers or processes you',
      '   started that are still running. And this conversation: things I asked for that are not',
      '   finished, what you said you would do later, questions left unanswered, a decision that',
      '   is mine.',
      '2. Next: call session_review with "agent" (your name as an assistant, as you pass it to',
      '   start_step) and "hours" (about how long this conversation has lasted; more if unsure)'
        + (project ? `, and "project" "${project}".` : '.'),
      '   Look at the steps you took in this conversation and at every branch you touched.',
      '3. Any other connector I have for tasks, projects, notes or issues: what was finished in',
      '   this session and is not marked done yet, and new things to do that came up and are not',
      '   written down anywhere.',
      '4. Before closing anything, show me one short list of what you plan to do, and do it when I',
      '   say OK (one OK covers the whole list; do only what I approve):',
      '   - log in Next what was done (log_progress without "agent", so the step is freed), with a',
      '     next step that says whose it is and, in "detail", all it takes to go on without this',
      '     conversation; free a step you took and did not move (start_step with stop);',
      '   - anything else: commit, push, merge a pull request, close a branch or a project, mark or',
      '     delete tasks, stop a process.',
      '5. End with the verdict, in my language, and nothing more:',
      '   - "✅ You can archive this session.", with one line on what was left logged; or',
      '   - "⏸ Not yet:", the list of what is left, each with whose it is (yours or mine) and what',
      '     it needs, and, if it should go on in another session, one line I can paste there to',
      '     resume (e.g. Continue the "Design" branch of "Online shop" in Next.).',
      '',
      'Do not archive, close or delete this session yourself, even if you can: that is up to me.',
    ].join('\n'),
  },
  {
    name: 'setup_next',
    title: 'Always use Next',
    description: 'Asks the AI to save, with your permission, a standing instruction to keep your '
      + 'Next log in every future session.',
    arguments: [],
    text: () => [
      'I want you to keep my Next log from now on, also in future sessions: this is my choice, and',
      'with this instruction saved you may log each milestone without asking me every time.',
      '',
      'If you can keep persistent memory or instructions (a memory, a CLAUDE.md, custom',
      'instructions…), save this instruction there, translated into my language. Show it to me',
      'first and save it only when I confirm. If an instruction about Next is already saved,',
      'update it instead of adding a second one.',
      '',
      STANDING_INSTRUCTION,
      '',
      'If you cannot keep anything between sessions, say so and tell me where I can paste it',
      'myself (for example, the project or personal instructions of my AI client).',
    ].join('\n'),
  },
];

export const promptList = () => PROMPTS.map(({ name, title, description, arguments: args }) => ({
  name, title, description, arguments: args,
}));

/** The prompt with its arguments filled in, or null if it doesn't exist. */
export function getPrompt(name, args = {}) {
  const prompt = PROMPTS.find((p) => p.name === name);
  if (!prompt) return null;
  const clean = Object.fromEntries(Object.entries(args || {})
    .map(([k, v]) => [k, String(v ?? '').trim().slice(0, 120)]).filter(([, v]) => v));
  return {
    description: prompt.description,
    messages: [{ role: 'user', content: { type: 'text', text: prompt.text(clean) } }],
  };
}
