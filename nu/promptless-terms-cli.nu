# The promptless-terms command line. The promptless-terms launcher runs this script with nushell,
# after it answers --help itself. Each subcommand runs the module command of the same name and
# prints the result: a table on a terminal, JSON lines otherwise, or the --format the caller names.
# A failure prints one `promptless-error:` JSON line on stderr and exits 1. A condition that
# changed how a command ran prints a `promptless-warning:` JSON line on stderr, and lint ends with
# a `promptless-summary:` JSON line; when a person is at the terminal, a warning is a plain note
# and the summary is left out. lint exits 3 when it finds an error-level alert, and
# vale-sync --check when the Terms style differs from the term base.

use promptless-terms.nu
use check.nu

# Print `value` as `format`, or as a table on a terminal and JSON lines otherwise.
def emit [value: any, format: oneof<string, nothing>]: nothing -> nothing {
    let chosen = $format | default (if (is-terminal --stdout) { "table" } else { "json" })
    let rows = if ($value | describe | str starts-with "record") { [$value] } else { $value }
    match $chosen {
        "json" => { $rows | each {|row| print ($row | to json --raw) } | ignore }
        "csv" => { print --no-newline ($rows | flat | to csv) }
        "tsv" => { print --no-newline ($rows | flat | to tsv) }
        "table" => { print ($value | table --expand) }
        _ => { fail $"bad_arguments: --format must be table, json, csv, or tsv, not ($chosen)." }
    }
}

# The rows with each list or record cell written as JSON, since a CSV or TSV cell holds only text.
def flat []: list<any> -> list<any> {
    each {|row|
        $row | items {|key, value|
            let kind = ($value | describe)
            {($key): (if ($kind | str starts-with "list") or ($kind | str starts-with "record") or ($kind | str starts-with "table") { $value | to json --raw } else { $value })}
        } | reduce --fold {} {|cell, acc| $acc | merge $cell }
    }
}

# Print the error line for a failure whose message starts with its code, and exit 1.
def fail [message: string]: nothing -> nothing {
    let parsed = ($message | parse --regex '^(?<code>[a-z][a-z0-9_]*): (?<message>(?s).*)$')
    let line = if ($parsed | is-empty) {
        {code: "internal_error", message: $message}
    } else {
        {code: $parsed.0.code, message: $parsed.0.message}
    }
    print --stderr $"promptless-error: ($line | to json --raw)"
    exit (if $line.code == "bad_arguments" { 2 } else { 1 })
}

# Run `action` and print its result as `format`, or the failure it raises. `format` is checked
# first, so a bad one never lets a write happen whose result can't be printed.
def attempt [format: oneof<string, nothing>, action: closure]: nothing -> nothing {
    if $format != null and $format not-in ["table", "json", "csv", "tsv"] {
        fail $"bad_arguments: --format must be table, json, csv, or tsv, not ($format)."
    }
    try {
        let result = (do $action)
        emit $result $format
    } catch {|error| fail $error.msg }
}

def main []: nothing -> nothing {
    fail "bad_arguments: missing subcommand. Run `promptless-terms --help`."
}

def "main list" [
    --status: oneof<string, nothing>
    --label: oneof<string, nothing>
    --search: oneof<string, nothing>
    --needs-decision
    --format: oneof<string, nothing>
]: nothing -> nothing {
    attempt $format { promptless-terms list --status $status --label $label --search $search --needs-decision=$needs_decision }
}

def "main get" [term_id: string, --format: oneof<string, nothing>]: nothing -> nothing {
    attempt $format { promptless-terms get $term_id }
}

def "main history" [term_id: string, --format: oneof<string, nothing>]: nothing -> nothing {
    attempt $format { promptless-terms history $term_id }
}

