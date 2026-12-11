# Read, propose, and revise terms in your organization's Promptless term base, from nushell.
#
# `promptless-terms module-path` prints where this module is. Import it with `use` and that path,
# for example in your config.nu:
#
#   use /path/to/promptless-terms.nu
#   promptless-terms list --status proposed | where open_question != null
#   open terms.csv | promptless-terms propose --dry-run | where outcome == skipped
#   {sources: []} | promptless-terms revise api-key
#
# Each command gets its credential from `promptless auth token`, so the `promptless` CLI must be on
# PATH and signed in. A failure is an error whose message starts with its code, such as
# `auth_failed: ...`, the same code the `promptless-error:` line of the CLI names.

# The credential `promptless auth token` prints: token, api_base_url, org_id, expires_at.
def credential []: nothing -> record {
    if (which promptless | is-empty) {
        error make {msg: "promptless_cli_missing: promptless-terms needs the promptless CLI on PATH. Install it with `npm install -g @promptless/cli`, then run `promptless login`."}
    }
    let result = (^promptless auth token | complete)
    if $result.exit_code != 0 {
        let line = ($result.stderr | lines | where {|line| $line starts-with "promptless-error: " } | first)
        if $line == null {
            error make {msg: $"auth_failed: promptless auth token failed: ($result.stderr | str trim)"}
        }
        let failure = ($line | str substring 18.. | from json)
        error make {msg: $"($failure.code): ($failure.message)"}
    }
    $result.stdout | from json
}

# The error a response answers with, as `code: message`.
def failure [response: record]: nothing -> string {
    let body = $response.body
    let code = if $response.status == 401 { "auth_failed" } else if ($body | describe | str starts-with "record") and ($body.error? != null) { $body.error } else { "api_error" }
    let message = if ($body | describe | str starts-with "record") and ($body.message? != null) { $body.message } else { $"Promptless answered ($response.status)." }
    $"($code): ($message)"
}

# Call the Promptless API with the credential `auth` and return the parsed body, or raise the error it answers with.
def call [
    auth: record
    method: string
    path: string
    body?: any
    --content-type: string = "application/json"
]: nothing -> any {
    let url = $"($auth.api_base_url)/v1($path)"
    let headers = {Authorization: $"Bearer ($auth.token)"}
    let response = try {
        match $method {
            "GET" => (http get --full --allow-errors --headers $headers $url)
            "POST" => (http post --full --allow-errors --headers $headers --content-type $content_type $url ($body | default ""))
            "PATCH" => (http patch --full --allow-errors --headers $headers --content-type $content_type $url ($body | default ""))
        }
    } catch {|error|
        error make {msg: $"network_error: Promptless could not be reached at ($auth.api_base_url): ($error.msg)"}
    }
    if $response.status >= 300 {
        error make {msg: (failure $response)}
    }
    $response.body
}

# The query string of the given parameters, leaving out each one that is null or false.
def query [params: record]: nothing -> string {
    let kept = ($params | transpose key value | where {|param| $param.value != null and $param.value != false })
    if ($kept | is-empty) { return "" }
    $"?($kept | transpose --header-row --as-record | url build-query)"
}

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

# Revise one entry that is still proposed: set the fields the input names and leave the others.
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
