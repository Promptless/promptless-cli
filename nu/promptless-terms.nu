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
#
# Each command gets its credential from `promptless auth token`, so the `promptless` CLI must be on
# PATH and signed in. A failure is an error whose message starts with its code, such as
# `auth_failed: ...`, the same code the `promptless-error:` line of the CLI names.

use lint.nu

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

# Call the Promptless API with the credential `auth` and return the parsed body, or raise the
# error it answers with. With --raw, the body is returned as text.
def call [
    auth: record
    method: string
    path: string
    body?: any
    --content-type: string = "application/json"
    --raw
]: nothing -> any {
    let url = $"($auth.api_base_url)/v1($path)"
    let headers = {Authorization: $"Bearer ($auth.token)"}
    let response = try {
        match $method {
            "GET" => (http get --full --allow-errors --raw=$raw --headers $headers $url)
            "POST" => (http post --full --allow-errors --headers $headers --content-type $content_type $url ($body | default ""))
            "PATCH" => (http patch --full --allow-errors --headers $headers --content-type $content_type $url ($body | default ""))
        }
    } catch {|error|
        error make {msg: $"network_error: Promptless could not be reached at ($auth.api_base_url): ($error.msg)"}
    }
    let body = if ($response.body | describe) == "binary" { $response.body | decode utf-8 } else { $response.body }
    if $response.status >= 300 {
        let parsed = if $raw { try { $body | from json } catch { $body } } else { $body }
        error make {msg: (failure ($response | update body $parsed))}
    }
    $body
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

# Check files against the term base's approved entries, as Promptless's agents do: manni renders
# them into a Vale style named Terms, and Vale applies that style alone. Returns one row per alert:
# file, line, column, severity, check, message, and match. Notes about what was checked go to
# stderr. Vale and manni come from PROMPTLESS_VALE and PROMPTLESS_MANNI, else from PATH; the
# promptless-terms command sets both, downloading each on first use.
export def lint [
    ...paths: string                       # Files to check whole, instead of --base
    --base: oneof<string, nothing>         # Check the files changed since the merge base of this ref and HEAD, and the uncommitted ones
    --all-lines                            # With --base, keep alerts on every line of those files, not only on changed lines
    --collection: oneof<string, nothing>   # The doc collection the repository is, such as acme/docs, or "" for none. Defaults to the one origin names.
]: nothing -> table {
    if ($base == null) == ($paths | is-empty) {
        error make {msg: "bad_arguments: Pass --base <ref> to check the changes on this branch, or the files to check, but not both. Run `promptless-terms lint --help`."}
    }
    let targets = if $base != null { changed-targets $base } else { path-targets $paths }
    let files = ($targets.files | where {|file| readable $file })
    if ($files | is-empty) {
        note (if $base != null { $"no changed files that lint checks since the merge base with ($base)." } else { "no files that lint checks." })
        return []
    }
    let tbx = (call (credential) GET "/term-export?format=tbx3&review_status=approved" --raw)
    if not ($tbx | str contains "<conceptEntry") {
        note "the term base has no approved entries, so there is nothing to check. Approve entries on the Promptless dashboard's Terms page."
        return []
    }
    let collection = (choose-collection $collection $targets.repo $tbx)
    let work = (mktemp --directory --tmpdir "promptless-terms-lint.XXXXXX")
    let result = try {
        check $files $targets.cwd $tbx $collection $work
    } catch {|error|
        rm --recursive --force $work
        error make {msg: $error.msg}
    }
    rm --recursive --force $work
    if $result == null {
        note (if $collection == null {
            "manni wrote no Terms rules from the approved entries, so there is nothing to check."
        } else {
            $"no approved entries apply to the collection ($collection). Pass --collection with the repository's collection name in promptless.yaml, or --collection \"\" for every entry."
        })
        return []
    }
    let scope = if $collection == null { "every collection" } else { $"the collection ($collection)" }
    let count = if ($files | length) == 1 { "1 file" } else { $"($files | length) files" }
    note $"checked ($count) with the approved entries for ($scope)."
    $result | lint alerts (if $all_lines { null } else { $targets.changed })
}

# Write a lint note to stderr.
def note [message: string]: nothing -> nothing {
    print --stderr $"promptless-terms lint: ($message)"
}

# The top of the Git repository around the working directory, or null outside one.
def repository []: nothing -> oneof<string, nothing> {
    if (which git | is-empty) { return null }
    let result = (^git rev-parse --show-toplevel | complete)
    if $result.exit_code == 0 { $result.stdout | str trim } else { null }
}

# Run git in `repo` and return its stdout, or raise `code` with git's reason.
def --wrapped git-in [repo: string, code: string, ...args: string]: nothing -> string {
    let result = (^git -C $repo ...$args | complete)
    if $result.exit_code != 0 {
        error make {msg: $"($code): git ($args | str join ' ') failed: ($result.stderr | str trim)"}
    }
    $result.stdout
}

# The files that changed since the merge base of `base` and HEAD, as paths from the top of the
# repository: committed, staged, and unstaged changes to tracked files, and untracked files.
# `changed` holds the lines each one added or changed, as null for an untracked file, which is
# new on every line.
def changed-targets [base: string]: nothing -> record {
    let repo = (repository)
    if $repo == null {
        error make {msg: "not_a_git_repo: lint --base checks the changes on a Git branch. Run it inside the repository, or pass the files to check."}
    }
    let commit = (^git -C $repo rev-parse --verify --quiet $"($base)^{commit}" | complete)
    if $commit.exit_code != 0 {
        error make {msg: $"unknown_base_ref: Git has no commit named ($base). Fetch it first, for example with `git fetch origin main`, and pass origin/main."}
    }
    let merge_base = (^git -C $repo merge-base ($commit.stdout | str trim) HEAD | complete)
    if $merge_base.exit_code != 0 {
        error make {msg: $"unknown_base_ref: ($base) and HEAD share no commit. In a shallow clone, fetch more history, such as with fetch-depth: 0 in actions/checkout."}
    }
    let since = ($merge_base.stdout | str trim)
    let diff = [-c core.quotePath=false diff --no-ext-diff --no-textconv --no-color --find-renames --diff-filter=ACMR --src-prefix=a/ --dst-prefix=b/]
    let tracked = (git-in $repo internal_error ...$diff --name-only -z $since | split row (char nul) | compact --empty)
    let untracked = (git-in $repo internal_error ls-files -z --others --exclude-standard | split row (char nul) | compact --empty)
    let files = ($tracked | append $untracked | uniq | where {|file|
        (lint format-of $file) != null and (($repo | path join $file) | path type) == "file"
    })
    let ranges = (git-in $repo internal_error ...$diff -U0 $since | lint diff-ranges)
    let changed = ($files | each {|file|
        {file: $file, ranges: (if $file in $untracked { null } else { ($ranges | where file == $file).0?.ranges? | default [] })}
    })
    {cwd: $repo, repo: $repo, files: $files, changed: $changed}
}

# The given files, whole, as paths from the working directory. Each must be a file.
def path-targets [paths: list<string>]: nothing -> record {
    for path in $paths {
        let kind = ($path | path type)
        if $kind == null { error make {msg: $"bad_arguments: There is no file at ($path)."} }
        if $kind == "dir" { error make {msg: $"bad_arguments: ($path) is a directory. Pass files, such as docs/**/*.md."} }
    }
    let files = ($paths | uniq | where {|path|
        if (lint format-of $path) != null { return true }
        note $"skipped ($path): lint checks only ($lint.FORMATS.extension | each {|extension| $'.($extension)' } | str join ', ') files."
        false
    })
    {cwd: $env.PWD, repo: (repository), files: $files, changed: null}
}

# Whether Vale can read `file`: its format needs no helper program, or the helper is on PATH.
# Vale stops on a file whose helper is missing, so lint skips that file with a note instead.
def readable [file: string]: nothing -> bool {
    let format = (lint format-of $file)
    if ($format.helpers | is-empty) or ($format.helpers | any {|helper| which $helper | is-not-empty }) { return true }
    note $"skipped ($file): Vale needs ($format.reader) on PATH to read .($format.extension) files."
    false
}

# The doc collection whose entries apply: `given`, where "" names none, or the one the repository's
# origin remote names. A name that matches one in the term base but for case takes its spelling.
def choose-collection [given: oneof<string, nothing>, repo: oneof<string, nothing>, tbx: string]: nothing -> oneof<string, nothing> {
    let named = if $given != null {
        $given
    } else if $repo != null {
        let remote = (^git -C $repo remote get-url origin | complete)
        if $remote.exit_code == 0 { lint remote-collection $remote.stdout } else { null }
    } else {
        null
    }
    if ($named | is-empty) { return null }
    ($tbx | lint tbx-collections | where {|name| ($name | str lowercase) == ($named | str lowercase) }).0? | default $named
}

# The binary to run for `tool`: `named`, the value of the environment variable `variable`, else
# the tool on PATH.
def tool [tool: string, named: oneof<string, nothing>, variable: string, code: string]: nothing -> string {
    if ($named | is-not-empty) {
        if (which $named | is-empty) {
            error make {msg: $"($code): ($variable) names ($named), which is not a program lint can run."}
        }
        return $named
    }
    if (which $tool | is-empty) {
        error make {msg: $"($code): lint needs ($tool). Run it as the promptless-terms command, which downloads it, or put ($tool) on PATH, or set ($variable)."}
    }
    $tool
}

# Render `tbx` into the Terms style and check `files` with it, from `cwd`, in the scratch directory
# `work`. Returns Vale's JSON output, or null when no entry applies to `collection`.
def check [files: list<string>, cwd: string, tbx: string, collection: oneof<string, nothing>, work: string]: nothing -> oneof<record, nothing> {
    let term_base = ($work | path join terminology.tbx)
    let styles = ($work | path join styles)
    let scratch = ($work | path join manni)
    let home = ($work | path join home)
    mkdir $scratch $home
    $tbx | save $term_base
    # An empty config, so no manni.config.yaml around the user changes the rules.
    "term: {}\n" | save ($scratch | path join manni.config.yaml)
    let manni = (tool manni $env.PROMPTLESS_MANNI? PROMPTLESS_MANNI manni_unavailable)
    let subset = if $collection == null { [] } else { [--project-subset $collection] }
    let rendered = do {
        cd $scratch
        $env.HOME = $home
        $env.XDG_CONFIG_HOME = $home
        $env.XDG_DATA_HOME = $home
        ^$manni term write $term_base --no-color -c manni.config.yaml --allow-empty -f vale -o $"($styles)/" ...$subset | complete
    }
    if $rendered.exit_code != 0 {
        let reason = ($rendered.stderr | default "" | str trim | str replace --regex '^manni: ' '')
        error make {msg: $"manni_failed: manni could not render the term base into Vale rules: ($reason)"}
    }
    if not ($styles | path join Terms | path exists) { return null }

    let config = ($work | path join vale.ini)
    lint vale-config $styles | save $config
    let vale = (tool vale $env.PROMPTLESS_VALE? PROMPTLESS_VALE vale_unavailable)
    # Vale reads only this config: no VALE_* setting, global config, or .vale.ini in the repository.
    let checked = do {
        cd $cwd
        hide-env --ignore-errors ...($env | columns | where {|name| $name starts-with "VALE_" })
        $env.HOME = $home
        $env.XDG_CONFIG_HOME = $home
        $env.XDG_DATA_HOME = $home
        ^$vale --no-global $"--config=($config)" --output=JSON -- ...$files | complete
    }
    if $checked.exit_code not-in [0, 1] {
        let reported = (try { ($checked.stdout | from json).Text } catch { $checked.stderr | default "" | str trim })
        error make {msg: $"vale_failed: Vale stopped: ($reported)"}
    }
    $checked.stdout | from json
}
