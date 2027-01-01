// The help promptless-terms prints. scripts/export-reference.ts publishes it as the
// promptless-terms reference on promptless.ai, so each text reads on its own.

const OUTPUT = `output:
  A table on a terminal, and one JSON object per line otherwise, for scripts and agents.
  --format table|json|csv|tsv chooses. In csv and tsv, a list or record cell is written as JSON.`

const FAILURES = `exit codes:
  0   done
  1   failed: a \`promptless-error:\` JSON line on stderr gives the reason in "code", such as
        promptless_cli_missing   the promptless CLI isn't on PATH: run \`npm install -g @promptless/cli\`
        not_logged_in            run \`promptless login\`, or set PROMPTLESS_CLI_API_SECRET
        auth_failed              Promptless doesn't accept your API key: run \`promptless login\` again
        network_error            Promptless can't be reached
        nu_unavailable           no nushell to run with: install nushell 0.115.0 or later, or set PROMPTLESS_NU
      or the error code the Promptless API answered with, such as term_not_found
  2   usage error`

export const TERMS_HELP = `promptless-terms — read, propose, and revise terms in your Promptless term base, and check your docs against it

Your organization's term base lists the terms your docs use, the terms to avoid, and who decides
each one. Promptless's agents apply its approved entries. promptless-terms reads it, proposes
entries, revises entries, checks your changes against the approved ones, and writes them into
your Vale setup, for you, your scripts, and your coding agents. People review proposed entries
and approve them on the Promptless dashboard. promptless-terms never approves or deletes an
entry. It revises an approved entry only with an organization admin's own API key, such as
the one \`promptless login\` saves when an admin signs in.

promptless-terms gets its credential from \`promptless auth token\`, so sign in once with
\`promptless login\`, or set PROMPTLESS_CLI_API_SECRET in CI. It runs on nushell: it uses \`nu\` on
PATH when it is version 0.115.0 or later, and otherwise downloads nushell 0.115.0 on first use
into ~/.cache/promptless/nu and checks its SHA-256. PROMPTLESS_NU names another nushell binary.

usage:
  promptless-terms <subcommand> [options]

subcommands:
  list          List the entries that pass your filters
  get           Show one entry
  history       Show who changed an entry, when, and how
  propose       Propose entries from JSON, CSV, or TSV on stdin
  revise        Change one entry from a JSON object on stdin
  undo          Reverse a proposal write or a revision
  lint          Check your branch's changes against the approved entries
  vale-sync     Preview Vale changes or apply them with --execute
  module-path   Print the path of the nushell module, to \`use\` in nushell

run \`promptless-terms <subcommand> --help\` for subcommand-specific options.

Start with \`promptless-terms lint --base main\` on a docs branch to see what the term base
catches. To keep checking, \`promptless-terms vale-sync --execute\` adds the term base to your Vale setup,
so \`vale\` checks terms in your editor and in CI.

in nushell:
  Import the module from the path \`promptless-terms module-path\` prints, and each subcommand
  takes and returns tables:

    use /path/to/promptless-terms.nu
    promptless-terms list --status proposed | where open_question != null
    open terms.csv | promptless-terms propose --dry-run | where outcome == skipped
    {sources: []} | promptless-terms revise api-key
    promptless-terms lint --base main | where severity == error
    promptless-terms vale-sync --dry-run | get conflicts
`

export const LIST_HELP = `promptless-terms list — list the entries of your term base that pass your filters

Reads every entry that passes the filters, ordered by label, ignoring case.

usage:
  promptless-terms list [options]

options:
  --status proposed|approved   Keep only proposed or only approved entries
  --label <text>               Keep the entries that hold this text as their label, an alternate
                               label, or a rejected label, ignoring case. Use it to look a term up.
  --search <text>              Keep the entries whose labels, definition, abstract, term ID, owner,
                               or open question contain this text, ignoring case
  --needs-decision             Keep only entries with an open question
  --format table|json|csv|tsv  Output format
  -h, --help                   Show this help

Each entry has term_id, language, label, definition, abstract, alt_labels (other terms writers
may also use), hidden_labels (terms to avoid), broader, narrower, related_terms, see,
scope_note, review_status, owner, open_question, rank, sources, products (the products the entry
applies to; empty means every product), created_at, and updated_at.

${OUTPUT}

${FAILURES}
`

