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

## Usage

```
promptless <command> [options]
```

Run `promptless --help` for the command list and `promptless <command> --help` for each command's options.

`slop-cop` exit codes: `0` clean, `1` violations found, `2` argument error.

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

`promptless-terms` reads your organization's term base, proposes entries for people to review on the Promptless dashboard, revises entries that are still proposed, checks your docs against its approved entries, and writes them into your Vale setup. A proposal only adds to an entry. A revision sets the fields you name, so it is how you remove a label or a source. It never approves, deletes, or changes an approved entry. It gets its credential from `promptless auth token`, so sign in once with `promptless login`.

```sh
promptless-terms list --status proposed
promptless-terms list --label login            # the entry that holds "login" as any of its labels
cat terms.csv | promptless-terms propose --dry-run
echo '{"sources": []}' | promptless-terms revise api-key   # set fields on a proposed entry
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

## Releasing

To release, merge a pull request that raises `version` in `package.json`. On every push to `main`, `.github/workflows/release.yml` checks whether that version is on npm. If it is not, the workflow runs the checks, publishes to npm with provenance, tags the commit `v<version>`, and creates a GitHub release. Pushes that leave the version unchanged publish nothing.

The first publish of `@promptless/cli` is manual: an owner of the `promptless` npm organization runs `npm publish --access public` from a clean checkout of `main` and tags that commit `v<version>`. After the package exists, configure this repository and `release.yml` as its trusted publisher on npmjs.com, so later releases publish from the workflow through OIDC with no npm token.

## License

[MPL-2.0](./LICENSE)
