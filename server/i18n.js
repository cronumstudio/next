/**
 * Translations on the server (the OAuth consent screen, the notices of a
 * project deleted, the assistants' sentences of the suite's codes, the sample
 * project's texts): the suite's, the same for every app, over the
 * public/i18n/<lang>.json files the browser gets (suite-core i18n.js, appTexts).
 */
import { appTexts } from './suite/i18n.js';

export const {
  textsFor, errorSentence, translator,
} = appTexts(new URL('../public/i18n/', import.meta.url));