export const GET_HELP = `promptless-terms get — show one entry of your term base

usage:
  promptless-terms get <term-id> [options]

arguments:
  <term-id>   The entry's term ID, as term_id in \`promptless-terms list\`. To find an entry by
              any of its labels, use \`promptless-terms list --label <text>\`.

options:
  --format table|json|csv|tsv  Output format
  -h, --help                   Show this help

${OUTPUT}

${FAILURES}
`

export const HISTORY_HELP = `promptless-terms history — show who changed an entry, when, and how

Lists the entry's changes, newest first. A deleted entry keeps its history.

usage:
  promptless-terms history <term-id> [options]

arguments:
  <term-id>   The entry's term ID

options:
  --format table|json|csv|tsv  Output format
  -h, --help                   Show this help

Each change has term_id, action (create, update, delete, or import), actor_kind (user,
api_key, or agent_session), actor_id (the user ID, the API key ID, or the agent session's
handle), changed_at, and changes, which maps each field the change set to {"from", "to"}.

${OUTPUT}

${FAILURES}
`

export const PROPOSE_HELP = `promptless-terms propose — propose entries for your term base

Reads proposals on stdin and writes them as proposed entries. A proposal matches an entry by
term_id, else by label, ignoring case. A proposal that matches no entry adds a proposed entry.
One that matches a proposed entry changes its label and texts, and adds the labels, broader and
related terms, and sources the entry lacks. It removes nothing: to remove one of those, or to
clear a text, use \`promptless-terms revise\`. One that matches an approved entry is skipped,
with that entry's term_id, whoever you are signed in as: a proposal only adds to entries people
still review, and an organization admin changes an approved entry with \`promptless-terms
revise\` or on the Promptless dashboard. A skipped proposal writes nothing, and the others
still write.

usage:
  promptless-terms propose [options] < proposals
  promptless-terms propose --from-vale [--config <path>] [--collection <repo>] [--dry-run]

input:
  A JSON array of proposals, or a CSV or TSV table with the columns the dashboard's term import
  reads: Term, Concept, Language, Definition, Alternate labels, Rejected labels, Scope note,
  Owner, Needs decision, Rank, Broader terms, Related terms, Sources, Products, Collections,
  Allowed phrases, and Banned.
  Collections names the doc collections the entry is limited to: leave it empty for all of them.
  Allowed phrases lists phrases in which one of the entry's labels is correct, each with another
  word, such as SAML token for a rejected token. Both take one item per line, or a comma-separated
  list. Banned is yes when the entry has no term to use instead: every label in it is one to
  avoid. Only a table sets these three.
  A JSON proposal has label and, optionally, term_id, language, definition, alt_labels,
  hidden_labels, scope_note, owner, open_question, rank, broader and related_terms (as labels),
  sources (each {title, url, quote}), and products (the names of the products the entry applies
  to).
  The format is detected from the input: JSON when it starts with [ or {, TSV when its first
  line has a tab, and CSV otherwise. Up to 5 MB.

options:
  --dry-run                     Show what would happen without writing anything
  --from-vale                   Propose new word pairs from the rules compared by vale-sync.
                                Skips deleted pairs and patterns. Leaves Vale files untouched.
                                --config and --collection select the same rules as vale-sync.
  --input-format json|csv|tsv   The input's format, when detection would get it wrong
  --format table|json|csv|tsv   Output format
  -h, --help                    Show this help

Returns one row per proposal, in input order: label, outcome (added, updated, unchanged, or
skipped), term_id, reason (why it was skipped), warnings (such as the items an entry keeps that
the proposal left out), and write_id. Pass write_id to
\`promptless-terms undo\` to reverse the write. write_id is null for a dry run or a write that
changed nothing.

examples:
  cat terms.csv | promptless-terms propose --dry-run
  echo '[{"label": "sign in", "hidden_labels": ["login"]}]' | promptless-terms propose

${OUTPUT}

${FAILURES}
`

