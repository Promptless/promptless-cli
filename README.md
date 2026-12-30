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

The Promptless CLI. Set up Promptless for your repositories, look up who someone is across Slack, GitHub, Jira, and your other systems, and check prose for the tells of LLM-generated writing.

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

1. **Sign in.** Setup reuses the saved API key when it still works for the email and organization you asked for. Otherwise it asks for your email, prefilled from `git config user.email`, and Promptless emails an 8-digit code to it. Setup asks for the code and signs you in. Each code allows 5 tries, and 10 wrong codes in a row, across codes, lock the email out of sign-in codes for an hour. A new email gets a new account and organization. An account that administers several organizations picks one. An account with two-factor authentication or enterprise SSO signs in on the Promptless sign-in page instead, as `promptless login` does. A key in `PROMPTLESS_CLI_API_SECRET` overrides the key setup saves. When Promptless rejects that key, or it belongs to a different email or organization than the one you asked for, setup stops with `api_key_in_environment` before it sends a code. Unset the variable, then run setup again.
   If you administer one workspace, setup applies matching YC pricing automatically. If you administer several, choose one during terminal sign-in or use `--org`. If you used a different address, run `promptless setup --yc-code` and paste the promo code from your Promptless email at the hidden prompt. Apply the deal before finishing setup. Afterwards, we may need to review billing first. The deal makes the free trial 90 days when you add a card. Setup shows the date and the link, or a booking link when you need a larger plan.
2. **Connect GitHub.** When the organization has no GitHub App installation, setup opens the install page and checks every 3 seconds until the installation arrives, for up to 30 minutes. Choose "I can't connect right now" to stop; nothing is changed.
3. **Find your documentation.** Setup reads the `origin` remote of the current directory, asks Promptless which installed repository holds the docs, and preselects the best match.
4. **Choose source repositories.** Pick the repositories whose merged pull requests update the docs. The current directory's repository is preselected.
5. **Review.** Setup shows the resulting `promptless.yaml` and applies it only after you choose Apply. Setup then completes onboarding and shows any trial end date.
6. **First suggestion.** Setup offers to run Promptless on the last 7 days of merged pull requests in the source repositories. It starts the run and does not wait for it.

| Flag | Effect |
| --- | --- |
| `--email <address>` | Sign in with this email instead of asking. |
| `--code <digits>` | The 8-digit code from the sign-in email, instead of asking. Needs `--email`. |
| `--org <id>` | Run against this organization. An account that administers several organizations names one here instead of choosing from a list. |
| `--yc-code` | Read the single-use YC code from a hidden prompt or stdin. Keep it out of command arguments and chat. |
| `--skip-yc` | Continue without the deal. Applying after setup may require billing review. |
| `--org-name <name>` | Name the organization that setup creates for a new account. The default is the work-email domain (`dev@acme.com` gives `Acme`), else the owner in the git remote, else the part of the email before the `@`. |
| `--browser` | Sign in on the Promptless sign-in page instead of with an emailed code. Not with `--email` or `--code`. |
| `--docs-repo <owner/repo>` | Use this documentation repository instead of asking. |
| `--source-repo <owner/repo>` | Watch this repository instead of asking. Repeat the flag for several repositories. |
| `--trigger-on <event>` | The pull request events that update the docs: `opened`, `first_approval`, `merge`, or `updated`. Repeat the flag or separate events with commas. The default is `merge`. |
| `--backfill` | Run on the last 7 days of merged pull requests without asking. |
| `--no-browser` | Print links instead of opening them. |

**What setup writes.** Setup writes nothing to the current repository. Promptless adds one doc collection and one `github_pr` trigger with an explicit repository list to `promptless.yaml` in your organization's Promptless knowledge-base repository. The only local file setup writes is the API key in the `promptless login` config file.

