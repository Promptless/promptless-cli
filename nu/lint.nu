# The parts of `promptless-terms lint` that read Git's and Vale's output and write Vale's config.
# promptless-terms.nu uses them; they are not part of its interface. promptless-terms.nu exports a
# command named `get`, which replaces the built-in one here too, so this file reads values with
# cell paths instead.

# The extensions lint checks: the formats Vale reads in Promptless's own Terms check, with the
# helper program Vale needs to read the ones that need one.
export const FORMATS = [
    [extension, helpers, reader];
    [md, [], null]
    [mdx, [], null]
    [markdown, [], null]
    [mdown, [], null]
    [markdn, [], null]
    [rst, [rst2html, rst2html.py], "rst2html, from docutils,"]
    [adoc, [asciidoctor], asciidoctor]
    [asciidoc, [asciidoctor], asciidoctor]
    [org, [], null]
    [html, [], null]
    [htm, [], null]
]

# The format lint reads `path` as, or null when lint doesn't check its extension.
export def format-of [path: string]: nothing -> oneof<record, nothing> {
    let extension = ($path | path parse).extension | str lowercase
    ($FORMATS | where extension == $extension).0?
}

# A path as Git's diff header writes it: C-quoted, as JSON reads it, when it holds a quote,
# a backslash, or a control character, and followed by a tab when it holds a space. A tab in the
# path itself is quoted, so a trailing one is always Git's.
def unquote [path: string]: nothing -> string {
    let path = ($path | str replace --regex '\t$' '')
    if ($path | str starts-with '"') { try { $path | from json } catch { $path } } else { $path }
}

# The lines each file's hunks add or change, from `git diff -U0` with the b/ prefix: one row per
# file the diff shows a new version of, with `ranges`, a list of {start, end} line numbers.
export def diff-ranges []: string -> table {
    mut files = []
    mut file: oneof<string, nothing> = null
    mut ranges = []
    mut in_header = false
    for line in ($in | lines) {
        if ($line starts-with "diff --git ") {
            if $file != null { $files = ($files | append {file: $file, ranges: $ranges}) }
            $file = null
            $ranges = []
            $in_header = true
        } else if $in_header and ($line starts-with "+++ ") {
            let path = (unquote ($line | str substring 4..))
            $file = if ($path starts-with "b/") { $path | str substring 2.. } else { null }
        } else if ($line starts-with "@@ ") {
            $in_header = false
            let hunk = ($line | parse --regex '^@@ -\d+(?:,\d+)? \+(?<start>\d+)(?:,(?<count>\d+))? @@').0?
            if $hunk != null and $file != null {
                let start = ($hunk.start | into int)
                let count = if ($hunk.count | is-empty) { 1 } else { $hunk.count | into int }
                if $count > 0 { $ranges = ($ranges | append {start: $start, end: ($start + $count - 1)}) }
            }
        }
    }
    if $file != null { $files = ($files | append {file: $file, ranges: $ranges}) }
    $files
}

# The doc collection a Git remote URL names, as Promptless names collections: the repository's
# full path on its host, such as `acme/docs` on GitHub or `group/subgroup/project` on GitLab.
# Null for a remote that names no host, such as a local path.
export def remote-collection [url: string]: nothing -> oneof<string, nothing> {
    let url = ($url | str trim)
    let path = if ($url =~ '^(?:https?|ssh|git|git\+ssh)://') {
        ($url | url parse).path
    } else if ($url =~ '^(?:[^@/\s]+@)?[^:/\s]+:[^/]') {
        $url | str replace --regex '^[^:]+:' ''
    } else {
        return null
    }
    let name = ($path | str trim --char '/' | str replace --regex '\.git$' '')
    if ($name | str contains '/') { $name } else { null }
}

# The collections a TBX term base limits entries to, each as the term base spells it.
export def tbx-collections []: string -> list<string> {
    ($in | parse --regex '<admin type="projectSubset">(?<name>[^<]+)</admin>').name | uniq
}

# The Vale config that applies the Terms style under `styles` alone, as Promptless's Terms check does.
export def vale-config [styles: string]: nothing -> string {
    [
        $"StylesPath = ($styles)"
        "MinAlertLevel = suggestion"
        ""
        "[formats]"
        "mdx = md"
        ""
        "[*]"
        "BasedOnStyles = Terms"
        ""
    ] | str join "\n"
}

# Vale's JSON output as one row per alert, ordered by file and position. `changed` holds the
# changed lines of each file as diff-ranges returns them, or is null to keep every alert. A file
# whose ranges are null, such as an untracked file, keeps every alert.
export def alerts [changed: oneof<table, nothing>]: record -> table {
    let rows = ($in | transpose file found | each {|group|
        let ranges = if $changed == null { null } else { ($changed | where file == $group.file).0?.ranges? }
        $group.found | where {|alert|
            $changed == null or $ranges == null or ($ranges | any {|range| $alert.Line >= $range.start and $alert.Line <= $range.end })
        } | each {|alert| {
            file: $group.file
            line: $alert.Line
            column: $alert.Span.0
            severity: $alert.Severity
            check: $alert.Check
            message: $alert.Message
            match: $alert.Match
        } }
    } | flatten)
    $rows | sort-by file line column
}

# The alerts as GitHub Actions workflow commands, which annotate each line in the pull request.
# https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-commands
export def github-annotations []: table -> list<string> {
    each {|alert|
        let level = match $alert.severity { "error" => "error", "warning" => "warning", _ => "notice" }
        let properties = ({file: $alert.file, line: $alert.line, col: $alert.column, title: $alert.check}
            | items {|key, value| $"($key)=($value | into string | escape-property)" } | str join ",")
        $"::($level) ($properties)::($alert.message | escape-data)"
    }
}

def escape-data []: string -> string {
    str replace --all '%' '%25' | str replace --all "\r" '%0D' | str replace --all "\n" '%0A'
}

def escape-property []: string -> string {
    escape-data | str replace --all ':' '%3A' | str replace --all ',' '%2C'
}
