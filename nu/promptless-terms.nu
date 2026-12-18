# Read, propose, and revise terms in your organization's Promptless term base, and check docs
# against its approved entries, from nushell.
#
# `promptless-terms module-path` prints where this module is. Import it with `use` and that path,
# for example in your config.nu:
#
#   use /path/to/promptless-terms.nu
#   promptless-terms list --status proposed | where open_question != null
#   open terms.csv | promptless-terms propose --dry-run | where outcome == skipped
#   {sources: []} | promptless-terms revise api-key
#   promptless-terms lint --base main | where severity == error
#   promptless-terms vale-sync --dry-run | get conflicts
#
# Each command gets its credential from `promptless auth token`, so the `promptless` CLI must be on
# PATH and signed in. A failure is an error whose message starts with its code, such as
# `auth_failed: ...`, the same code the `promptless-error:` line of the CLI names.

use api.nu [credential call query]
use check.nu

# Every entry of the term base that passes the filters, ordered by label.
export def list [
    --status: oneof<string, nothing>   # Keep only `proposed` or only `approved` entries
    --label: oneof<string, nothing>    # Keep the entries that hold this text as their label, an alternate label, or a rejected label, ignoring case
    --search: oneof<string, nothing>   # Keep the entries whose labels, definition, abstract, term ID, owner, or open question contain this text, ignoring case
    --needs-decision                   # Keep only entries with an open question
]: nothing -> table {
    let auth = (credential)
    mut entries = []
    mut cursor: oneof<string, nothing> = null
    loop {
        let page = (call $auth GET $"/terms(query {review_status: $status, label: $label, search: $search, needs_decision: $needs_decision, cursor: $cursor, limit: 500})")
        $entries = ($entries | append $page.terms)
        if $page.next_cursor == null { break }
        $cursor = $page.next_cursor
    }
    $entries
}

# One entry by its term ID.
export def get [
    term_id: string   # The entry's term ID
]: nothing -> record {
    (call (credential) GET $"/terms/($term_id | url encode)").term
}

# An entry's changes, newest first: who made each one, when, and each field it set.
export def history [
    term_id: string   # The entry's term ID
]: nothing -> table {
    (call (credential) GET $"/terms/($term_id | url encode)/history").history
}

# Propose terms: add proposed entries and add to entries still proposed.
#
# A proposal removes nothing from an entry. To remove a label, a broader or related term, or a
# source, or to clear a text, use `revise`. The input is a table, or JSON, CSV, or TSV text.
# Returns one row per proposal, in input order, each with the write_id that `undo` takes.
export def propose [
    --dry-run                                # Return the rows without writing anything
    --input-format: oneof<string, nothing>   # The text input's format: json, csv, or tsv. Detected from the text when left out.
]: any -> table {
    let input = $in
    let text_format = if ($input | describe) == "string" {
        $input_format | default (detect $input)
    } else {
        "json"
    }
    let body = if ($input | describe) == "string" { $input } else { $input | to json }
    let content_type = match $text_format {
        "json" => "application/json"
        "csv" => "text/csv"
        "tsv" => "text/tab-separated-values"
        _ => { error make {msg: $"bad_arguments: --input-format must be json, csv, or tsv, not ($text_format)."} }
    }
    let result = (call (credential) POST $"/term-proposals(query {dry_run: $dry_run})" $body --content-type $content_type)
    $result.rows | each {|row| $row | insert write_id $result.write_id }
}

# Revise one entry: set the fields the input names and leave the others.
#
# Any credential revises a proposed entry. An approved entry needs an organization admin's own
# API key, such as the one `promptless login` saves, and stays approved.
#
# The input is a record, or a JSON object as text. A list replaces the entry's whole list, so
# name the items to keep, and null clears a text, the owner, or the rank. Returns the term_id,
# the outcome (updated or unchanged), each field's change, and the write_id that `undo` takes.
export def revise [
    term_id: string   # The entry's term ID
]: any -> record {
    let input = $in
    let body = if ($input | describe) == "string" { $input } else { $input | to json }
    let result = (call (credential) PATCH $"/terms/($term_id | url encode)" $body)
    {
        term_id: $result.term.term_id
        outcome: (if ($result.changes | is-empty) { "unchanged" } else { "updated" })
        changes: $result.changes
        write_id: $result.write_id
    }
}