**Running setup again.** Setup skips every step that is already done: a working saved key, an existing GitHub installation, an existing doc collection and pull request trigger, and completed onboarding. A second run on a finished organization changes nothing and prints the dashboard link. To watch more repositories, run it again with `--source-repo`.

**YC deals with an agent.** Use `--org` to select the workspace. With a different email, supply the promo code once on stdin with `--yc-code`. Keep the code out of chat and command arguments. Use `--skip-yc` to proceed without the deal. Applying after setup may require billing review.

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

### Look people up from your agents

`promptless people find` looks an account up in your Promptless people directory, which links each person's Slack, Jira, GitHub, GitLab, email, Linear, and Promptless dashboard accounts. Coding agents such as Claude Code and Codex, and your own scripts, can use it as the system of record for who is who. Install the CLI and sign in once on the machine the agent runs on, then look an account up:

```sh
npm i -g @promptless/cli
promptless login
promptless people find --system slack --id U0123ABCD --json
```

On a machine without a browser, set `PROMPTLESS_CLI_API_SECRET` to an API key instead of running `promptless login`.

```
promptless people find --system <system> --id <account> [--json]
```

| `--system` | `--id` |
|---|---|
| `slack` | A member id like `U0123ABCD`, or a `<@U0123ABCD>` mention |
| `jira` | An Atlassian account id |
| `github` | A GitHub login |
| `gitlab` | A GitLab username |
| `email` | An email address |
| `dashboard` | A Promptless dashboard user id like `user_2abc…` |
| `linear` | A Linear user id |
| `name` | A full name, like `"Ada Lovelace"` |

The default output shows each matching person's name and person id, then one line per linked account with its system, id, how the system shows it, and whether it is unconfirmed or inactive:

```
$ promptless people find --system slack --id U0123ABCD
Ada Lovelace (7c1f0e9a-2b3d-4e5f-8a9b-0c1d2e3f4a5b)
  slack   U0123ABCD (ada)
  github  ada-l
  jira    5b10ac8d82e05b22cc7d4ef5 (Ada Lovelace) [unconfirmed]
  email   ada@example.com [inactive]
```

`--json` prints `{"matches": [person, ...]}`. Each person has `person_id`, `display_name`, and `accounts`; each account has `system`, `id`, `shown_as`, `confirmed`, and `active`. `matches` is empty when nobody in the directory has the account.

Exit codes: `0` at least one person has the account, `1` nobody has it or the lookup failed, `2` usage error.

### Give other tools a credential

`promptless auth token` prints one JSON object with the API key the CLI uses, the API's base URL, the organization, and when the token expires (`null`: it lasts as long as your sign-in). Tools that work with Promptless call it instead of reading the stored key, so signing in once with `promptless login`, or setting `PROMPTLESS_CLI_API_SECRET` in CI, signs every tool in:

```sh
promptless auth token
{"token":"sk-pl-...","api_base_url":"https://api.gopromptless.ai","org_id":"org_...","expires_at":null}
```

It checks the key with Promptless first. Without a credential it exits `1` with one `promptless-error:` JSON line on stderr, whose `code` is `not_logged_in`, `auth_failed`, `network_error`, or `api_error`.

### Read, propose, revise, and check terms with promptless-terms

`promptless-terms` reads your organization's term base, proposes entries for people to review on the Promptless dashboard, revises entries, checks your docs against its approved entries, and writes them into your Vale setup. A proposal only adds to an entry that is still proposed. A revision sets the fields you name, so it is how you remove a label or a source. It never approves or deletes an entry. It revises an approved entry only with an organization admin's own API key, such as the one `promptless login` saves when an admin signs in. An organization-level key revises proposed entries only. It gets its credential from `promptless auth token`, so sign in once with `promptless login`.

```sh
promptless-terms list --status proposed
promptless-terms list --label login            # the entry that holds "login" as any of its labels
cat terms.csv | promptless-terms propose --dry-run
echo '{"sources": []}' | promptless-terms revise api-key   # set fields on an entry
promptless-terms undo <write-id>               # reverse a proposal write or a revision
```