def "main propose" [
    --from-vale
    --config: oneof<string, nothing>
    --collection: oneof<string, nothing>
    --dry-run
    --input-format: oneof<string, nothing>
    --format: oneof<string, nothing>
]: any -> nothing {
    if $from_vale {
        if $input_format != null { fail "bad_arguments: --input-format applies only to stdin." }
        attempt $format {
            let plan = (check vale-sync --dry-run --config $config --collection $collection)
            let proposals = ($plan.proposable.rules | group-by use | transpose label rules | each {|group|
                {label: $group.label, hidden_labels: ($group.rules.avoid | uniq)}
            })
            if ($proposals | is-empty) { [] } else { $proposals | promptless-terms propose --dry-run=$dry_run }
        }
        return
    }
    if $config != null or $collection != null { fail "bad_arguments: --config and --collection require --from-vale." }
    let input = $in
    if ($input | str trim | is-empty) {
        fail "bad_arguments: no proposals on stdin. Pipe a JSON array, or a CSV or TSV table, to promptless-terms propose."
    }
    attempt $format { $input | promptless-terms propose --dry-run=$dry_run --input-format $input_format }
}

def "main revise" [term_id: string, --format: oneof<string, nothing>]: string -> nothing {
    let input = $in
    if ($input | str trim | is-empty) {
        fail "bad_arguments: no fields on stdin. Pipe a JSON object of the fields to set to promptless-terms revise."
    }
    attempt $format { $input | promptless-terms revise $term_id }
}

def "main undo" [write_id: string, --format: oneof<string, nothing>]: nothing -> nothing {
    attempt $format { promptless-terms undo $write_id }
}

# Print a warning from `command`: as a note when a person is at the terminal, and otherwise as a
# `promptless-warning:` line, for scripts and agents.
def warn [command: string, warning: record]: nothing -> nothing {
    if (interactive) {
        check note $command $warning.message
    } else {
        print --stderr $"promptless-warning: ({code: $warning.code, message: $warning.message, next: $warning.next} | to json --raw)"
    }
}

# Whether a person is at a terminal to answer a question: stdin and stdout are both terminals.
def interactive []: nothing -> bool {
    (is-terminal --stdin) and (is-terminal --stdout)
}

# Ask a yes-or-no question on the terminal. Only y or yes is yes.
def ask [question: string]: nothing -> bool {
    (input $"($question) [y/N] " | str trim | str lowercase) in ["y", "yes"]
}

def "main lint" [
    ...paths: string
    --base: oneof<string, nothing>
    --all-lines
    --collection: oneof<string, nothing>
    --format: oneof<string, nothing>
]: nothing -> nothing {
    if $format != null and $format not-in ["table", "json", "csv", "tsv"] {
        fail $"bad_arguments: --format must be table, json, csv, or tsv, not ($format)."
    }
    let run = try {
        check lint-run $paths $base $all_lines $collection
    } catch {|error| fail $error.msg }
    if ($run.alerts | is-not-empty) { emit $run.alerts $format }
    for line in $run.report { check note lint $line }
    let offer = $run.offer_sync and (interactive) and ($format | default "table") == "table"
    for warning in $run.warnings {
        if not ($offer and $warning.code == "terms_style_not_synced") { warn lint $warning }
    }
    if not (interactive) { print --stderr $"promptless-summary: ($run.summary | to json --raw)" }
    if $offer and (ask "Add your term base to your Vale setup, so `vale`, your editor, and CI check it? This runs `promptless-terms vale-sync`.") {
        try { sync-interactively {collection: $collection} } catch {|error| check note vale-sync ($error.msg | str replace --regex '^[a-z_]+: ' '') }
    }
    exit (if ($run.alerts | any {|alert| $alert.severity == "error" }) { 3 } else { 0 })
}

# The plan of a sync, for a person to read: the rule files, the config change, and how your rules
# compare with the term base.
def describe-entry [entry: record]: nothing -> string {
    let preferred = if ($entry.avoid | is-empty) { $entry.label } else { $"($entry.avoid | str join ', ') → ($entry.label)" }
    if ($entry.allowed | is-empty) { $preferred } else { $"($preferred) [also allowed: ($entry.allowed | str join ', ')]" }
}

