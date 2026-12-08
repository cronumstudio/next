/**
 * Next on its own page (index.html): the whole document is its, and so is what goes around the
 * app there, which a window of Cronum Work's one-document shell leaves to the shell: the service
 * worker, the address after an update, and the frame fitted above a phone's keyboard. Then
 * Next is drawn into the page's body (main.js, mount()).
 */
import { mount } from './main.js';
import { place } from './place.js';
import { tidyAddress } from '../suite/update.js';
import { registerWorker } from '../suite/worker.js';
import { fitToKeyboard } from '../suite/keyboard.js';

// The `fresh` an update left in the address goes before anything reads it.
tidyAddress();
// On a phone the keyboard covers the lower part of the screen and the browser slides the whole
// view up to keep the field in sight: a sheet's title slid out and its buttons stayed under the
// keyboard. The kit fits the frame and the sheets to the part it leaves (keyboard.js).
fitToKeyboard();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    // /sw.js at the app's base; in Cronum Work, the host's one worker at / (suite-core worker.js).
    registerWorker();
  });
}

mount(document.body, null);

// Opened again from the start menu or the taskbar with the app already open: the manifest's
// `launch_handler` brings this window to the front instead of opening another one, as in Tasks. A
// launch that names a place (`#/p/12`) goes there; the first one is the start's, which reads it itself.
window.launchQueue?.setConsumer((params) => {
  let hash = '';
  try { hash = new URL(params?.targetURL).hash; } catch { /* no address: nothing to open */ }
  if (hash && hash !== place.hash) place.open(hash);
});