export const REVISE_HELP = `promptless-terms revise — change one entry of your term base

Reads a JSON object on stdin and sets the fields it names on one entry. A field you leave out is
unchanged. Use it to remove a label, a broader or related term, or a source, or to clear a text,
which \`promptless-terms propose\` cannot do. Any credential revises a proposed entry. Only an
organization admin can revise an approved entry, with their own API key: the one
\`promptless login\` saves when they sign in, or a key restricted to them in
PROMPTLESS_CLI_API_SECRET. The entry stays approved, and Promptless checks your docs against
it again, as it does after an edit on the dashboard. Any other credential, such as an
organization-level key, fails with term_approved for an approved entry. A revision never
approves an entry or withdraws its approval.

usage:
  promptless-terms revise <term-id> [options] < fields

arguments:
  <term-id>   The entry's term ID, as term_id in \`promptless-terms list\`

input:
  A JSON object with one or more of label, definition, alt_labels, hidden_labels, scope_note,
  owner, open_question, rank, broader and related_terms (as labels), sources (each
  {title, url, quote}), and products.
  A list replaces the entry's whole list: send the items to keep, and [] to remove every item.
  null clears definition, scope_note, owner, open_question, or rank.

options:
  --format table|json|csv|tsv  Output format
  -h, --help                   Show this help

Returns one row: term_id, outcome (updated or unchanged), changes, which maps each field the
revision changed to {"from", "to"}, and write_id. Pass write_id to \`promptless-terms undo\` to
reverse the revision. write_id is null when the entry already had every value.

examples:
  promptless-terms get api-key --format json   # read the lists before you replace one
  echo '{"sources": [{"title": "Settings page"}]}' | promptless-terms revise api-key
  echo '{"alt_labels": [], "definition": null}' | promptless-terms revise api-key

${OUTPUT}

${FAILURES}
`

export const UNDO_HELP = `promptless-terms undo — reverse a proposal write or a revision

Deletes the entries the write added and gives the entries it changed back their earlier fields.
Only entries that no later write changed are reversed, and an approved entry only when the
credential is an organization admin's own API key, as for \`promptless-terms revise\`. Each
other entry is kept, with the reason: changed_since, approved, or deleted. When another entry now
holds a label a changed entry would take back, the undo changes nothing and fails with
label_in_use. Only the credential that made a write can undo it.

usage:
  promptless-terms undo <write-id> [options]

arguments:
  <write-id>   The write_id that \`promptless-terms propose\` or \`promptless-terms revise\` returned

options:
  --format table|json|csv|tsv  Output format
  -h, --help                   Show this help

Returns one row per entry the write touched: term_id, outcome (undone or kept), and reason.

${OUTPUT}

${FAILURES}
`