# Reverse a proposal write or a revision made with the same credential: delete the entries it added and restore the ones it changed.
export def undo [
    write_id: string   # The write_id of the proposal write or the revision
]: nothing -> table {
    (call (credential) POST $"/term-writes/($write_id | url encode)/undo").entries
}

# The format of a text: json when it starts with [ or {, tsv when its first line has a tab, else csv.
def detect [text: string]: nothing -> string {
    let start = ($text | str trim --left)
    if ($start | str starts-with "[") or ($start | str starts-with "{") {
        "json"
    } else if ($text | lines | first | default "" | str contains "\t") {
        "tsv"
    } else {
        "csv"
    }
}

# Check files against the term base's approved entries, as Promptless's agents do: manni renders
# them into a Vale style named Terms, and Vale applies it. Each file is checked with the Vale
# config found from the working directory, as `vale` uses it, or, when there is none, with its
# nearest config: when that config has the Terms style `vale-sync` writes, Vale runs with it and
# lint keeps the Terms alerts; otherwise Vale applies the Terms style alone. Returns one row per alert: file, line, column,
# severity, check, message, and match. Notes on what was checked and what to do next go to
# stderr. Vale and manni come from PROMPTLESS_VALE and PROMPTLESS_MANNI, else from PATH; run as
# the promptless-terms command, lint finds or downloads each once it needs it.
export def lint [
    ...paths: string                       # Files to check whole, instead of --base
    --base: oneof<string, nothing>         # Check the files changed since the merge base of this ref and HEAD, and the uncommitted ones
    --all-lines                            # With --base, keep alerts on every line of those files, not only on changed lines
    --collection: oneof<string, nothing>   # The doc collection the repository is, such as acme/docs, or "" for none. Defaults to the one origin names.
]: nothing -> table {
    let run = (check lint-run $paths $base $all_lines $collection)
    for line in $run.report { check note lint $line }
    for warning in $run.warnings { check note lint $warning.message }
    $run.alerts
}

# Preview or write the term base's approved entries into the repository's Vale setup as the style Terms, and
# add Terms to each section of the Vale config that names styles. Returns the plan: config,
# styles_path, collection, entries, current, would_write, would_remove, config_changes,
# tracked_by_git, conflicts, entry_changes, deleted, proposable, not_compared, warnings, blocked, and applied. Writes
# only with --execute, and fails with terms_conflicts when a rule of yours contradicts an
# entry, unless --allow-conflicts. An empty term base clears verified generated files.
export def vale-sync [
    --execute                               # Apply the plan. Without this flag the command previews it.
    --yes                                   # Alias for --execute
    --dry-run                               # Return the plan and write nothing
    --check                                 # Return the plan and write nothing; `current` says whether the Terms style and config match the term base
    --allow-conflicts                       # Write even when one of your rules contradicts an entry
    --config: oneof<string, nothing>        # The Vale config to use. Defaults to the one Vale finds from here.
    --styles-path: oneof<string, nothing>   # The StylesPath to add, relative to the config, when the config names none. Defaults to .vale/styles.
    --collection: oneof<string, nothing>    # The doc collection the repository is, such as acme/docs, or "" for none. Defaults to the one origin names.
]: nothing -> oneof<record, nothing> {
    (check vale-sync --execute=($execute or $yes) --dry-run=$dry_run --check=$check --allow-conflicts=$allow_conflicts
        --config $config --styles-path $styles_path --collection $collection)
}
