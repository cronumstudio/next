/**
 * Whose a project is (suite-core ownership.js): what only
 * its owner may do with it, the same in Next as in every module. Whoever
 * accepted it to edit logs steps, branches, pauses it and closes branches,
 * but never destroys what isn't theirs: deleting a step someone else logged
 * (or one with no author, or one that takes its branch with it: the owner's
 * alone) and closing the project (on a plan with retention, a deletion put
 * off) answer 403 `not_yours` with the owner's name. Their own steps they
 * delete, as in Tasks and Projects (store.js deleteEntry). When the owner deletes a project they
 * shared, whoever had it is told (`tellGone`, kind `plan`).
 *
 * The suite's (suite.ownership), for store.js: in Next's words (the `texts` platform.js gives the
 * suite), with the suite's email, push and one brake on deletion notices as they are when a notice
 * goes. Without push, or a device that takes one, the email goes alone.
 */
import { suite } from './platform.js';

export const { ownership } = suite;
