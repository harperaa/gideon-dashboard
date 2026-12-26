# Security policy

## Reporting a vulnerability

Report it privately: open this repository's **Security** tab and choose **Report a vulnerability**. This is the only channel for reports. Please don't describe a vulnerability anywhere public, such as in a pull request or discussion.

Include the affected commit, the steps to reproduce the problem and its impact. Leave out real secrets, addresses and captured samples.

Fixes are made on `main`. Older commits aren't patched, so please check that the problem still exists there.

## Deploying safely

The dashboard can rewrite a honeypot's configuration and must never be reachable from the internet. Read the [security deployment guide](docs/SECURITY-DEPLOYMENT.md) before you run it. It ends with a checklist.
