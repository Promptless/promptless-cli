# The work of `promptless-terms lint` and `promptless-terms vale-sync`: export the term base's
# approved entries, render them into the Vale style Terms with manni, and check files with Vale or
# write the style into the repository's own Vale setup. promptless-terms.nu and the CLI script use
# it; it is not part of the module's interface. Like lint.nu, this file reads values with cell
# paths, since promptless-terms.nu exports a command named `get`.

use api.nu [credential call]
use lint.nu
use valeconf.nu

# Write a note from `command` to stderr.
export def note [command: string, message: string]: nothing -> nothing {
    print --stderr $"promptless-terms ($command): ($message)"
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
        error make {msg: $"unknown_base_ref: ($base) and HEAD share no commit. In a shallow clone, fetch more history, such as with `git fetch --unshallow`."}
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
        note lint $"skipped ($path): lint checks only ($lint.FORMATS.extension | each {|extension| $'.($extension)' } | str join ', ') files."
        false
    })
    {cwd: $env.PWD, repo: (repository), files: $files, changed: null}
}

# Whether Vale can read `file`: its format needs no helper program, or the helper is on PATH.
# Vale stops on a file whose helper is missing, so lint skips that file with a note instead.
def readable [file: string]: nothing -> bool {
    let format = (lint format-of $file)
    if ($format.helpers | is-empty) or ($format.helpers | any {|helper| which $helper | is-not-empty }) { return true }
    note lint $"skipped ($file): Vale needs ($format.reader) on PATH to read .($format.extension) files."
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

# The binary to run for `tool`: the value of the environment variable `variable`; else the one
# the resolver command in PROMPTLESS_TERMS_RESOLVER finds, downloading or installing it on first
# use, when the promptless-terms launcher set that variable; else the tool on PATH. A failure
# raises `code`. A run finds each tool once, when it first needs it, and passes the binary on.
def tool [tool: string, variable: string, code: string]: nothing -> string {
    let named = ($env | transpose name value | where name == $variable).0?.value?
    if ($named | is-not-empty) {
        if (which $named | is-empty) {
            error make {msg: $"($code): ($variable) names ($named), which is not a program promptless-terms can run."}
        }
        return $named
    }
    let resolver = ($env.PROMPTLESS_TERMS_RESOLVER? | default "")
    if ($resolver | is-not-empty) {
        # The resolver prints one JSON line, {path} or {error}, and its progress goes to stderr as it runs.
        let command = ($resolver | from json)
        let found = try { ^($command | first) ...($command | skip 1) $tool | from json } catch {|error|
            error make {msg: $"($code): promptless-terms could not look for ($tool): ($error.msg)"}
        }
        if $found.path? == null { error make {msg: $"($code): ($found.error)"} }
        return $found.path
    }
    if (which $tool | is-empty) {
        error make {msg: $"($code): promptless-terms needs ($tool). Run it as the promptless-terms command, which downloads it, or put ($tool) on PATH, or set ($variable)."}
    }
    $tool
}

# The term base's approved entries as TBX.
def approved-tbx []: nothing -> string {
    call (credential) GET "/term-export?format=tbx3&review_status=approved" --raw
}

# Whether a TBX term base has any entry.
def has-entries [tbx: string]: nothing -> bool {
    $tbx | str contains "<conceptEntry"
}

# The note for a term base without approved entries.
const NO_APPROVED = "the term base has no approved entries, so there is nothing to check. Approve entries on the Promptless dashboard's Terms page."

# The note for a collection no entry applies to.
def no-rules [collection: oneof<string, nothing>]: nothing -> string {
    if $collection == null {
        "manni wrote no Terms rules from the approved entries."
    } else {
        $"no approved entries apply to the collection ($collection). Pass --collection with the repository's collection name in promptless.yaml, or --collection \"\" for every entry."
    }
}

# Render `tbx` into the Terms style under `work`/styles with the manni binary `manni`, keeping the
# entries for `collection`. Returns the Terms directory, or null when no entry applies.
def render [tbx: string, collection: oneof<string, nothing>, work: string, manni: string]: nothing -> oneof<string, nothing> {
    let term_base = ($work | path join terminology.tbx)
    let styles = ($work | path join styles)
    let scratch = ($work | path join manni)
    let home = ($work | path join home)
    mkdir $scratch $home
    $tbx | save $term_base
    # An empty config, so no manni.config.yaml around the user changes the rules.
    "term: {}\n" | save ($scratch | path join manni.config.yaml)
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
    let terms = ($styles | path join Terms)
    if (valeconf rule-files $terms | is-empty) { null } else { $terms }
}

# Run the Vale binary `vale` from `cwd` with `config` alone on `files`, and return its JSON
# output. Vale reads no VALE_* setting and no global config. `shown` names the team's config in a
# failure, or is null for lint's own.
def run-vale [vale: string, config: string, cwd: string, files: list<string>, home: string, shown: oneof<string, nothing>]: nothing -> record {
    mkdir $home
    let checked = do {
        cd $cwd
        hide-env --ignore-errors ...($env | columns | where {|name| $name starts-with "VALE_" })
        $env.HOME = $home
        $env.XDG_CONFIG_HOME = $home
        $env.XDG_DATA_HOME = $home
        ^$vale --no-global $"--config=($config)" --minAlertLevel=suggestion --output=JSON -- ...$files | complete
    }
    if $checked.exit_code not-in [0, 1] {
        let reported = (try { ($checked.stdout | from json).Text } catch { $checked.stderr | default "" | str trim })
        let hint = if $shown == null { "" } else { $" with your Vale config ($shown). When it names a style or package that isn't there, run `vale sync`." }
        error make {msg: $"vale_failed: Vale stopped($hint): ($reported)"}
    }
    $checked.stdout | from json
}

# `count` of `noun`, as "1 file" or "2 files".
export def count [count: int, noun: string]: nothing -> string {
    if $count == 1 { $"1 ($noun)" } else { $"($count) ($noun)s" }
}

# The number of lines `changed` marks in `files`: each range's lines, and every line of a file
# whose ranges are null.
def changed-lines [files: list<string>, changed: table, cwd: string]: nothing -> int {
    $files | each {|file|
        let ranges = ($changed | where file == $file).0?.ranges?
        if $ranges == null {
            open --raw ($cwd | path join $file) | lines | length
        } else {
            $ranges | each {|range| $range.end - $range.start + 1 } | append 0 | math sum
        }
    } | append 0 | math sum
}

# `word` as one word of a POSIX shell command: as it is when it holds only characters the shell
# leaves alone, and in single quotes otherwise.
def shell-word [word: string]: nothing -> string {
    if $word =~ '^[A-Za-z0-9_./@%+=:,-]+$' { $word } else { $"'($word | str replace --all "'" "'\\''")'" }
}

# The commands for the config `setup`, as {preview, execute, vale}: the vale-sync preview and
# write, and the `vale` run that checks with that config. They are plain when vale-sync and Vale
# find that config from the working directory itself, which `own` is, and otherwise name it with
# --config, or cd into its directory first.
def sync-commands [setup: record, own: oneof<string, nothing>]: nothing -> record {
    if $own != null and (valeconf located $own) == $setup.path {
        return {preview: "promptless-terms vale-sync --dry-run", execute: "promptless-terms vale-sync --execute", vale: "vale ."}
    }
    let config = (shell-word (valeconf relative-located $env.PWD $setup.path))
    {
        preview: $"promptless-terms vale-sync --config ($config) --dry-run"
        execute: $"promptless-terms vale-sync --config ($config) --execute"
        vale: $"cd (shell-word (valeconf relative $env.PWD $setup.directory)) && vale ."
    }
}

# How lint runs with one Vale setup, or null for none: mode (vale_config or standalone), terms
# (synced or standalone), next (the next step as a command) and next_note (as a sentence), and
# the warnings that say why lint ran without the team's config. `own` is the config vale-sync and
# Vale find from the working directory, which the commands in next and the warnings need not name.
def lint-plan [setup: oneof<record, nothing>, top: string, own: oneof<string, nothing>]: nothing -> record {
    if $setup == null {
        return {
            mode: standalone
            terms: standalone
            next: "promptless-terms vale-sync --help"
            next_note: "to keep checking terms in your editor and in CI, set up Vale (https://vale.sh) and run `promptless-terms vale-sync --execute`, which adds the term base to it."
            warnings: []
        }
    }
    let sync = (sync-commands $setup $own)
    # A synced style no section applies checks nothing, so lint runs as for a missing one.
    let state = if $setup.state == "synced" and not (valeconf applies-terms $setup) { "missing" } else { $setup.state }
    match $state {
        "synced" => {
            {
                mode: vale_config
                terms: synced
                next: $sync.vale
                next_note: "your Vale setup applies the Terms style, so `vale` checks these terms in your editor and in CI too."
                warnings: []
            }
        }
        "foreign" => {
            let reason = (valeconf name-taken $setup $top | str replace --regex '^[a-z_]+: ' '')
            {
                mode: standalone
                terms: standalone
                next: null
                next_note: null
                warnings: [{code: terms_style_name_taken, message: $"lint checked the term base alone, without your Vale config. ($reason)", next: null}]
            }
        }
        _ => {
            {
                mode: standalone
                terms: standalone
                next: $sync.preview
                next_note: null
                warnings: [{
                    code: terms_style_not_synced
                    message: $"This repository has a Vale config \(($setup.shown)) without the Terms style, so lint checked the term base alone, without your Vale config. Add your term base to your Vale setup, so `vale`, your editor, and CI check it: run `($sync.preview)` to see the change, then `($sync.execute)`."
                    next: $sync.preview
                }]
            }
        }
    }
}

# The files grouped by the Vale config each is checked with, the one `vale` uses for it. Vale
# finds its config from the working directory alone, so when there is one there, `own`, every
# file uses it. Otherwise each file uses its nearest config, the one Vale finds when run from the
# file's directory, up to the top of the repository `top`. One row per config, with setup (null
# for the files without one), plan, and files, ordered by the configs' paths, with the files
# without one last. `cwd` is the directory the files are named from.
def config-groups [files: list<string>, cwd: string, top: string, own: oneof<string, nothing>]: nothing -> table {
    if $own != null and ($files | is-not-empty) {
        let setup = (valeconf setup $own $top)
        return [{setup: $setup, plan: (lint-plan $setup $top $own), files: $files}]
    }
    let directories = ($files | each {|file| $cwd | path join $file | path dirname } | uniq
        | each {|directory| {directory: $directory, config: (valeconf find-config $directory $top | default "")} })
    let keyed = ($files | each {|file|
        let directory = ($cwd | path join $file | path dirname)
        {file: $file, config: ($directories | where directory == $directory).0.config}
    })
    let groups = ($keyed | each {|row| $row.config } | uniq | each {|config|
        let setup = if $config == "" { null } else { valeconf setup $config $top }
        {setup: $setup, plan: (lint-plan $setup $top $own), files: ($keyed | where config == $config | each {|row| $row.file })}
    })
    $groups | where setup != null | sort-by {|group| $group.setup.shown } | append ($groups | where setup == null)
}

# The summary fields that describe how lint ran with the Vale configs of `groups`: configs, one
# {config, mode, terms, files} per group, and mode, config, terms, and next for the whole run. For
# one group they are its own. For several, mode and terms are the value every group shares, or
# `mixed`, config is null, and next is the next step of the first group that warns, else of the
# first group that has one.
def describe-groups [groups: table]: nothing -> record {
    let configs = ($groups | each {|group|
        {config: (if $group.setup == null { null } else { $group.setup.shown }), mode: $group.plan.mode, terms: $group.plan.terms, files: ($group.files | length)}
    })
    let shared = {|values| let distinct = ($values | uniq); if ($distinct | length) == 1 { $distinct.0 } else { "mixed" } }
    let warned = ($groups | where {|group| ($group.plan.warnings | is-not-empty) and $group.plan.next != null })
    let next = if ($warned | is-not-empty) { $warned.0.plan.next } else { ($groups | where {|group| $group.plan.next != null }).0?.plan?.next? }
    {
        mode: (do $shared $configs.mode)
        config: (if ($configs | length) == 1 { $configs.0.config } else { null })
        terms: (do $shared $configs.terms)
        next: $next
        configs: $configs
    }
}

# Check files against the term base's approved entries. Returns alerts (one row per alert:
# file, line, column, severity, check, message, and match), report (the lines that say what lint
# checked and what to do next), warnings (each with code, message, and next), summary (the
# record of the `promptless-summary:` line). Notes on files lint skips go to stderr as it
# runs.
export def lint-run [
    paths: list<string>
    base: oneof<string, nothing>
    all_lines: bool
    given_collection: oneof<string, nothing>
]: nothing -> record {
    if ($base == null) == ($paths | is-empty) {
        error make {msg: "bad_arguments: Pass --base <ref> to check the changes on this branch, or the files to check, but not both. Run `promptless-terms lint --help`."}
    }
    let targets = if $base != null { changed-targets $base } else { path-targets $paths }
    let files = ($targets.files | where {|file| readable $file })
    let top = ($targets.repo | default $env.PWD)
    let own = (valeconf find-config $env.PWD $top)
    let groups = (config-groups $files $targets.cwd $top $own)
    # Without files, the summary describes the config found from the working directory.
    let described = if ($groups | is-empty) {
        let setup = if $own == null { null } else { valeconf setup $own $top }
        describe-groups [{setup: $setup, plan: (lint-plan $setup $top $own), files: []}] | merge {configs: []}
    } else {
        describe-groups $groups
    }
    let lines = if $base == null or $all_lines { null } else { changed-lines $files $targets.changed $targets.cwd }
    let summary = {
        mode: $described.mode
        config: $described.config
        terms: $described.terms
        collection: null
        entries: 0
        files: ($files | length)
        lines: $lines
        alerts: 0
        errors: 0
        next: $described.next
        configs: $described.configs
    }
    let empty = {alerts: [], warnings: [], summary: $summary}
    if ($files | is-empty) {
        return ($empty | insert report [(if $base != null { $"no changed files that lint checks since the merge base with ($base)." } else { "no files that lint checks." })])
    }
    let tbx = (approved-tbx)
    if not (has-entries $tbx) {
        return ($empty | insert report [$NO_APPROVED])
    }
    let collection = (choose-collection $given_collection $targets.repo $tbx)
    let entry_rows = ($tbx | valeconf tbx-entries $collection)
    let entries = ($entry_rows | length)
    let work = (mktemp --directory --tmpdir "promptless-terms-lint.XXXXXX")
    let result = try {
        check $groups $targets $tbx $collection $entry_rows $top $own $work
    } catch {|error|
        rm --recursive --force $work
        error make {msg: $error.msg}
    }
    rm --recursive --force $work
    let summary = ($summary | merge {collection: $collection, entries: $entries})
    if $result == null {
        return ($empty | merge {summary: $summary} | insert report [(no-rules $collection)])
    }
    let groups = $result.groups
    let alerts = ($result.output | lint alerts (if $all_lines { null } else { $targets.changed }) | where {|alert| $alert.check starts-with "Terms." })
    let errors = ($alerts | where severity == error | length)
    let warnings = ($alerts | where severity != error | length)
    let scope = if $collection == null { "every collection" } else { $collection }
    let checked = if $lines == null { count ($files | length) file } else { $"(count ($files | length) file) \((count $lines 'changed line'))" }
    let used = ($groups | where {|group| $group.plan.mode == "vale_config" })
    let alone = ($groups | where {|group| $group.plan.mode == "standalone" } | each {|group| $group.files } | flatten | length)
    let setup_used = if ($used | is-empty) { "" } else if ($groups | length) == 1 { $" with your Vale config ($used.0.setup.shown)" } else {
        let configs = ($used | each {|group| $"($group.setup.shown) \((count ($group.files | length) file))" } | str join ", ")
        let alone_text = if $alone > 0 { $" and the Terms style alone \((count $alone file))" } else { "" }
        $" with your Vale (if ($used | length) == 1 { 'config' } else { 'configs' }) ($configs)($alone_text)"
    }
    let found_text = if ($alerts | is-empty) { "no alerts" } else {
        [(if $errors > 0 { count $errors 'error' }) (if $warnings > 0 { count $warnings 'warning' })] | compact | str join ", "
    }
    let described = (describe-groups $groups)
    # The note on files under no Vale config says to set Vale up, so it is left out once a file has one.
    let noted = if ($groups | any {|group| $group.setup != null }) { $groups | where setup != null } else { $groups }
    {
        alerts: $alerts
        report: ([$"checked ($checked) against (count $entries 'approved term') for ($scope)($setup_used): ($found_text)."] | append ($noted | each {|group| $group.plan.next_note } | compact | uniq))
        warnings: ($groups | each {|group| $group.plan.warnings } | flatten)
        summary: ($summary | merge {terms: $described.terms, next: $described.next, configs: $described.configs, alerts: ($alerts | length), errors: $errors})
    }
}

# Render the term base once, and run Vale on the files of each of `groups`: once with lint's own
# config for every file of a standalone group, and once with the team's config for each group
# with a synced Terms style. `entries` are the term base's entries for `collection`, and `top`
# the repository. Returns {output, groups}, with each group's plan as it ran, or null when no
# entry applies to `collection`.
def check [groups: table, targets: record, tbx: string, collection: oneof<string, nothing>, entries: table, top: string, own: oneof<string, nothing>, work: string]: nothing -> oneof<record, nothing> {
    let fresh = (render $tbx $collection $work (tool manni PROMPTLESS_MANNI manni_unavailable))
    if $fresh == null { return null }
    let vale = (tool vale PROMPTLESS_VALE vale_unavailable)
    let home = ($work | path join home)
    let alone = ($groups | where {|group| $group.plan.mode == "standalone" } | each {|group| $group.files } | flatten)
    mut output = {}
    if ($alone | is-not-empty) {
        let config = ($work | path join vale.ini)
        lint vale-config ($fresh | path dirname) | save $config
        $output = (run-vale $vale $config $targets.cwd $alone $home null)
    }
    mut checked = []
    for group in ($groups | enumerate) {
        if $group.item.plan.mode == "standalone" {
            $checked = ($checked | append $group.item)
            continue
        }
        let ran = (check-with-config $group.item $targets $fresh $entries $top $vale $home $own ($work | path join $"team-($group.index)"))
        $output = ($output | merge $ran.output)
        $checked = ($checked | append ($group.item | merge {plan: $ran.plan}))
    }
    {output: $output, groups: $checked}
}

# Run Vale with the team's config on the files of `group`, which has a synced Terms style. A
# synced style older than the fresh render in `fresh` is checked from a copy of the StylesPath in
# `work` that holds the fresh render, and the plan gains the terms_style_stale warning. The plan
# also gains a vocab_accepts_avoided_term warning for each term to avoid in `entries` that the
# config's vocabularies accept, which Vale then never reports, and its next step becomes the
# vale-sync preview, which lists them. Returns {output, plan}.
def check-with-config [group: record, targets: record, fresh: string, entries: table, top: string, vale: string, home: string, own: oneof<string, nothing>, work: string]: nothing -> record {
    let setup = $group.setup
    let sync = (sync-commands $setup $own)
    let accepted = (valeconf vocabulary-conflicts $entries $setup.styles (vocabularies-of (resolved-config $vale $setup)) $top
        | where code == vocab_accepts_avoided_term
        | each {|conflict| {code: $conflict.code, message: $"With your Vale config ($setup.shown), ($conflict.message)", next: $sync.preview} })
    let current = (valeconf digest $fresh) == (valeconf digest $setup.terms)
    let config = if $current { $setup.path } else {
        let styles = ($work | path join styles)
        mkdir $work
        cp --recursive $setup.styles $styles
        rm --recursive --force ($styles | path join Terms)
        cp --recursive $fresh ($styles | path join Terms)
        let styles_line = ($setup.rows | where section == null and key == "StylesPath").0.line
        let text = ($setup.text | lines | enumerate | each {|line| if $line.index + 1 == $styles_line { $"StylesPath = ($styles)" } else { $line.item } } | str join "\n")
        let config = ($work | path join vale.ini)
        $text | save $config
        $config
    }
    # Vale matches a section's glob against the path it is given, so the files are named from the
    # config's directory, where the team runs vale, and mapped back to lint's paths afterward.
    let named = ($group.files | each {|file| {file: $file, vale: (valeconf relative $setup.directory ($targets.cwd | path join $file))} })
    let output = (run-vale $vale $config $setup.directory $named.vale $home $setup.shown
        | transpose vale found
        | each {|found| {($named | where vale == $found.vale).0.file: $found.found} }
        | reduce --fold {} {|found, all| $all | merge $found })
    let plan = if $current { $group.plan } else {
        $group.plan | merge {
            terms: fresh_render
            next: $sync.preview
            next_note: null
            warnings: [{
                code: terms_style_stale
                message: $"The Terms style in (valeconf relative $targets.cwd $setup.terms), which your Vale config ($setup.shown) applies, differs from the term base, so lint checked with the current approved entries. Run `($sync.execute)` to update it, and commit it again if Git tracks it."
                next: $sync.preview
            }]
        }
    }
    let next = if ($accepted | is-empty) { $plan.next } else { $sync.preview }
    {output: $output, plan: ($plan | merge {next: $next, warnings: ($plan.warnings | append $accepted)})}
}

# The config of `setup` as Vale reads it, from `vale ls-config` with the Vale binary `vale`,
# which includes the sections and vocabularies of packages.
def resolved-config [vale: string, setup: record]: nothing -> record {
    let listed = do {
        cd $setup.directory
        ^$vale --no-global $"--config=($setup.path)" ls-config | complete
    }
    if $listed.exit_code != 0 {
        let reason = ($listed.stderr | default '' | ansi strip | str trim)
        error make {msg: $"vale_failed: Vale could not read ($setup.shown). When it names styles, packages, or vocabularies that aren't there yet, run `vale sync` first. Vale said: ($reason)"}
    }
    $listed.stdout | from json
}

# The vocabularies a config Vale resolved uses, in every section.
def vocabularies-of [resolved: record]: nothing -> list<string> {
    $resolved.Vocab? | default [] | append ($resolved.SVocab? | default {} | values | flatten)
}

# The codes of the problems --execute refuses to write with. A preview, --dry-run, and --check
# keep reading and comparing the config, report each as a warning, and mark the plan blocked.
export const REFUSALS = [config_outside_repo styles_path_outside_repo shared_config_styles_path]

# Raise the first of `refusals`, each a warning whose code is in REFUSALS, when `execute` is set.
def refuse [refusals: list<record>, execute: bool]: nothing -> nothing {
    if $execute and ($refusals | is-not-empty) { error make {msg: $"($refusals.0.code): ($refusals.0.message)"} }
}

# Preview by default, including for callers of the Nushell module.
export def vale-sync [
    --execute
    --dry-run
    --check
    --allow-conflicts
    --config: oneof<string, nothing>
    --styles-path: oneof<string, nothing>
    --collection: oneof<string, nothing>
]: nothing -> oneof<record, nothing> {
    if ([$dry_run $execute $check] | where {|flag| $flag } | length) > 1 {
        error make {msg: "bad_arguments: Pass only one of --dry-run, --execute (alias --yes), and --check."}
    }
    let preview = not ($execute or $check)
    let top = (repository)
    if $top == null {
        error make {msg: "not_a_git_repo: vale-sync writes into the Vale setup of a Git repository. Run it inside the repository."}
    }
    let config_path = if $config != null {
        if not (valeconf is-file $config) { error make {msg: $"bad_arguments: There is no Vale config at ($config)."} }
        if not (valeconf named-inside $config $top) { error make {msg: $"bad_arguments: ($config) is outside the repository. Pass a Vale config inside it."} }
        $config
    } else {
        valeconf find-config $env.PWD $top
    }
    if $config_path == null {
        error make {msg: "no_vale_config: There is no Vale config (.vale.ini) in this directory, its parents in the repository, or --config. `promptless-terms lint` checks terms without one. To keep checking terms with Vale, set up Vale (https://vale.sh/docs) and run vale-sync again."}
    }
    let setup = (valeconf setup $config_path $top --within-repo)
    # The config is named inside the repository, so one that is outside it is reached through a
    # link: the config, a link it leads to, or a directory on its path.
    let refusals = if (valeconf inside $setup.config $top) { [] } else {
        let named = if $config != null { $config } else { $setup.shown }
        [{code: config_outside_repo, message: $"The Vale config ($named) links to ($setup.config), outside the repository. vale-sync writes only inside the repository, so --execute refuses to write. Add Terms to that config yourself, or pass --config with a Vale config inside this repository.", next: null}]
    }
    refuse $refusals $execute
    if $setup.state == "foreign" and ($setup.terms == null or not (valeconf inside $setup.terms $top) or ($setup.terms | path type) != "dir") { error make {msg: (valeconf name-taken $setup $top)} }
    let styles_path = if $setup.styles == null {
        $styles_path | default $valeconf.DEFAULT_STYLES_PATH
    } else if $styles_path != null {
        error make {msg: $"bad_arguments: ($setup.shown) names its StylesPath already. Pass --styles-path only for a Vale config without one."}
    } else {
        null
    }
    let styles = if $styles_path == null { $setup.styles } else { valeconf real ($setup.directory | path join $styles_path) }
    let terms = ($styles | path join Terms)
    # A preview never reads a styles folder outside the repository, so it compares without one.
    let reachable = (valeconf inside $styles $top) and (valeconf inside $terms $top)
    let refusals = if $reachable { $refusals } else {
        let message = if not (valeconf inside $styles $top) {
            let fix = if $styles_path == null { $"Point StylesPath in ($setup.shown) at a directory in this repository." } else { "Pass --styles-path with a directory in this repository." }
            $"The styles directory ($styles) is outside the repository. vale-sync writes only inside the repository, so --execute refuses to write, and the preview leaves that directory out of its comparison. ($fix)"
        } else {
            $"The Terms directory in ($setup.shown)'s StylesPath leads outside the repository. vale-sync writes only inside the repository, so --execute refuses to write, and the preview leaves that directory out of its comparison. Make (valeconf relative $top $styles)/Terms a directory in this repository."
        }
        $refusals | append {code: styles_path_outside_repo, message: $message, next: null}
    }
    # Vale resolves StylesPath from the directory of the path it reads the config from, so each
    # path that reads this config must reach the styles folder vale-sync writes Terms into.
    let declared = if $styles_path != null { $styles_path } else { ($setup.rows | where section == null and key == "StylesPath").0.value }
    let folders = (valeconf readers $top $setup.config $setup.path | each {|reader|
        {reader: $reader, styles: (valeconf real ($reader | path dirname | path join $declared))}
    })
    let refusals = if ($folders.styles | uniq | length) == 1 { $refusals } else {
        let paths = ($folders | each {|folder| $"(valeconf relative-located $top $folder.reader) uses (valeconf relative $top $folder.styles)" } | str join ", ")
        let named = if $styles_path == null { "its StylesPath" } else { $"the StylesPath vale-sync adds, ($styles_path)," }
        $refusals | append {
            code: shared_config_styles_path
            message: $"Several paths in this repository read the Vale config file (valeconf relative $top $setup.config), and ($named) leads them to different styles folders: ($paths). vale-sync writes the Terms style into one folder, so `vale` would fail from the others, and --execute refuses to write. Give the config a StylesPath that leads to one folder from each of these paths, or pass --config with a Vale config that only one folder reads, such as a copy in place of a link."
            next: null
        }
    }
    refuse $refusals $execute
    let setup = ($setup | merge {marker: (if $reachable { valeconf marker-of $terms }), terms: $terms})
    let foreign = $reachable and ($terms | path exists) and $setup.marker == null
    if $foreign and not $preview {
        error make {msg: (valeconf name-taken ($setup | merge {terms: $terms}) $top)}
    }

    let vale = (tool vale PROMPTLESS_VALE vale_unavailable)
    # `vale ls-config` reads the StylesPath, so a plan without a reachable one goes without the
    # sections and vocabularies of packages.
    let resolved = if $reachable { resolved-config $vale $setup } else { {} }

    let tbx = (approved-tbx)
    let chosen = (choose-collection $collection $top $tbx)
    let entries = ($tbx | valeconf tbx-entries $chosen)
    if ($entries | is-empty) and $setup.marker == null and not $preview {
        note vale-sync (no-rules $chosen)
        return null
    }
    let manni = (tool manni PROMPTLESS_MANNI manni_unavailable)
    let work = (mktemp --directory --tmpdir "promptless-terms-vale-sync.XXXXXX")
    let result = try {
        sync-plan $setup $resolved $styles $styles_path $terms $reachable $tbx $chosen $entries $top $work $allow_conflicts $manni
    } catch {|error|
        rm --recursive --force $work
        error make {msg: $error.msg}
    }
    let plan = if ($refusals | is-empty) { $result.plan } else {
        $result.plan | merge {warnings: ($refusals | append $result.plan.warnings), blocked: true}
    }
    if not $execute or $plan.current {
        rm --recursive --force $work
        return ($plan | insert applied false)
    }
    if $plan.blocked {
        rm --recursive --force $work
        let edited = ($plan.warnings | where code == terms_style_edited).0?
        if $edited != null { error make {msg: $"terms_style_name_taken: ($edited.message)"} }
        let pairs = ($plan.conflicts | where blocks | each {|conflict| $conflict.message | str replace $" ($valeconf.DECIDE)" "" } | str join " ")
        let count = ($plan.conflicts | where blocks | length)
        let lead = if $count == 1 { "1 of your Vale rules contradicts the term base:" } else { $"($count) of your Vale rules contradict the term base:" }
        error make {msg: $"terms_conflicts: ($lead) ($pairs) A person decides which is right. Nothing was written. Run `promptless-terms vale-sync --dry-run` for the list, or pass --allow-conflicts to sync anyway."}
    }
    write-style $terms $plan.would_remove $result $setup ($plan.config_changes | where key == BasedOnStyles) $styles_path $top $work $manni
    rm --recursive --force $work
    $plan | insert applied true
}

# Write the fresh render of `result` as the Terms directory `terms`, and the config changes, so
# that a failure leaves the Terms directory and the config as they were. The new directory is
# built beside `terms`, from a copy of it without the files in `remove` (paths from the top of the
# repository), and then takes its place. Replaces only a directory vale-sync marked as its own.
# The marker records the version of `manni`, the binary that rendered the style.
def write-style [terms: string, remove: list<string>, result: record, setup: record, changes: table, styles_path: oneof<string, nothing>, top: string, work: string, manni: string]: nothing -> nothing {
    let styles = ($terms | path dirname)
    let suffix = (random chars --length 8)
    let staging = ($styles | path join $".Terms.promptless-terms-new-($suffix)")
    let backup = ($styles | path join $".Terms.promptless-terms-old-($suffix)")
    let config_staging = $"($setup.config).promptless-terms-new-($suffix)"
    let fail = {|reason|
        rm --recursive --force $work $staging $config_staging
        error make {msg: $"internal_error: vale-sync could not write, and changed nothing: ($reason)"}
    }
    # Checked again here, since a person may have answered the question long after the plan.
    if ($terms | path exists) and (valeconf marker-of $terms) == null {
        rm --recursive --force $work
        error make {msg: (valeconf name-taken ($setup | merge {terms: $terms}) $top)}
    }
    if (valeconf hashes $terms) != $result.hashes or (valeconf marker-of $terms) != $setup.marker or (open --raw $setup.config) != $setup.text {
        do $fail "Rules or config changed during sync. Run vale-sync again."
    }
    try {
        mkdir $styles
        if ($terms | path exists) { cp --recursive $terms $staging } else { mkdir $staging }
        for file in $remove { rm --force ($staging | path join ($file | path basename)) }
        for file in (valeconf rule-files $result.fresh) { cp --force ($result.fresh | path join $file) ($staging | path join $file) }
        let version = (^$manni --version | complete | $in.stdout | str trim)
        {generated_by: "promptless-terms vale-sync", manni: $version} | merge $result.marker | to json --indent 2 | save --force ($staging | path join $valeconf.MARKER)
        if ($changes | is-not-empty) or $styles_path != null {
            valeconf apply-changes $setup.text $changes $styles_path | save --force $config_staging
        }
    } catch {|error| do $fail $error.msg }
    let existed = ($terms | path exists)
    try {
        if $existed { mv $terms $backup }
        mv $staging $terms
        if ($config_staging | path exists) { mv --force $config_staging $setup.config }
    } catch {|error|
        if ($backup | path exists) {
            rm --recursive --force $terms
            mv $backup $terms
        } else if not $existed {
            rm --recursive --force $terms
        }
        do $fail $error.msg
    }
    rm --recursive --force $backup
}

# The plan of a sync: render the term base into `work` with the manni binary `manni`, compare it
# with the Terms directory `terms`, the config, and the team's rules, and return {plan, fresh,
# marker, hashes}. When `reachable` is false, the StylesPath `styles` leads outside the
# repository, so the plan reads nothing in it: no rules, vocabularies, or Terms files. vale-sync adds the generator and manni's version to `marker` when
# it writes.
def sync-plan [
    setup: record
    resolved: record
    styles: string
    styles_path: oneof<string, nothing>
    terms: string
    reachable: bool
    tbx: string
    collection: oneof<string, nothing>
    entries: table
    top: string
    work: string
    allow_conflicts: bool
    manni: string
]: nothing -> oneof<record, nothing> {
    let foreign = $reachable and ($terms | path exists) and $setup.marker == null
    let fresh = (render $tbx $collection $work $manni)
    let fresh = if $fresh != null { $fresh } else {
        let empty = ($work | path join empty)
        mkdir $empty
        $empty
    }
    let rules = (valeconf rule-files $fresh)
    let fresh_digest = (valeconf digest $fresh)
    let hashes = if $reachable { valeconf hashes $terms } else { {} }
    let generated = (valeconf verified $terms $setup.marker $hashes)
    let fresh_hashes = (valeconf hashes $fresh)
    let collisions = ($rules | where {|file|
        $reachable and $file not-in $generated and (($terms | path join $file | path type) != null)
    })
    let edited = not $foreign and (($collisions | is-not-empty) or ($setup.marker != null and $setup.marker.rule_hashes? == null and (valeconf digest $terms) != $setup.marker.rules_sha256))
    let changes = if $setup.marker == null or $setup.marker.snapshot? != null {
        valeconf entry-changes ($setup.marker.snapshot? | default []) $entries
    }
    let shown_terms = (valeconf relative $top $terms)
    let shown_styles = (valeconf relative $top $styles)

    let configured = (valeconf config-changes $setup $resolved)
    let styles_change = if $styles_path == null { [] } else {
        [{section: null, key: StylesPath, from: null, to: $styles_path, line: null}]
    }
    let compare_only = $foreign or ($setup.marker == null and ($rules | is-empty))
    let config_changes = if $compare_only { [] } else { $styles_change | append $configured.changes }

    let names = ($setup.rows | where key == "BasedOnStyles" | each {|row| valeconf styles-of $row.value } | flatten
        | append ($resolved.GBaseStyles? | default [])
        | append ($resolved.SBaseStyles? | default {} | values | flatten))
    let names = if $foreign { $names | append Terms } else { $names }
    let overlaps = if $reachable {
        valeconf overlaps $entries $styles $names (vocabularies-of $resolved) $top $generated
    } else {
        {conflicts: [], proposable: [], not_compared: {rules: 0, files: []}}
    }
    let deleted = if ($overlaps.proposable | is-empty) { [] } else {
        (call (credential) GET "/term-deletions").deleted
    }
    let classified = (valeconf classify $overlaps.proposable $deleted $collection)

    # A file can be untracked even when no ignore pattern matches it.
    let outputs = ($rules | append $valeconf.MARKER | each {|file| $shown_terms | path join $file })
    let indexed = if $reachable { git-in $top internal_error --literal-pathspecs ls-files -z -- ...$outputs | split row (char nul) | compact --empty } else { [] }
    let tracked = $reachable and ($indexed | length) == ($outputs | length)
    let ignored = $reachable and (^git -C $top check-ignore -- ...$outputs | complete).exit_code == 0
    let others = (valeconf other-configs $top $setup.config $styles)
    mut warnings = []
    if ($configured.opted_out | is-not-empty) {
        $warnings = ($warnings | append {
            code: section_opted_out
            message: $"($setup.shown) sets an empty BasedOnStyles for ($configured.opted_out | each {|glob| $'[($glob)]' } | str join ', '), so neither your rules nor the Terms style check those files. vale-sync leaves those sections as they are, as Promptless's agents do."
            next: null
        })
    }
    if $edited {
        $warnings = ($warnings | append {
            code: terms_style_edited
            message: $"Cannot verify generated rules in ($shown_terms). Review your edits and move conflicting files before syncing. Collisions: ($collisions | str join ', ')."
            next: null
        })
    }
    if $foreign {
        $warnings = ($warnings | append {code: terms_style_name_taken, message: $"($shown_terms) belongs to your team. Comparison only. No files or config changes planned.", next: null})
    } else if $compare_only {
        $warnings = ($warnings | append {code: no_rules, message: (no-rules $collection), next: null})
    } else if $reachable and not $tracked and not $ignored {
        $warnings = ($warnings | append {
            code: terms_style_untracked
            message: $"Git does not track all generated files in ($shown_terms). To share the style, review and commit the generated files and config."
            next: null
        })
    } else if $ignored {
        $warnings = ($warnings | append {
            code: terms_style_gitignored
            message: $"Git ignores one or more generated files in ($shown_terms). In CI, run `promptless-terms vale-sync --execute` before `vale`, with PROMPTLESS_CLI_API_SECRET set."
            next: null
        })
    } else if $reachable {
        $warnings = ($warnings | append {
            code: terms_style_tracked
            message: $"Git tracks ($shown_terms), so the files show as changes, and committing them is your choice. Run `promptless-terms vale-sync --check` in CI to catch stale rules."
            next: null
        })
    }
    if ($others | is-not-empty) {
        $warnings = ($warnings | append {
            code: several_vale_configs
            message: $"This repository has other Vale configs: ($others | str join ', '). vale-sync changes only ($setup.shown). For each other one, run ($others | each {|other| $'`promptless-terms vale-sync --config ($other)`' } | str join ', ')."
            next: $"promptless-terms vale-sync --config ($others.0) --dry-run"
        })
    }

    let would_remove = ($generated | where {|file| $file not-in $rules } | each {|file| $shown_terms | path join $file })
    let rules_current = $setup.marker != null and not $edited and $setup.marker.rules_sha256 == $fresh_digest and $generated == $rules and $setup.marker.snapshot? == $entries
    let current = $rules_current and ($config_changes | is-empty)
    let blocked = $foreign or $edited or ((not $allow_conflicts) and ($overlaps.conflicts | any {|conflict| $conflict.blocks }))
    let plan = {
        config: $setup.shown
        styles_path: $shown_styles
        collection: $collection
        entries: ($entries | length)
        current: $current
        rules_current: $rules_current
        would_write: (if $compare_only { [] } else { $outputs })
        would_remove: $would_remove
        config_changes: $config_changes
        tracked_by_git: ($tracked and not $compare_only)
        conflicts: $overlaps.conflicts
        entry_changes: $changes
        proposable: $classified.proposable
        deleted: $classified.deleted
        not_compared: $overlaps.not_compared
        warnings: $warnings
        blocked: $blocked
    }
    let marker = {
        collection: $collection
        entries: ($entries | length)
        rules_sha256: $fresh_digest
        rule_hashes: $fresh_hashes
        snapshot: $entries
        synced_at: (date now | date to-timezone UTC | format date "%Y-%m-%dT%H:%M:%SZ")
    }
    {plan: $plan, fresh: $fresh, marker: $marker, hashes: $hashes}
}