def deletion-note [pair: record]: nothing -> string {
    $"($pair.file):($pair.line) still enforces ($pair.avoid) → ($pair.use), deleted by ($pair.actor_kind) ($pair.actor_id) on ($pair.deleted_at). Remove the rule or propose the entry again."
}

def show-plan [plan: record]: nothing -> nothing {
    let scope = if $plan.collection == null { "every collection" } else { $plan.collection }
    let rules = ($plan.would_write | where {|file| $file ends-with ".yml" } | length)
    if ($plan.would_write | is-empty) {
        print $"Comparing your rules with ($plan.entries) approved entries for ($scope)"
    } else {
        print $"Term base: ($plan.entries) approved entries for ($scope) → ($rules) rule files in ($plan.styles_path | path join Terms)"
        if $plan.entry_changes == null {
            print "The previous sync recorded no entry list. This sync will save one for future comparisons."
            if ($plan.would_remove | is-not-empty) { print $"Remove ($plan.would_remove | str join ', ')" }
        } else {
            for entry in $plan.entry_changes.added { print $"+ Add (describe-entry $entry)" }
            for entry in $plan.entry_changes.removed { print $"- Remove (describe-entry $entry)" }
            for change in $plan.entry_changes.changed { print $"~ Change (describe-entry $change.before) to (describe-entry $change.after)" }
        }
    }
    if ($plan.config_changes | is-not-empty) {
        print ""
        print $plan.config
        for change in $plan.config_changes {
            if $change.section == null {
                print $"+  ($change.key) = ($change.to)"
            } else {
                print $"   [($change.section)]"
                if $change.from != null { print $"-  ($change.key) = ($change.from)" }
                print $"+  ($change.key) = ($change.to)"
            }
        }
    }
    let labels = {
        contradicting_rule: "contradicts"
        duplicate_rule: "duplicates"
        vocab_accepts_avoided_term: "never reported"
        vocab_casing_differs: "cased differently"
    }
    if ($plan.conflicts | is-not-empty) or ($plan.deleted | is-not-empty) or $plan.proposable.pairs > 0 or $plan.not_compared.rules > 0 {
        print ""
        print "Your Vale rules and the term base"
        for conflict in $plan.conflicts {
            let label = ($labels | transpose code label | where code == $conflict.code).0.label
            print $"  ($label | fill --width 18)($conflict.message)"
        }
        for pair in $plan.deleted { print $"  (deletion-note $pair)" }
        for pair in $plan.proposable.rules {
            print $"  ($pair.file):($pair.line) ($pair.avoid) → ($pair.use) is missing. Preview with `promptless-terms propose --from-vale --dry-run`."
        }
        if $plan.not_compared.rules > 0 {
            let patterns = if $plan.not_compared.rules == 1 { "1 pattern isn't a plain word" } else { $"($plan.not_compared.rules) patterns aren't plain words" }
            print $"  ($patterns), so vale-sync didn't compare it with the term base: ($plan.not_compared.files | str join ', ')"
        }
    }
    if $plan.blocked and ($plan.conflicts | any {|row| $row.blocks }) {
        print ""
        print "vale-sync won't write while a rule of yours contradicts an entry. Change the rule or the entry, or pass --allow-conflicts to write anyway."
    }
    for warning in $plan.warnings {
        print ""
        print $warning.message
    }
    print ""
}