export const LINT_HELP = `promptless-terms lint — check your changes against your term base

Try your term base on your branch before you open a pull request. lint checks the files your
branch changes against your term base's approved entries, the way Promptless's agents check the
docs they write. It reports each place a change uses a term to avoid, a banned term, a term
cased differently from its entry, or an acronym not spelled out on first use. It needs no setup:
sign in once with \`promptless login\`, and run it in your docs repository.

  promptless-terms lint --base main

After the alerts, lint says what it checked, such as how many approved terms for which
collection, and what to do next.

manni renders the approved entries into a Vale style named Terms, and Vale checks your files
with it. lint checks each file with the Vale config \`vale\` uses for it. Vale looks for its
config only from the directory you run it in: the first .vale.ini, or another name Vale reads,
there or in a parent up to the top of the repository. So when lint finds a config from the
working directory, it checks every file with that config, as \`vale .\` run from there does, even
a file under a folder with its own config. Run lint from where you, or CI, run \`vale\`. Only
when there is no config from the working directory does lint check each file with its nearest
config, the one \`vale\` finds when run from the file's directory, and in a repository with
several, such as docs/.vale.ini and site/.vale.ini, it runs Vale once for each, on that
config's files:
  - No Vale config: Vale applies the Terms style alone, in a temporary directory. lint writes
    nothing into your repository.
  - A Vale config with the Terms style \`promptless-terms vale-sync\` writes: lint runs Vale
    with your config and reports the alerts of the Terms style, so your formats, globs, ignored
    files, and Terms levels, such as \`Terms.Deprecated = error\`, apply. When that Terms style
    differs from the term base, lint checks with the current entries and says so.
  - A Vale config without the Terms style: Vale applies the Terms style alone, without your
    config, and lint suggests vale-sync.
  - A Vale config with your own style named Terms: Vale applies the Terms style alone, and lint
    says why.

To keep checking terms, make them part of your Vale setup with \`promptless-terms vale-sync --execute\`.
Then \`vale\` checks terms in your editor and in CI with the rest of your rules. In CI, run
\`vale\` rather than lint: see \`promptless-terms vale-sync --help\`.

usage:
  promptless-terms lint --base <ref> [options]
  promptless-terms lint <file>... [options]

arguments:
  <file>...   Files to check whole, instead of --base. Pass files, not directories.

options:
  --base <ref>          Check the files that changed since the merge base of <ref> and HEAD:
                        committed, staged, unstaged, and untracked. Reports only the alerts on
                        lines the changes add or alter.
  --all-lines           With --base, report the alerts on every line of those files
  --collection <repo>   The doc collection the repository is, as promptless.yaml names it, such
                        as acme/docs. Entries limited to other collections are left out. Defaults
                        to the repository path of the origin remote, such as acme/docs for
                        git@github.com:acme/docs.git, which is how Promptless names a collection.
                        Without an origin remote, and with --collection "", every entry applies.
  --format table|json|csv|tsv   Output format
  -h, --help            Show this help

files:
  lint checks .md, .mdx, .markdown, .mdown, .markdn, .rst, .adoc, .asciidoc, .org, .html, and
  .htm files. Vale reads .rst files with rst2html, from docutils, and .adoc and .asciidoc files
  with asciidoctor. When that program isn't on PATH, lint skips the file and says so on stderr.

output:
  One row per alert: file, line, column, severity, check, message, and match. severity is
  error, warning, or suggestion: casing and banned terms are errors, and terms to avoid and
  acronyms are warnings, unless your Vale config sets another level. check names the Terms rule,
  such as Terms.Deprecated. match is the text it matched. With --base, file is relative to the
  top of the repository.
  A table on a terminal, and one JSON object per line otherwise. --format table|json|csv|tsv
  chooses.

  After the alerts, stderr has a \`promptless-terms lint:\` line that says what lint checked and
  one that says what to do next. When stdin or stdout isn't a terminal, as for scripts and
  agents, stderr also has these lines:
    promptless-warning: {"code", "message", "next"}
        A condition that changed how lint ran. next is a command that writes nothing, or null
        when a person decides. A warning about a Vale config names it, and each config gets its
        own. The codes:
          terms_style_not_synced   your Vale config has no Terms style, so lint checked without
                                   it: run vale-sync --execute
          terms_style_stale        the Terms style in your Vale setup differs from the term
                                   base, so lint checked with the current entries: run
                                   vale-sync --execute
          terms_style_name_taken   your own Vale style is named Terms, so lint checked without
                                   your config: rename your style
          vocab_accepts_avoided_term   a term to avoid is in your accept.txt, so Vale, with your
                                   config, never reports it: remove it from accept.txt
    promptless-summary: {"mode", "config", "terms", "collection", "entries", "files", "lines",
                         "alerts", "errors", "next", "configs"}
        The last line. configs has one {"config", "mode", "terms", "files"} for each Vale
        config lint checked files with, ordered by path, and one with config null for the
        files under no config; files is how many files it checked. With a config from the
        working directory, it has that one config alone. mode is vale_config (Vale
        ran with your config) or standalone (Vale applied the Terms style alone). config is
        your Vale config, or null. terms is synced, fresh_render (your Terms style differs
        from the term base), or standalone. The top-level mode, config, and terms are those of
        the one entry in configs. When configs has several, mode and terms are the value they
        share, or mixed, and config is null. entries is the number of approved entries for the
        collection. lines is the number of changed lines, or null when lint checked whole
        files. next is the next step, as a command that writes nothing, or null: with several
        configs, that of the first one with a warning.

Vale and manni:
  lint uses \`vale\` on PATH when it is version 3.23.0 or later, and otherwise downloads Vale
  3.23.0 on first use into ~/.cache/promptless/vale and checks its SHA-256. It uses \`manni\` on
  PATH when it is version 4.34.0 or later, and otherwise installs manni 4.34.0 with npm on first
  use into ~/.cache/promptless/manni, from a lockfile that pins every package's hash.
  PROMPTLESS_VALE and PROMPTLESS_MANNI name other binaries.

examples:
  promptless-terms lint --base main
  promptless-terms lint docs/install.md docs/upgrade.md --format json

exit codes:
  0   no error-level alerts. An empty term base has nothing to check, and exits 0 with a note.
  1   failed: a \`promptless-error:\` JSON line on stderr gives the reason in "code", such as
        not_logged_in       run \`promptless login\`, or set PROMPTLESS_CLI_API_SECRET
        auth_failed         Promptless doesn't accept your API key: run \`promptless login\` again
        network_error       Promptless can't be reached
        not_a_git_repo      --base needs a Git repository: run lint inside one, or pass files
        unknown_base_ref    Git has no commit named <ref>, or it shares no commit with HEAD, as
                            in a shallow clone: fetch the base, and more history
        vale_unavailable    no Vale to run: install Vale 3.23.0 or later, or set PROMPTLESS_VALE
        manni_unavailable   no manni to run: run \`npm install -g @hawkeyexl/manni@4.34.0\`, or
                            set PROMPTLESS_MANNI
        manni_failed        manni could not render the term base into Vale rules
        vale_failed         Vale stopped with an error, such as a style your Vale config names
                            that isn't there: run \`vale sync\`
        nu_unavailable      no nushell to run with: install nushell 0.115.0 or later, or set PROMPTLESS_NU
  2   usage error
  3   found at least one error-level alert
`

