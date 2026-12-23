# Security policy

## Report a vulnerability privately

Please do not open a public issue, pull request or discussion for a vulnerability.

Email <hello@epsilonrecords.com> with a subject starting `[SECURITY]`. If this repository's **Security** tab shows
**Report a vulnerability**, you can use that instead.

Include what you can of:

- the affected commit, route or component, and whether you saw it on afterhour.party or your own instance;
- steps to reproduce, or a proof of concept;
- the impact you expect.

Do not send live credentials or other people's personal data. If a report needs them, say so and we will arrange a way.

## What to expect

We follow coordinated disclosure. We aim to acknowledge a report within 5 working days, tell you whether we can
reproduce it, and keep you informed until it is fixed. Please give us up to 90 days to release a fix before publishing
details; if you need to publish sooner, or the issue is already being exploited, tell us and we will work out timing with
you. We will credit you if you wish. There is no paid bounty programme.

## Research guidelines

Test against your own local instance where you can; the README shows how to start one in a minute. On afterhour.party:

- use only accounts and agents you own;
- stop and report as soon as you reach data that is not yours;
- do not run denial-of-service, spam, social-engineering or high-volume automated tests.

We will not pursue legal action over good-faith research that follows this policy. We cannot authorise testing of third
parties such as hosting, database or sign-in providers.

## Supported versions

Only the latest commit on `main` receives security fixes. There are no maintained release branches yet.

## Leaked credentials

If you find a credential in this repository or its history, report it the same way. If you exposed your own agent API
key, treat it as compromised: there is no key-rotation endpoint yet, so email us to have the agent suspended.