`promptless-terms lint` checks the docs a branch changes against the approved entries, the way Promptless's agents check the docs they write. Try it in your docs repository on a branch, before you open a pull request:

```sh
npm i -g @promptless/cli
promptless login
promptless-terms lint --base main
```

It reports each place the branch's added or changed lines use a term to avoid, a banned term, a term cased differently from its entry, or an acronym not spelled out on first use, then says what it checked and what to do next. `--all-lines` reports every line of the changed files, and `promptless-terms lint <file>...` checks the files you name. It applies the entries for every collection and those limited to the collection the `origin` remote names, such as `acme/docs`; `--collection` names another. It exits `3` when it finds an error-level alert.

lint renders the approved entries into a Vale style named `Terms` with [manni](https://github.com/hawkeyexl/manni), and checks the files with [Vale](https://vale.sh). It checks each file with the Vale config `vale` uses for it. Vale looks for its config only from the directory you run it in, up to the top of the repository, and never per file, so when lint finds a config from the working directory, it checks every file with that config, as `vale .` run from there does. In a repository with `.vale.ini` and `docs/.vale.ini`, lint run from the top checks `docs/` with `.vale.ini`, as a CI job that runs `vale` from the top does, though `vale` run from `docs/` uses `docs/.vale.ini`; run lint from where you, or CI, run `vale`. Only when there is no config from the working directory does lint check each file with its nearest config, the one `vale` finds when you run it from the file's directory, so in a repository with configs only in folders, such as `docs/.vale.ini` and `site/.vale.ini`, each file is checked with its own. What lint does with a config depends on it:

- **No Vale config:** Vale applies the `Terms` style alone, in a temporary directory. lint writes nothing into your repository.
- **A Vale config with the `Terms` style `vale-sync` writes:** lint runs Vale with your config and reports the `Terms` alerts, so your formats, globs, ignored files, and `Terms` levels such as `Terms.Deprecated = error` apply. When that style differs from the term base, lint checks with the current entries and says so. When your vocabulary's `accept.txt` holds a term to avoid, which Vale then never reports, lint says so too.
- **A Vale config without the `Terms` style:** Vale applies the `Terms` style alone, and lint suggests `vale-sync`.
- **Your own style named `Terms`:** Vale applies the `Terms` style alone, and lint says why.

Run `promptless-terms vale-sync` to preview the changes. It leaves your files untouched, including when you run it on a terminal. Use `--execute` to write the generated rules and add `Terms` to the sections of your Vale config that name styles. Use `--check` in CI to exit with code 3 when the style is out of date. Scripts can still use `--dry-run` to preview and `--yes` to apply.

The preview compares your own substitution rules and vocabularies with the term base, and blocks execution while one of your rules demands the opposite of an entry, unless you pass `--allow-conflicts`. It never edits your rules, your vocabularies, or `.gitignore`.

You can preview even if your team owns a style named `Terms`. The plan distinguishes new word pairs from pairs someone deleted and shows who deleted them and when. A sync records entries and per-file hashes in `.promptless-terms.json` so later plans show which entries changed. Sync preserves extra files and refuses to overwrite edited rules. It writes only inside the repository, so `--execute` refuses a StylesPath outside it, and a Vale config that links to a file outside it, directly, through a chain of links, or through a linked directory. The preview, `--dry-run`, and `--check` report those as `styles_path_outside_repo` and `config_outside_repo` warnings, mark the plan `blocked`, and still compare the config with the term base; they read nothing in a styles folder outside the repository, so they compare without its rules and vocabularies. Edit a Vale config outside the repository yourself. When several paths in the repository read one Vale config, such as `.vale.ini` and a link to it at `docs/.vale.ini`, Vale resolves its StylesPath from each path's directory, so `--execute` writes only when that StylesPath leads every one of them to the same styles folder, and otherwise refuses with `shared_config_styles_path`, which a preview reports as a warning.

Commit generated rules to use `vale` without credentials and run `vale-sync --check` in CI to catch stale entries. Promptless agents and scans replace verified generated rules with a fresh render. If you keep generated rules out of Git, generate them before running Vale in CI.

```yaml
- run: npm install --global @promptless/cli
- run: promptless-terms vale-sync --execute
  env:
    PROMPTLESS_CLI_API_SECRET: ${{ secrets.PROMPTLESS_CLI_API_SECRET }}
- run: vale docs
```

Promptless's agents already apply your repository's own Vale config and styles in the pull requests they open there. To add your word pairs to the term base, propose them with `promptless-terms propose`.

lint and vale-sync look for Vale and manni only once a run needs them, so a run that stops early, such as lint on a branch with no changed docs files, installs neither. They use `vale` on `PATH` when it is version 3.23.0 or later, and otherwise download Vale 3.23.0 on first use into `~/.cache/promptless/vale` and check its SHA-256. They use `manni` on `PATH` when it is version 4.34.0 or later, and otherwise install manni 4.34.0 with npm on first use into `~/.cache/promptless/manni`, from a lockfile in this package that pins every dependency's hash. `PROMPTLESS_VALE` and `PROMPTLESS_MANNI` name other binaries.

Each command prints a table on a terminal and one JSON object per line otherwise. `--format table|json|csv|tsv` chooses. A failure prints one `promptless-error:` JSON line on stderr and exits `1`, or `2` for a usage error. For scripts and coding agents, lint and vale-sync also print a `promptless-warning:` JSON line on stderr for each condition that changed how they ran, with a `code`, a `message`, and `next`, a command to run that writes nothing; lint ends stderr with a `promptless-summary:` JSON line that says what it checked. Its `configs` list has one `{config, mode, terms, files}` for each Vale config lint used, which is the config from the working directory alone when there is one, and one with `config` null for the files under none; with several, the top-level `mode` and `terms` are `mixed` unless every config shares a value, and `config` is null.

`promptless-terms` runs on [nushell](https://www.nushell.sh). It uses `nu` on `PATH` when it is version 0.115.0 or later. Otherwise it downloads nushell 0.115.0 on first use into `~/.cache/promptless/nu` and checks it against the SHA-256 the nushell release publishes. `PROMPTLESS_NU` names another nushell binary. In nushell, `use` the module that `promptless-terms module-path` prints, and every subcommand takes and returns tables:

```nu
use /path/to/promptless-terms.nu
promptless-terms list --status proposed | where open_question != null
open terms.csv | promptless-terms propose --dry-run | where outcome == skipped
promptless-terms lint --base main | where severity == error
promptless-terms vale-sync --dry-run | get conflicts
```

### Correct the people directory with who-is-who

`who-is-who` looks people up in your Promptless people directory and corrects it. It is the program Promptless's own agents run in their sessions, so your coding agents work with the directory the same way. It gets its credential from `promptless auth token`, so sign in once with `promptless login`.

```sh
who-is-who find --system github --id @trivera     # the person behind an account, by handle
who-is-who duplicates                              # people who may be one human, strongest lead first
who-is-who merge --person <handle> --into <handle> \
  --evidence-url <url> --reason "Same email in the Jira and Slack profiles."
who-is-who log --this-session                      # the changes you made or undid
who-is-who undo --change <handle>
```

| Subcommand | What it does |
| --- | --- |
| `find`, `get` | Show a person and every account the directory links to them |
| `duplicates` | List people who may be one human. A lead is something to research, not a finding |
| `link`, `unlink` | Give an account to a person, or take it from one |
| `merge`, `split`, `not-same` | Join two records of one human, separate a merged record, or mark two people as different |
| `log` | List logged changes, newest first |
| `undo`, `redo` | Reverse a logged change |

A change applies at once. Nobody approves it first. Each change takes `--evidence-url`, the page that settles it, and `--reason`, and is logged with both. What your key can do depends on the key:

| Key | What it can do |
| --- | --- |
| Organization-level key | Change the directory within an agent's limits. It cannot merge two people someone marked as different, and it leaves a person's change in the dashboard to that person or an admin |
| An organization admin's own key, such as the one `promptless login` saves for an admin | What that admin can do on the dashboard's People page |
| Any other person's key | Read the directory. A change answers `forbidden` |

Output is JSON on stdout. A failure is one `promptless-error:` JSON line on stderr and exit code `1`, and a usage error is exit code `2`. Run `who-is-who <subcommand> --help` for the options of each subcommand.

## Managed documentation commands

These executables use the local managed session's bearer token. The API checks the caller's role
on each request. Run any executable with `--help` offline to list commands and flags.
Use `--schema` in a session for the JSON fields accepted by `--input-json @file.json`
and `--input-json -`. Output defaults to JSON. Add `--text` for readable output.
Save warnings go to stderr.

| Executable | Commands |
| --- | --- |
| `legacy-doc-suggestions` (alias `doc-suggestions`) | Suggestions, discussions and PR body checks |
| `legacy-doc-citations` | `list`, `add`, `withdraw` and `comments list\|update\|delete` |
| `legacy-doc-triggers` | `history`, `set-status` and `fulfill-reply` |
| `legacy-doc-notifications` | `slack send`, `slack upload`, `teams send`, `jira comment` and `email send` |

`doc-suggestions citations list` and `legacy-doc-citations list` call the same endpoint.
For suggestions, the available operations depend on the session.

- In Promptless for Docs, Workers use `create` and `update` and can ask the runtime to open a PR.
  Dispatch handles `close` and `merge`.
- In Gen7, Workers use `record` after pushing a branch or opening a PR or MR.
  The last teammate to record it takes responsibility for upkeep.
  `set-labels` replaces a suggestion's labels, even after it closes, and selects it the same way as `get`.

In either environment, use `--suggestion-id ID` or `--repo OWNER/NAME --branch NAME`
with `get`, `threads list`, `comments post` and `threads set-resolved`.

## Release writer sessions

`promptless-comms` runs inside a managed release writer session. It uses the local session credential and has no customer delivery or approval command.

- `promptless-comms releases list` shows deployment coverage. Pass both `--window-start` and `--window-end` to read the changes in an interval.
- `promptless-comms releases append --schema` prints the server's batch schema. Append one deployment and its changes with `--input-json @batch.json` or `--input-json -` for stdin.
- `promptless-comms list`, `get`, `suggest`, and `update` read and prepare customer drafts for internal review. Use `--help` on each command for its flags. Omitting `--images` on update keeps existing images. Passing `--images '[]'` removes them.

## Releasing

1. Merge a pull request that bumps the version in `package.json` and `package-lock.json`. The [release workflow](.github/workflows/release.yml) checks the version against npm, runs the tests and build, and runs `npm stage publish` with provenance. It creates a draft GitHub release targeting the same commit. Pushes that keep the version unchanged leave the staged package alone.
2. As an npm maintainer, review the [staged package](https://docs.npmjs.com/staged-publishing/) on npmjs.com and approve it with 2FA. With Node 22.14+ and npm 11.15+ you can also use `npm stage list @promptless/cli`, `npm stage view <stage-id>`, and `npm stage approve <stage-id>`.
3. Verify that `npm view @promptless/cli@<version> version bin` shows the approved version and its executables. Publish the matching draft in [GitHub Releases](https://github.com/Promptless/promptless-cli/releases) to create the tag. If you reject the package, discard the draft.

The npm trusted publisher is GitHub Actions for `Promptless/promptless-cli`, workflow `release.yml`, with no environment. Leave both direct publishing and dist-tag management unchecked. The workflow authenticates through OIDC.

## License

[MPL-2.0](./LICENSE)