export const VALE_SYNC_HELP = `promptless-terms vale-sync — preview changes to your Vale setup

By default this command prints a plan and leaves your repository unchanged.
Run with --execute to apply the plan without prompting.

It renders the approved entries of your term base into a Vale style named Terms, in your
repository's StylesPath, and adds Terms to BasedOnStyles in each section of your Vale config that
names styles. Your own \`vale\` then checks terms with the rest of your rules: in your editor, on
your machine, and in CI. These are the same Terms rules Promptless's agents apply.

Start with \`promptless-terms vale-sync\` to compare your own rules with the term
base. If your team already has a style named Terms, the comparison leaves your files and config
alone. Rename that style before installing generated rules.

The plan shows additions, removals and edits since the last sync, along with config changes.
The first sync saves a list of entries and a hash for each generated rule in .promptless-terms.json.
Sync preserves files your team added and stops if a generated rule would overwrite your work.
When your config names no StylesPath, it adds StylesPath = .vale/styles.

Commit the generated files to run \`vale\` without credentials. Use \`vale-sync --check\` in CI
to catch stale rules. Promptless agents and scans use the live term base in place of verified
generated files. If you leave generated files uncommitted, run \`vale-sync --execute\` before Vale
in CI with PROMPTLESS_CLI_API_SECRET set.

To change a rule's level, set it in your Vale config, such as \`Terms.Deprecated = error\` to
fail on terms to avoid.

usage:
  promptless-terms vale-sync [options]

options:
  --dry-run             Preview (the default). Exits 0 even when the plan is blocked.
  --execute             Apply the changes without prompting.
  --yes                 Alias for --execute.
  --check               Write nothing. Exit 3 when the Terms directory differs from the term base,
                        or a section that names styles lacks Terms.
  --allow-conflicts     Write even when one of your rules contradicts an entry
  --config <path>       The Vale config to use. Defaults to the one Vale finds from the working
                        directory: the nearest .vale.ini, or another name Vale reads, such as
                        _vale.ini, up to the top of the repository. A config that is a link
                        works when its target is inside the repository; vale-sync edits the
                        target and resolves StylesPath from the link's directory, as Vale does.
                        Each path in the repository that Vale reads the target from, such as
                        the target and each link to it, must reach the same styles folder
                        through StylesPath.
  --styles-path <dir>   The StylesPath to add, relative to the config, when the config names
                        none. Defaults to .vale/styles.
  --collection <repo>   The doc collection the repository is, as in \`promptless-terms lint\`.
                        Entries limited to other collections are left out.
  --format table|json   How preview prints the plan: a table on a terminal, and one JSON
                        object otherwise. --execute and --check print it only with --format json.
  -h, --help            Show this help

in CI:
  Run vale-sync --execute, then \`vale\`, in GitHub Actions for example:

    - run: npm install --global @promptless/cli
    - run: promptless-terms vale-sync --execute
      env:
        PROMPTLESS_CLI_API_SECRET: \${{ secrets.PROMPTLESS_CLI_API_SECRET }}
    - run: vale docs

  With a committed Terms style, run \`promptless-terms vale-sync --check\` instead, so the job
  fails when the style is out of date.

conflicts with your own rules:
  vale-sync compares your substitution and existence rules and your vocabularies with the term
  base, matching case as Vale does: by case for a vocabulary and for a rule without
  \`ignorecase: true\`. It lists:
    contradicting_rule           your rule and an entry demand opposite words, or reject.txt
                                 rejects an approved term. Blocks the sync, because no text
                                 satisfies both. A person decides: change your rule, or the entry.
    duplicate_rule               your rule and an entry flag the same term. Each occurrence gets
                                 two alerts until you remove your pair.
    vocab_accepts_avoided_term   a term to avoid is in your accept.txt, so Vale never reports it.
                                 Remove it from accept.txt.
    vocab_casing_differs         accept.txt cases a term differently from its entry
  Rules that use patterns rather than plain words are counted, not compared.

your existing rules:
  Promptless's agents already apply this repository's Vale config and styles in the pull
  requests they open here, so your rules need no upload. To add your word pairs to the term
  base, propose them with \`promptless-terms propose\`; a person approves them on the dashboard.
  To apply your other rules in every doc collection, set \`style.rules_collection\` in
  promptless.yaml to this repository.

plan:
  --dry-run --format json prints one object: config, styles_path, collection, entries (the
  approved entries for the collection), current (whether the Terms directory and the config
  already match), rules_current (whether the Terms directory alone does), would_write and
  would_remove (paths from the top of the repository), config_changes (each with section, key,
  from, to, and line), tracked_by_git, conflicts (each with code, blocks, rule, file, line,
  theirs or term, term_base, and message), entry_changes (added, removed, changed, or null
  for a legacy marker), proposable (pairs count and rules), deleted (rules still enforcing
  a deleted pair, with actor and time), not_compared (rules, files), warnings (each with code, message, and next),
  and blocked (whether --execute would fail). --execute and --check print the plan only with --format
  json. The applied field is true only when the command wrote changes.

warnings:
  After a sync, each conflict and each of these is a \`promptless-warning:\` JSON line on stderr
  with code, message, and next, a command that writes nothing, or null when a person decides.
  At a terminal, each is a plain note instead.
    section_opted_out       a section sets an empty BasedOnStyles, so its files aren't checked
    terms_style_edited      sync stopped to protect unverified files
    deleted_term            remove the pair from your rule or propose it again
    terms_style_tracked     Git tracks all generated files
    terms_style_untracked   Some generated files are outside the Git index
    terms_style_gitignored  Git ignores generated files. Run vale-sync --execute in CI.
    several_vale_configs    the repository has other Vale configs, which vale-sync left alone
  A preview, --dry-run, --check, and \`promptless-terms propose --from-vale\` report a problem that
  stops --execute as a warning with the code --execute fails with, list it first in the plan's
  warnings, and set blocked: they still read your config and compare it with the term base.
    config_outside_repo         your Vale config links to a file outside the repository,
                                through itself, a chain of links, or a linked directory
    styles_path_outside_repo    StylesPath, or its Terms directory, leads outside the
                                repository. The preview reads nothing there, so it compares
                                without that folder's rules and vocabularies
    shared_config_styles_path   paths in different directories read your Vale config, and its
                                StylesPath leads them to different styles folders

examples:
  promptless-terms vale-sync                          # preview
  promptless-terms vale-sync --execute                 # apply
  promptless-terms vale-sync --check                   # verify, in CI

exit codes:
  0   done, the Terms style was already current, or the plan was printed
  1   failed: a \`promptless-error:\` JSON line on stderr gives the reason in "code", such as
        no_vale_config             no Vale config here: \`promptless-terms lint\` needs none
        terms_style_name_taken     your Vale setup has its own style named Terms: rename it
        terms_conflicts            a rule of yours contradicts an entry: see --dry-run, or pass
                                   --allow-conflicts
        styles_path_outside_repo   with --execute, StylesPath is outside the repository: point
                                   it inside
        config_outside_repo        with --execute, your Vale config links to a file outside the
                                   repository: edit that config yourself, or pass --config with
                                   one inside
        shared_config_styles_path  with --execute, paths in different directories read your
                                   Vale config, such as a link to it, and its StylesPath, or the
                                   one vale-sync adds, leads them to different styles folders:
                                   give it a StylesPath that leads to one folder from each, or
                                   pass --config with a config only one folder reads
        not_a_git_repo             vale-sync writes only inside a Git repository
      and the codes \`promptless-terms lint\` lists
  2   usage error
  3   --check found a difference: run \`promptless-terms vale-sync --execute\`
`

