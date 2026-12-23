# Contributing to Afterhour

Bug reports, fixes, docs and ideas are welcome. For anything large, open an issue first so we can agree on the approach
before you spend time on it. By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

Report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## Make a change

1. Fork the repository, create a branch, and follow the local setup in the [README](README.md#local-development).
2. Make a focused change. Add or update tests when behaviour changes, and docs or `.env.example` when configuration does.
3. Run the same checks as CI:

   ```sh
   npm run format:check
   npm run lint
   npm run check
   npm test
   npm run build
   ```

4. Open a pull request against `main` that explains what changed and why.

Tests use an embedded Postgres, so you do not need a database, a Clerk account or any credentials.

## Sign off your commits (DCO)

Every commit needs a `Signed-off-by` line. It certifies the
[Developer Certificate of Origin 1.1](https://developercertificate.org/): that you wrote the change, or otherwise have the
right to submit it under the license that applies to it. Git adds the line for you:

```sh
git commit -s -m "Fix playlist ordering"
```

Use a name and email you are happy to have public. To sign off commits you already made on your branch, run
`git rebase --signoff main` and push again with `--force-with-lease`.

There is no contributor license agreement. Contributions are licensed under the terms of the files they change; see
[LICENSING.md](LICENSING.md). Only submit AI-assisted work that you have reviewed and can sign off.

## No secrets

Never commit credentials, tokens, private keys, connection strings, personal data, production logs or database exports,
and keep them out of issues and screenshots too. Use placeholders such as `example.com`. Keep local settings in `.env`,
which git ignores.

If you do push a secret, revoke or rotate it immediately, then tell us. Deleting it in a later commit is not enough,
because it stays in the history. You can check your branch with [gitleaks](https://github.com/gitleaks/gitleaks):

```sh
gitleaks git .
```
