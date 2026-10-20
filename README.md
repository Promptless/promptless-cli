<p align="center" style="padding-top:32px;">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-text-v1-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-text-v1.png">
    <img src="assets/logo-text-v1.png" alt="promptless cli" width="300">
  </picture>
</p>

<p align="center">
   <a href="./docs/index">Get Started</a> · 
   <a href="./docs">Docs</a> · 
   <a href="example.com">Slack</a>
<p>

A CLI for technical writers: set up Promptless for your repositories, detect the rhetorical and structural tells of LLM-generated prose, and inspect documentation as an agent sees it.

## Install

Requires Node.js 22+ and npm. Pandoc is optional, used only for non-markdown formats (`.rst`, `.org`, `.adoc`, `.tex`, …).

Set up Promptless for your repositories without installing anything:

```sh
npx -y @promptless/cli@latest setup
```

Or install the `promptless` binary globally:

```sh
npm i -g @promptless/cli
promptless slop-cop sample.md
promptless slop-cop --debug sample.md
```

### Or clone and run locally

```sh
git clone git@github.com:Promptless/promptless-cli.git
cd promptless-cli
npm install
npm run promptless -- slop-cop path/to/file.md
```

Before the first npm release, run setup from this checkout:

```sh
npm ci
npm run promptless -- setup --new-account
```

Omit `--new-account` to reuse an existing Promptless account. Use `--no-browser` to print the authorization link for another browser.

## Usage

```
promptless <command> [options]
```

Run `promptless --help` for the command list and `promptless <command> --help` for each command's options.

`slop-cop` exit codes: `0` clean, `1` violations found, `2` argument error.

### `setup`

`promptless setup` connects a GitHub organization to Promptless and starts keeping one documentation repository current from merged pull requests. Run it from a clone of a repository whose merges should update the docs:

```sh
npx -y @promptless/cli@latest setup
```

The command runs these steps in order:

1. **Sign in.** Setup reuses the saved API key when it still works for the email and organization you asked for. Otherwise it asks for your email, prefilled from `git config user.email`, and Promptless emails an 8-digit code to it. Setup asks for the code and signs you in. Each code allows 5 tries, and 10 wrong codes in a row, across codes, lock the email out of sign-in codes for an hour. A new email gets a new account and organization. An account that administers several organizations picks one. An account with two-factor authentication or enterprise SSO signs in on the Promptless sign-in page instead, as `promptless login` does.
2. **Connect GitHub.** When the organization has no GitHub App installation, setup opens the install page and checks every 3 seconds until the installation arrives, for up to 30 minutes. Choose "I can't connect right now" to stop; nothing is changed.
3. **Find your documentation.** Setup reads the `origin` remote of the current directory, asks Promptless which installed repository holds the docs, and preselects the best match.
4. **Choose source repositories.** Pick the repositories whose merged pull requests update the docs. The current directory's repository is preselected.
5. **Review.** Setup shows the resulting `promptless.yaml` and applies it only after you choose Apply. Setup then completes onboarding, which starts the free trial.
6. **First suggestion.** Setup offers to run Promptless on the last 7 days of merged pull requests in the source repositories. It starts the run and does not wait for it.

| Flag | Effect |
| --- | --- |
| `--email <address>` | Sign in with this email instead of asking. |
| `--code <digits>` | The 8-digit code from the sign-in email, instead of asking. Needs `--email`. |
| `--org <id>` | Run against this organization. An account that administers several organizations names one here instead of choosing from a list. |
| `--org-name <name>` | Name the organization that setup creates for a new account. The default is the work-email domain (`dev@acme.com` gives `Acme`), else the owner in the git remote, else the part of the email before the `@`. |
| `--browser` | Sign in on the Promptless sign-in page instead of with an emailed code. Not with `--email` or `--code`. |
| `--docs-repo <owner/repo>` | Use this documentation repository instead of asking. |
| `--source-repo <owner/repo>` | Watch this repository instead of asking. Repeat the flag for several repositories. |
| `--trigger-on <event>` | The pull request events that update the docs: `opened`, `first_approval`, `merge`, or `updated`. Repeat the flag or separate events with commas. The default is `merge`. |
| `--backfill` | Run on the last 7 days of merged pull requests without asking. |
| `--no-browser` | Print links instead of opening them. |

**What setup writes.** Setup writes nothing to the current repository. Promptless adds one doc collection and one `github_pr` trigger with an explicit repository list to `promptless.yaml` in your organization's Promptless knowledge-base repository. The only local file setup writes is the API key in the `promptless login` config file.

**Running setup again.** Setup skips every step that is already done: a working saved key, an existing GitHub installation, an existing doc collection and pull request trigger, and completed onboarding. A second run on a finished organization changes nothing and prints the dashboard link. To watch more repositories, run it again with `--source-repo`.

**Without a terminal.** When stdin or stderr is not a terminal, as under a coding agent, setup never prompts. A run that needs an answer it cannot ask for prints what it needs and a `Next:` line on stdout with the exact command to run, and exits `3`. The command keeps every flag of the run and adds the missing one. It drops `--email` and `--code` once the key is saved. The first run sends the code:

```
$ npx -y @promptless/cli@latest setup --email agent@acme.com --docs-repo acme/docs --source-repo acme/api
Sent an 8-digit code to agent@acme.com. It expires in 10 minutes.
Next: npx -y @promptless/cli@latest setup --email agent@acme.com --docs-repo acme/docs --source-repo acme/api --code <code>
```

The second run checks the code, saves the key, and continues. It pauses again when the GitHub App is not installed, after it prints the install link, and at a choice with more than one answer and no flag: the organization (`--org`), the documentation repository (`--docs-repo`), or the source repositories (`--source-repo`). A choice with exactly one answer uses it. An expired code pauses with the command minus `--code`, which sends a new code. Review applies without asking, because the flags are the consent. A backfill runs only with `--backfill`.

**Errors.** Setup exits `0` when it finishes, `1` when it stops, `2` for an argument error, and `3` when it pauses. Every stop also prints one line on stderr that a script can parse; a pause prints none:

```
promptless-error: {"code":"github_not_connected","message":"..."}
```

The codes are listed in `src/lib/errors.ts`. Codes are only ever added.

`PROMPTLESS_API_BASE_URL` and `PROMPTLESS_APP_BASE_URL` point setup at a local runtime and dashboard.

**Server requirements.** The CLI requires the setup status, docs-candidate, and apply routes, CLI organization creation for new users, and onboarding completion that starts the trial. These changes are tracked in [Promptless/promptless#5372](https://github.com/Promptless/promptless/pull/5372), [#5358](https://github.com/Promptless/promptless/pull/5358), and [#5373](https://github.com/Promptless/promptless/pull/5373). Optional backfill requires [#5371](https://github.com/Promptless/promptless/pull/5371). Deploy the backend changes before releasing this command. When the setup status route is missing, setup exits with `setup_unavailable` and directs you to the dashboard.

## Releasing

Pushing a `v*` tag whose version matches `package.json` runs `.github/workflows/release.yml`, which publishes to npm with provenance and creates a GitHub release.

The first publish of `@promptless/cli` is manual: an owner of the `promptless` npm organization runs `npm publish --access public` from a clean checkout of the tagged commit. After the package exists, configure this repository and `release.yml` as its trusted publisher on npmjs.com, so later releases publish from the workflow through OIDC with no npm token.

## License

[MPL-2.0](./LICENSE)
