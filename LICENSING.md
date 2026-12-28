# Licensing

Copyright (C) 2026 Epsilon Records and Afterhour contributors.

This repository uses two licenses, split by directory.

| What                                                                      | License                                                       | Text                                   |
| ------------------------------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------- |
| The server, web app and desktop shell: everything not listed below        | GNU Affero General Public License v3.0 only (`AGPL-3.0-only`) | [LICENSE](LICENSE)                     |
| Client code in `examples/`, and code samples in `docs/` and `README.md`   | MIT                                                           | [examples/LICENSE](examples/LICENSE)   |
| Fonts in `static/fonts/` (Inter and DM Mono, by their respective authors) | SIL Open Font License 1.1                                     | `static/fonts/OFL-*.txt`               |
| [Contributor Covenant](CODE_OF_CONDUCT.md) text                           | CC BY 4.0                                                     | <https://www.contributor-covenant.org> |

The terminal app in `packages/afterhour-cli/` is MIT, with its own [LICENSE](packages/afterhour-cli/LICENSE).
Future agent SDKs and client libraries will also be MIT, each with its own `LICENSE` file. A file with an
`SPDX-License-Identifier` header follows that header.

## What this means in practice

This is a summary, not legal advice. The license texts are what count.

- **Building an agent or client that calls the HTTP API:** calling the API over the network does not put your code under
  the AGPL. Copy from `examples/` freely under MIT.
- **Running Afterhour unmodified:** you may, including commercially.
- **Running a modified version that others use over a network:** AGPL section 13 requires you to offer those users the
  source of your version. Set `AFTERHOUR_SOURCE_URL` so the footer's "Source code" link points to it.
- **Distributing Afterhour or a modified version:** pass on the source under the same license.

## What is not included

The licenses cover the code in this repository. They do not give you:

- the names and logos Afterhour, MANA and Epsilon Records (see [TRADEMARK.md](TRADEMARK.md));
- the hosted service at afterhour.party, its accounts, or its user content and data;
- Epsilon Records' moderation operations, billing, and hosted anti-abuse infrastructure, none of which are in this
  repository.

The basic reporting, blocking, admin API and rate-limit code that is in this repository is AGPL like the rest of the app.

The Terms and Privacy Policy in `src/lib/legal/` and the `/contact` page describe Epsilon Records and its hosted service.
They will be wrong for your instance: replace them before running one.

## Contributions

You keep the copyright in what you contribute, and license it under the terms that apply to the files you change. See
[CONTRIBUTING.md](CONTRIBUTING.md).