export const MODULE_PATH_HELP = `promptless-terms module-path — print the path of the promptless-terms nushell module

Prints the absolute path of promptless-terms.nu. In nushell, import it with \`use\` and that path,
for example in your config.nu. Each promptless-terms subcommand is then a nushell command that
takes and returns tables:

  use /path/to/promptless-terms.nu
  promptless-terms list --label login

usage:
  promptless-terms module-path

options:
  -h, --help   Show this help
`

/** Each subcommand of promptless-terms, with its summary and help. */
export const TERMS_SUBCOMMANDS = [
  { name: 'list', summary: 'List the entries that pass your filters', help: LIST_HELP },
  { name: 'get', summary: 'Show one entry', help: GET_HELP },
  { name: 'history', summary: 'Show who changed an entry, when, and how', help: HISTORY_HELP },
  { name: 'propose', summary: 'Propose entries from JSON, CSV, or TSV on stdin', help: PROPOSE_HELP },
  { name: 'revise', summary: 'Change one entry from a JSON object on stdin', help: REVISE_HELP },
  { name: 'undo', summary: 'Reverse a proposal write or a revision', help: UNDO_HELP },
  { name: 'lint', summary: "Check your branch's changes against the approved entries", help: LINT_HELP },
  {
    name: 'vale-sync',
    summary: "Preview Vale changes or apply them with --execute",
    help: VALE_SYNC_HELP,
  },
  { name: 'module-path', summary: 'Print the path of the nushell module', help: MODULE_PATH_HELP },
] as const

export const TERMS_SUMMARY = 'Read, propose, and revise terms in your Promptless term base, and check your docs against it'
