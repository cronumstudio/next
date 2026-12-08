# Third-party notices

Next's own code is licensed under the GNU Affero General Public License v3.0 only (see
[LICENSE](LICENSE)). This file lists the third-party material included in this repository, with
the notices its licence asks for.

## Feather icons

- **What**: the shapes of two icons, `git-branch` and `flag`, written as SVG path data in
  `public/js/dialogs.js` (`GLYPHS`): the "open a branch" and "finish the project" choices of a
  step's card.
- **Source**: [Feather](https://github.com/feathericons/feather); the shapes match version 4.29.2.
- **Licence**: MIT.

```text
The MIT License (MIT)

Copyright (c) 2013-2023 Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Not part of this repository

- `server/suite/` is a git submodule: [suite-core](https://github.com/cronumstudio/suite-core),
  with its own licence and notices. The fonts and the icon set the interface loads from
  `/suite/…` come from there.
- The emoji a project can take as its icon are Unicode characters drawn by the device's own
  fonts; no emoji images or fonts are included.
- Next has no npm dependencies.

## Trademarks

Third-party product names and marks mentioned in this repository (for example Claude, ChatGPT,
WorkOS, Authentik, Keycloak or Google Authenticator) belong to their respective owners. Their
mention describes compatibility and implies no endorsement. The Cronum names and logos are
Cronum Studio's: see the
[trademark policy](https://github.com/cronumstudio/.github/blob/main/TRADEMARKS.md).
