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
entries, revises proposed entries, and checks your changes against the approved ones, for you,
your scripts, and your coding agents. People review proposed entries and approve them on the
Promptless dashboard. promptless-terms never approves, deletes, or changes an approved entry.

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
  revise        Change one proposed entry from a JSON object on stdin
  undo          Reverse a proposal write or a revision
  lint          Check your branch's changes against the approved entries
  module-path   Print the path of the nushell module, to \`use\` in nushell

run \`promptless-terms <subcommand> --help\` for subcommand-specific options.

in nushell:
  Import the module from the path \`promptless-terms module-path\` prints, and each subcommand
  takes and returns tables:

    use /path/to/promptless-terms.nu
    promptless-terms list --status proposed | where open_question != null
    open terms.csv | promptless-terms propose --dry-run | where outcome == skipped
    {sources: []} | promptless-terms revise api-key
    promptless-terms lint --base main | where severity == error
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
scope_note, review_status, owner, open_question, rank, sources, created_at, and updated_at.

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
with that entry's term_id, because a person approves and changes approved entries on the
Promptless dashboard. A skipped proposal writes nothing, and the others still write.

usage:
  promptless-terms propose [options] < proposals

input:
  A JSON array of proposals, or a CSV or TSV table with the columns the dashboard's term import
  reads: Term, Concept, Language, Definition, Alternate labels, Rejected labels, Scope note,
  Owner, Needs decision, Rank, Broader terms, Related terms, and Sources. A JSON proposal has
  label and, optionally, term_id, language, definition, alt_labels, hidden_labels, scope_note,
  owner, open_question, rank, broader and related_terms (as labels), and sources (each
  {title, url, quote}).
  The format is detected from the input: JSON when it starts with [ or {, TSV when its first
  line has a tab, and CSV otherwise. Up to 5 MB.

options:
  --dry-run                     Show what would happen without writing anything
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

export const REVISE_HELP = `promptless-terms revise — change one proposed entry of your term base

Reads a JSON object on stdin and sets the fields it names on one entry that is still proposed.
A field you leave out is unchanged. Use it to remove a label, a broader or related term, or a
source, or to clear a text, which \`promptless-terms propose\` cannot do. An approved entry
fails with term_approved, because a person changes approved entries on the Promptless
dashboard.

usage:
  promptless-terms revise <term-id> [options] < fields

arguments:
  <term-id>   The entry's term ID, as term_id in \`promptless-terms list\`

input:
  A JSON object with one or more of label, definition, alt_labels, hidden_labels, scope_note,
  owner, open_question, rank, broader and related_terms (as labels), and sources (each
  {title, url, quote}).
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
Only entries that are still proposed and that no later write changed are reversed. Each other
entry is kept, with the reason: changed_since, approved, or deleted. When another entry now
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

Checks the files your branch changes against your term base's approved entries, the way
Promptless's agents check the docs they write. It reports each place a change uses a term to
avoid, a banned term, a term cased differently from its entry, or an acronym not spelled out
on first use.

manni renders the approved entries into a Vale style named Terms, and Vale applies that style
alone, in a temporary directory. lint writes nothing into your repository, and it neither reads
nor changes your own .vale.ini.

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
  --format table|json|csv|tsv|github   Output format
  -h, --help            Show this help

files:
  lint checks .md, .mdx, .markdown, .mdown, .markdn, .rst, .adoc, .asciidoc, .org, .html, and
  .htm files. Vale reads .rst files with rst2html, from docutils, and .adoc and .asciidoc files
  with asciidoctor. When that program isn't on PATH, lint skips the file and says so on stderr.

output:
  One row per alert: file, line, column, severity, check, message, and match. severity is
  error, warning, or suggestion: casing and banned terms are errors, and terms to avoid and
  acronyms are warnings. check names the Terms rule, such as Terms.Deprecated. match is the
  text it matched. With --base, file is relative to the top of the repository.
  A table on a terminal, and one JSON object per line otherwise. --format table|json|csv|tsv
  chooses, and --format github prints GitHub Actions workflow commands, which annotate the
  lines in a pull request. Notes on stderr say what lint checked and skipped.

Vale and manni:
  lint uses \`vale\` on PATH when it is version 3.23.0 or later, and otherwise downloads Vale
  3.23.0 on first use into ~/.cache/promptless/vale and checks its SHA-256. It uses \`manni\` on
  PATH when it is version 4.34.0 or later, and otherwise installs manni 4.34.0 with npm on first
  use into ~/.cache/promptless/manni, from a lockfile that pins every package's hash.
  PROMPTLESS_VALE and PROMPTLESS_MANNI name other binaries.

examples:
  promptless-terms lint --base main
  promptless-terms lint docs/install.md docs/upgrade.md --format json
  promptless-terms lint --base origin/main --format github   # in GitHub Actions, after
                                                             # actions/checkout with fetch-depth: 0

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
        vale_failed         Vale stopped with an error
        nu_unavailable      no nushell to run with: install nushell 0.115.0 or later, or set PROMPTLESS_NU
  2   usage error
  3   found at least one error-level alert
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
  { name: 'revise', summary: 'Change one proposed entry from a JSON object on stdin', help: REVISE_HELP },
  { name: 'undo', summary: 'Reverse a proposal write or a revision', help: UNDO_HELP },
  { name: 'lint', summary: "Check your branch's changes against the approved entries", help: LINT_HELP },
  { name: 'module-path', summary: 'Print the path of the nushell module', help: MODULE_PATH_HELP },
] as const

export const TERMS_SUMMARY = 'Read, propose, and revise terms in your Promptless term base, and check your docs against it'