# Report a sync that ran: what it wrote, or why it wrote nothing, then each finding as a
# `promptless-warning:` line, unless --plan-shown says the person read them in the plan they
# confirmed.
def report-sync [plan: record, --plan-shown]: nothing -> nothing {
    let terms = ($plan.styles_path | path join Terms)
    if not $plan_shown or $plan.current {
        for pair in $plan.deleted { warn vale-sync {code: deleted_term, message: (deletion-note $pair), next: null} }
    }
    if $plan.current {
        check note vale-sync $"($terms) matches the term base, and every section of ($plan.config) that names styles includes Terms. Nothing to write."
        return
    }
    if not $plan.applied {
        check note vale-sync "nothing was written."
        return
    }
    let rules = ($plan.would_write | where {|file| $file ends-with ".yml" } | length)
    check note vale-sync $"wrote ($rules) rule files from ($plan.entries) approved entries to ($terms)."
    for change in $plan.config_changes {
        if $change.key == "StylesPath" {
            check note vale-sync $"set StylesPath = ($change.to) in ($plan.config)."
        } else {
            check note vale-sync $"added Terms to BasedOnStyles in [($change.section)] of ($plan.config)."
        }
    }
    if $plan_shown { return }
    for conflict in $plan.conflicts {
        warn vale-sync {code: $conflict.code, message: $conflict.message, next: (if $conflict.blocks { null } else { "promptless-terms vale-sync --dry-run" })}
    }
    for warning in $plan.warnings { warn vale-sync $warning }
}

# Show the plan of a sync on the terminal, ask before writing, and report the result. `options`
# holds the vale-sync flags --allow-conflicts, --config, --styles-path, and --collection.
def sync-interactively [options: record]: nothing -> nothing {
    let plan = (check vale-sync --allow-conflicts=($options.allow_conflicts? | default false)
        --config $options.config? --styles-path $options.styles_path? --collection $options.collection?
        --confirm {|plan|
            show-plan $plan
            ask $"Write these files and change ($plan.config)?"
        })
    if $plan != null { report-sync $plan --plan-shown }
}

def "main vale-sync" [
    --dry-run
    --yes
    --check
    --allow-conflicts
    --config: oneof<string, nothing>
    --styles-path: oneof<string, nothing>
    --collection: oneof<string, nothing>
    --format: oneof<string, nothing>
]: nothing -> nothing {
    if $format != null and $format not-in ["table", "json"] {
        fail $"bad_arguments: --format must be table or json, not ($format)."
    }
    if ([$dry_run $yes $check] | where {|flag| $flag } | length) > 1 {
        fail "bad_arguments: Pass one of --dry-run, --yes, and --check."
    }
    let chosen = ($format | default (if (is-terminal --stdout) { "table" } else { "json" }))
    let options = {allow_conflicts: $allow_conflicts, config: $config, styles_path: $styles_path, collection: $collection}
    if not ($dry_run or $yes or $check) {
        if $chosen != "table" or not (interactive) {
            fail "confirmation_required: There is no terminal to ask on before vale-sync writes. Pass --yes to write, or --dry-run to see the plan."
        }
        try { sync-interactively $options } catch {|error| fail $error.msg }
        return
    }
    let plan = try {
        check vale-sync --dry-run=$dry_run --check=$check --allow-conflicts=$allow_conflicts --config $config --styles-path $styles_path --collection $collection
    } catch {|error| fail $error.msg }
    if $plan == null { return }
    if $dry_run {
        if $chosen == "json" { print ($plan | reject applied | to json --raw) } else { show-plan ($plan | reject applied) }
        return
    }
    if $check {
        let terms = ($plan.styles_path | path join Terms)
        if $format == "json" { print ($plan | reject applied | to json --raw) }
        if $plan.current {
            check note vale-sync $"($terms) matches the term base, and every section of ($plan.config) that names styles includes Terms."
            return
        }
        let differences = ([
            (if not $plan.rules_current { $"($terms) differs from the term base" })
            (if ($plan.config_changes | is-not-empty) { $"($plan.config) needs (check count ($plan.config_changes | length) 'change'): see `promptless-terms vale-sync --dry-run`" })
        ] | compact | str join ", and ")
        check note vale-sync $"($differences). Run `promptless-terms vale-sync --yes` to update it."
        exit 3
    }
    if $format == "json" { print ($plan | to json --raw) }
    report-sync $plan
}
