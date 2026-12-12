# The promptless-terms command line. The promptless-terms launcher runs this script with nushell,
# after it answers --help itself. Each subcommand runs the module command of the same name and
# prints the result: a table on a terminal, JSON lines otherwise, or the --format the caller names.
# A failure prints one `promptless-error:` JSON line on stderr and exits 1. lint exits 3 when it
# finds an error-level alert.

use promptless-terms.nu
use lint.nu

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
    --dry-run
    --input-format: oneof<string, nothing>
    --format: oneof<string, nothing>
]: string -> nothing {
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

def "main lint" [
    ...paths: string
    --base: oneof<string, nothing>
    --all-lines
    --collection: oneof<string, nothing>
    --format: oneof<string, nothing>
]: nothing -> nothing {
    if $format != null and $format not-in ["table", "json", "csv", "tsv", "github"] {
        fail $"bad_arguments: --format must be table, json, csv, tsv, or github, not ($format)."
    }
    let alerts = try {
        promptless-terms lint ...$paths --base $base --all-lines=$all_lines --collection $collection
    } catch {|error| fail $error.msg }
    if $format == "github" {
        $alerts | lint github-annotations | each {|line| print $line } | ignore
    } else if ($alerts | is-not-empty) {
        emit $alerts $format
    }
    exit (if ($alerts | any {|alert| $alert.severity == "error" }) { 3 } else { 0 })
}
