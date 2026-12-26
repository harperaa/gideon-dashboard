# Security policy

## Reporting a vulnerability

Please don't describe a vulnerability in a public issue, pull request or discussion.

- If this repository's **Security** tab offers **Report a vulnerability**, use it.
- Otherwise, open an issue that only asks for a private contact, without any details of the problem.

Once you have a private channel, include the affected commit, the steps to reproduce the problem and its impact. Leave out real secrets, addresses and captured samples.

Fixes are made on `main`. Older commits aren't patched, so please check that the problem still exists there.

## Deploying safely

The dashboard can rewrite a honeypot's configuration and must never be reachable from the internet. Read the [security deployment guide](docs/SECURITY-DEPLOYMENT.md) before you run it. It ends with a checklist.
