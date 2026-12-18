# The parts of `promptless-terms vale-sync` and `promptless-terms lint` that read a repository's
# own Vale setup: its config, its StylesPath, the Terms style vale-sync marks as its own, and the
# rules and vocabularies that overlap the term base. check.nu uses them; they are not part of
# promptless-terms.nu's interface. Like lint.nu, this file reads values with cell paths, since
# promptless-terms.nu exports a command named `get`.

# The file vale-sync writes beside the rules it renders, which marks a Terms style as its own.
export const MARKER = ".promptless-terms.json"

# The StylesPath vale-sync proposes for a config that names none.
export const DEFAULT_STYLES_PATH = ".vale/styles"

# The names Vale reads a config from, in the order it looks for them in a directory.
const CONFIG_NAMES = [".vale", "_vale", "vale.ini", ".vale.ini", "_vale.ini"]

# `path` as an absolute path with every symbolic link resolved, so paths under /tmp and
# /private/tmp compare equal. `path expand` resolves links only in a path that exists, so the
# part that doesn't exist yet is joined to the resolved part that does.
export def real [path: string]: nothing -> string {
    let absolute = ($path | path expand --no-symlink)
    mut existing = $absolute
    mut rest = []
    while not ($existing | path exists) and ($existing | path dirname) != $existing {
        $rest = ($rest | prepend ($existing | path basename))
        $existing = ($existing | path dirname)
    }
    [($existing | path expand)] | append $rest | path join
}

# `path` as an absolute path with the symbolic links of its directories resolved, but not a link
# it ends in. For a config that is a link, it is the path Vale reads, and Vale resolves the
# config's StylesPath from its directory.
export def located [path: string]: nothing -> string {
    let absolute = ($path | path expand --no-symlink)
    real ($absolute | path dirname) | path join ($absolute | path basename)
}

# Whether `path` is a file, or a symbolic link to one, as Vale reads a config from either.
export def is-file [path: string]: nothing -> bool {
    ($path | path exists) and ($path | path expand | path type) == "file"
}

# Whether `path` is `root` or inside it.
export def inside [path: string, root: string]: nothing -> bool {
    let path = (real $path)
    let root = (real $root)
    $path == $root or ($path starts-with ($root | path join ""))
}

# Whether `path` is named inside `root`: its directory, or a directory its name passes through,
# is `root` or inside it. A path through a link inside `root` to a directory outside it is named
# inside, though `inside` says it is outside.
export def named-inside [path: string, root: string]: nothing -> bool {
    mut directory = ($path | path expand --no-symlink | path dirname)
    while not (inside $directory $root) {
        let parent = ($directory | path dirname)
        if $parent == $directory { return false }
        $directory = $parent
    }
    true
}

# `to` as a path relative to the directory `from`, with `..` where it leaves `from`.
export def relative [from: string, to: string]: nothing -> string {
    let from_parts = (real $from | path split)
    let to_parts = (real $to | path split)
    let shared = ($from_parts | zip $to_parts | take while {|pair| $pair.0 == $pair.1 } | length)
    let ups = (0..<(($from_parts | length) - $shared) | each { ".." })
    let rest = ($to_parts | skip $shared)
    let parts = ($ups | append $rest)
    if ($parts | is-empty) { "." } else { $parts | path join }
}

# `to` as a path relative to the directory `from`, as `relative` writes it, but keeping a link
# that `to` ends in, as `located` does.
export def relative-located [from: string, to: string]: nothing -> string {
    let to = (located $to)
    let parent = (relative $from ($to | path dirname))
    if $parent == "." { $to | path basename } else { $parent | path join ($to | path basename) }
}

# The Vale config Vale finds from `start`: the first file with one of CONFIG_NAMES in `start` or a
# parent directory, up to the top of the repository `top`. Null when there is none.
export def find-config [start: string, top: string]: nothing -> oneof<string, nothing> {
    mut directory = (real $start)
    let top = (real $top)
    loop {
        for name in $CONFIG_NAMES {
            let candidate = ($directory | path join $name)
            if (is-file $candidate) { return $candidate }
        }
        if $directory == $top or not (inside $directory $top) { return null }
        $directory = ($directory | path dirname)
    }
}

# The paths in the repository `top` that Vale reads the config file `config` from, as `located`
# writes them: `given`, the path vale-sync was given; `config` itself, when it is inside the
# repository and has one of CONFIG_NAMES; and each file with one of CONFIG_NAMES that resolves to
# `config`, among the files Git tracks and the untracked files it doesn't ignore.
export def readers [top: string, config: string, given: string]: nothing -> list<string> {
    let config = (real $config)
    let itself = if ($config | path basename) in $CONFIG_NAMES and (inside $config $top) { [$config] } else { [] }
    let listed = (^git -C $top ls-files -z --cached --others --exclude-standard | complete)
    let files = if $listed.exit_code == 0 { $listed.stdout | split row (char nul) | compact --empty } else { [] }
    let links = ($files
        | where {|file| ($file | path basename) in $CONFIG_NAMES }
        | each {|file| located ($top | path join $file) }
        | where {|path| (real $path) == $config })
    [(located $given)] | append $itself | append $links | uniq
}

# The other Vale configs in the repository `top`, as paths from its top, outside `styles`, which
# holds the configs of the packages Vale syncs.
export def other-configs [top: string, config: string, styles: oneof<string, nothing>]: nothing -> list<string> {
    let listed = (^git -C $top ls-files -z --cached --others --exclude-standard | complete)
    if $listed.exit_code != 0 { return [] }
    $listed.stdout | split row (char nul) | compact --empty | where {|file|
        let absolute = ($top | path join $file)
        (($file | path basename) in $CONFIG_NAMES
            and (real $absolute) != (real $config)
            and ($styles == null or not (inside $absolute $styles)))
    }
}

# A Vale config's lines as rows: line (from 1), section (null before the first section header),
# key (null for a section header), and value, without an inline comment, which Vale reads after
# whitespace and `#` or `;`. Comments and blank lines are left out.
export def ini [text: string]: nothing -> table {
    mut section: oneof<string, nothing> = null
    mut rows = []
    for entry in ($text | lines | enumerate) {
        let line = ($entry.item | str trim)
        if ($line =~ '^\[.*\]$') {
            $section = ($line | str substring 1..-2 | str trim)
            $rows = ($rows | append {line: ($entry.index + 1), section: $section, key: null, value: null})
        } else if not ($line =~ '^[#;]') and ($line | str contains "=") {
            let pair = ($line | parse --regex '^(?<key>[^=]+?)\s*=\s*(?<value>.*)$').0
            let value = ($pair.value | str replace --regex '\s+[#;].*$' '')
            $rows = ($rows | append {line: ($entry.index + 1), section: $section, key: $pair.key, value: $value})
        }
    }
    $rows
}

# The styles a BasedOnStyles value names, in order.
export def styles-of [value: string]: nothing -> list<string> {
    $value | split row "," | each {|style| $style | str trim } | compact --empty
}

# The repository's Vale setup as lint and vale-sync see it, from the config at `config` in the
# repository `top`: the config file to read and write, with every link resolved; path, the config
# as Vale is given it, which is the link when the config is one; its directory, where Vale runs
# and resolves StylesPath; path as shown from the top of the repository; its text and lines; the
# StylesPath it names (as an absolute path, or null), the Terms directory under it, the vale-sync
# marker there, and the state of the Terms style: `synced` (vale-sync wrote it), `foreign` (the
# team's own style or package is named Terms), or `missing`. With `within_repo`, a Terms directory
# outside `top` is left unread, as if it had no marker and didn't exist, as vale-sync never reads
# outside the repository.
export def setup [config: string, top: string, --within-repo]: nothing -> record {
    let path = (located $config)
    let config = (real $config)
    let directory = ($path | path dirname)
    let text = (open --raw $config)
    let rows = (ini $text)
    let declared = ($rows | where section == null and key == "StylesPath").0?.value?
    let styles = if ($declared | is-empty) { null } else { real ($directory | path join $declared) }
    let terms = if $styles == null { null } else { $styles | path join Terms }
    let readable = $terms != null and (not $within_repo or (inside $terms $top))
    let marker = if $readable { marker-of $terms } else { null }
    let packaged = ($rows | where section == null and key == "Packages" | each {|row| styles-of $row.value } | flatten
        | any {|package| ($package | path basename | str replace --regex '\.zip$' '') == "Terms" })
    let state = if $marker != null {
        "synced"
    } else if $packaged or ($readable and ($terms | path exists)) {
        "foreign"
    } else {
        "missing"
    }
    {
        config: $config
        path: $path
        directory: $directory
        shown: (relative-located $top $path)
        text: $text
        rows: $rows
        styles: $styles
        terms: $terms
        marker: $marker
        state: $state
    }
}

# The vale-sync marker in the Terms directory `terms`, or null when it has none, which makes it
# the team's own style.
export def marker-of [terms: oneof<string, nothing>]: nothing -> oneof<record, nothing> {
    if $terms == null { return null }
    let path = ($terms | path join $MARKER)
    if ($path | path type) != "file" { return null }
    let marker = (try { open --raw $path | from json } catch { null })
    if ($marker | describe | str starts-with "record") and $marker.generated_by? == "promptless-terms vale-sync" and ($marker.rules_sha256? | default "" | $in =~ '^[a-f0-9]{64}$') { $marker } else { null }
}

# Whether a section of the config names the Terms style in its BasedOnStyles.
export def applies-terms [setup: record]: nothing -> bool {
    $setup.rows | where key == "BasedOnStyles" | any {|row| "Terms" in (styles-of $row.value) }
}

# The error for a Vale setup whose own style or package is named Terms.
export def name-taken [setup: record, top: string]: nothing -> string {
    let where = if $setup.terms != null and ($setup.terms | path exists) { relative $top $setup.terms } else { $"a package in ($setup.shown)" }
    $"terms_style_name_taken: Your Vale setup has its own style named Terms \(($where)\), and vale-sync writes the term base as the style Terms, the name Promptless's agents use. Rename your style: its directory and each `Terms.` key in ($setup.shown). Then run `promptless-terms vale-sync`."
}

# The SHA-256 of the rule files in the directory `terms`: each .yml file's name and text, in name order.
export def digest [terms: string]: nothing -> oneof<string, nothing> {
    if not ($terms | path exists) { return null }
    ls $terms | where type == file and ($it.name | str ends-with ".yml") | sort-by name
        | each {|file| $"($file.name | path basename)\n(open --raw $file.name)\n" }
        | str join | hash sha256
}

# The .yml file names in the directory `terms`.
export def rule-files [terms: string]: nothing -> list<string> {
    if not ($terms | path exists) { return [] }
    ls $terms | where type == file and ($it.name | str ends-with ".yml") | each {|file| $file.name | path basename } | sort
}

# The changes the config needs so that every section that names styles applies Terms, and the
# sections that opt files out with an empty BasedOnStyles. Vale joins the styles of a section's
# repeated BasedOnStyles keys, so a section that lacks Terms gets it on its last one. `resolved` is `vale ls-config`'s
# output, which includes the sections of packages. Each change has section, key, from, to, and
# line: the line it replaces, the section header it follows when from is null, or null to append
# a section.
export def config-changes [setup: record, resolved: record]: nothing -> record {
    let rows = $setup.rows
    let headers = ($rows | where key == null)
    let declared = ($rows | where key == "BasedOnStyles" and section != null)
    let sections = ($declared | each {|row| $row.section } | uniq | each {|section|
        let lines = ($declared | where section == $section)
        {section: $section, styles: ($lines | each {|row| styles-of $row.value } | flatten), last: ($lines | last)}
    })
    let opted_out = ($sections | where {|section| $section.styles | is-empty } | each {|section| $section.section })
    let edits = ($sections | where {|section| ($section.styles | is-not-empty) and "Terms" not-in $section.styles } | each {|section|
        let row = $section.last
        {section: $row.section, key: "BasedOnStyles", from: $row.value, to: ((styles-of $row.value) | append Terms | str join ", "), line: $row.line}
    })
    let resolved_sections = ($resolved.SBaseStyles? | default {} | transpose section styles
        | append (if ($resolved.GBaseStyles? | default [] | is-empty) { [] } else { [{section: "*", styles: $resolved.GBaseStyles}] })
        | where {|row| ($row.styles | default [] | is-not-empty) and "Terms" not-in $row.styles })
    let added = ($resolved_sections | where {|row| $row.section not-in $declared.section } | each {|row|
        {section: $row.section, key: "BasedOnStyles", from: null, to: "Terms", line: ($headers | where section == $row.section).0?.line?}
    })
    {changes: ($edits | append $added), opted_out: $opted_out}
}

# The config's text with `changes` made, keeping each changed line's inline comment and the
# text's line endings, and `StylesPath = styles_path` added at the top when `styles_path` isn't
# null.
export def apply-changes [text: string, changes: table, styles_path: oneof<string, nothing>]: nothing -> string {
    mut lines = ($text | lines)
    let replaced = ($changes | where from != null)
    for change in $replaced {
        let index = $change.line - 1
        let line = ($lines | skip $index | first)
        $lines = ($lines | update $index ($line | str replace --regex '=\s*.*?(\s+[#;].*)?$' $"= ($change.to)${1}"))
    }
    # Insert from the bottom up, so each insertion leaves the earlier line numbers as they were.
    for change in ($changes | where from == null and line != null | sort-by line --reverse) {
        $lines = ($lines | insert $change.line $"BasedOnStyles = ($change.to)")
    }
    for change in ($changes | where from == null and line == null) {
        $lines = ($lines | append ["" $"[($change.section)]" $"BasedOnStyles = ($change.to)"])
    }
    if $styles_path != null {
        $lines = ($lines | prepend [$"StylesPath = ($styles_path)" ""])
    }
    let newline = if ($text | str contains "\r\n") { "\r\n" } else { "\n" }
    ($lines | str join $newline) + $newline
}

# The entries of a TBX term base that apply to `collection`, or every entry when it is null:
# term_id, label (the preferred term), allowed (admitted terms), and avoid (deprecated terms).
export def tbx-entries [collection: oneof<string, nothing>]: string -> table {
    let root = ($in | from xml)
    let concepts = (children $root text | each {|text| children $text body } | flatten | each {|body| children $body conceptEntry } | flatten)
    $concepts | each {|concept|
        let collections = (children $concept admin | where {|admin| $admin.attributes.type? == "projectSubset" } | each {|admin| text-of $admin })
        let terms = (children $concept langSec | each {|section| children $section termSec } | flatten | each {|term|
            let status = (children $term termNote | where {|note| $note.attributes.type? == "administrativeStatus" }).0?
            {term: (text-of (children $term term).0), status: (if $status == null { "" } else { text-of $status })}
        })
        {
            term_id: $concept.attributes.id?
            collections: $collections
            label: ($terms | where status == "preferredTerm-admn-sts").0?.term?
            allowed: ($terms | where status == "admittedTerm-admn-sts" | each {|term| $term.term })
            avoid: ($terms | where status == "deprecatedTerm-admn-sts" | each {|term| $term.term })
        }
    } | where {|entry|
        $collection == null or ($entry.collections | is-empty) or ($entry.collections | any {|name| ($name | str lowercase) == ($collection | str lowercase) })
    } | reject collections
}

def children [node: record, tag: string]: nothing -> list<any> {
    $node.content | default [] | where {|child| $child.tag? == $tag }
}

def text-of [node: record]: nothing -> string {
    $node.content | default [] | where {|child| $child.tag? == null } | each {|child| $child.content } | str join | str trim
}

# The literal word or phrase a Vale pattern matches, or null when it uses other regex syntax. A
# literal is letters, digits, spaces, hyphens, and apostrophes, optionally between \b anchors.
def literal [pattern: string]: nothing -> oneof<string, nothing> {
    let bare = ($pattern | str trim | str replace --regex '^\\b' '' | str replace --regex '\\b$' '')
    if ($bare =~ `^[\p{L}\p{N}][\p{L}\p{N} '’-]*$`) { $bare } else { null }
}

# The line, from 1, of the first line of `text` that starts with `item`, after indentation, a
# list dash, and a quote. Null when none does.
def line-of [text: string, item: string]: nothing -> oneof<int, nothing> {
    let found = ($text | lines | enumerate | where {|entry|
        $entry.item | str trim | str replace --regex '^-\s*' '' | str replace --regex `^['"]` '' | str starts-with $item
    }).0?
    if $found == null { null } else { $found.index + 1 }
}

# Each term the entries name, lowercased, with its entry and its role: approved (a label or an
# allowed term) or avoid.
def term-index [entries: table]: nothing -> table {
    $entries | each {|entry|
        [$entry.label] | compact | append $entry.allowed | each {|term| {lower: ($term | str lowercase), term: $term, role: approved, entry: $entry} }
        | append ($entry.avoid | each {|term| {lower: ($term | str lowercase), term: $term, role: avoid, entry: $entry} })
    } | flatten
}

# The approved terms of `index` that a pattern matching `term` matches: by case when `exact`, as
# Vale matches a rule without `ignorecase: true` and a vocabulary entry, and otherwise in any case.
def approved-matches [index: table, term: string, exact: bool]: nothing -> table {
    if $exact {
        $index | where role == approved and term == $term
    } else {
        $index | where role == approved and lower == ($term | str lowercase)
    }
}

def term-base [entry: record, avoid: oneof<string, nothing>]: nothing -> record {
    {term_id: $entry.term_id, use: $entry.label, avoid: $avoid}
}

# The sentence each contradicting_rule finding ends with.
export const DECIDE = "A person decides which is right: change your rule, or change the entry on the Promptless dashboard."

# What one literal pair of a team rule, which flags `avoid` and suggests `use`, has to do with the
# term base: a contradicting_rule or duplicate_rule finding, `proposable` when no entry names
# either term, or null. `exact` is whether the rule matches `avoid` by case.
def compare-pair [index: table, rule: string, file: string, line: oneof<int, nothing>, avoid: string, use: string, exact: bool]: nothing -> oneof<record, string, nothing> {
    let at = if $line == null { $"($rule) \(($file))" } else { $"($rule) \(($file):($line))" }
    let base = {rule: $rule, file: $file, line: $line, theirs: {avoid: $avoid, use: $use}}
    if ($avoid | str lowercase) == ($use | str lowercase) {
        let approved = ($index | where lower == ($use | str lowercase) and role == approved).0?
        if $approved == null { return "proposable" }
        if $approved.term == $use {
            return ($base | merge {code: duplicate_rule, blocks: false, term_base: (term-base $approved.entry null)
                message: $"($at) and the entry ($approved.entry.term_id) both write '($use)', so each occurrence of '($avoid)' gets two alerts. Remove the pair from your rule, or keep both."})
        }
        return ($base | merge {code: contradicting_rule, blocks: true, term_base: (term-base $approved.entry null)
            message: $"($at) says write '($use)', and the entry ($approved.entry.term_id) says write '($approved.term)'. ($DECIDE)"})
    }
    let flagged = (approved-matches $index $avoid $exact).0?
    if $flagged != null {
        return ($base | merge {code: contradicting_rule, blocks: true, term_base: (term-base $flagged.entry null)
            message: $"($at) says use '($use)' instead of '($avoid)', and the entry ($flagged.entry.term_id) approves '($flagged.term)'. ($DECIDE)"})
    }
    let suggested = ($index | where lower == ($use | str lowercase) and role == avoid).0?
    if $suggested != null {
        return ($base | merge {code: contradicting_rule, blocks: true, term_base: (term-base $suggested.entry $suggested.term)
            message: $"($at) says use '($use)' instead of '($avoid)', and the entry ($suggested.entry.term_id) says to avoid '($suggested.term)'. ($DECIDE)"})
    }
    let shared = ($index | where lower == ($avoid | str lowercase) and role == avoid).0?
    if $shared != null {
        return ($base | merge {code: duplicate_rule, blocks: false, term_base: (term-base $shared.entry $shared.term)
            message: $"($at) and the entry ($shared.entry.term_id) both flag '($avoid)', so each occurrence gets two alerts. Remove the pair from your rule, or keep both."})
    }
    if ($index | any {|term| $term.lower == ($use | str lowercase) }) { null } else { "proposable" }
}

# The findings of one existence rule's literal `token`: contradicting_rule when it flags a term an
# entry approves, duplicate_rule when an entry avoids it too, else null. `exact` is whether the
# rule matches `token` by case.
def compare-token [index: table, rule: string, file: string, line: oneof<int, nothing>, token: string, exact: bool]: nothing -> oneof<record, nothing> {
    let at = if $line == null { $"($rule) \(($file))" } else { $"($rule) \(($file):($line))" }
    let base = {rule: $rule, file: $file, line: $line, theirs: {avoid: $token, use: null}}
    let approved = (approved-matches $index $token $exact).0?
    if $approved != null {
        return ($base | merge {code: contradicting_rule, blocks: true, term_base: (term-base $approved.entry null)
            message: $"($at) flags '($token)', and the entry ($approved.entry.term_id) approves '($approved.term)'. ($DECIDE)"})
    }
    let avoided = ($index | where lower == ($token | str lowercase) and role == avoid).0?
    if $avoided != null {
        return ($base | merge {code: duplicate_rule, blocks: false, term_base: (term-base $avoided.entry $avoided.term)
            message: $"($at) and the entry ($avoided.entry.term_id) both flag '($token)', so each occurrence gets two alerts. Remove it from your rule, or keep both."})
    }
    null
}

# Compare the team's own rules and vocabularies with the term base's `entries`. `styles` is the
# StylesPath, `names` the styles the config applies, `vocabularies` the vocabularies it uses, and
# `top` the repository, which paths in findings are relative to. Returns conflicts (each with
# code, blocks, rule, file, line, theirs or term, term_base, and message), proposable (the list
# of literal pairs no entry names), and not_compared (the count of patterns that aren't literal,
# and their files).
export def overlaps [entries: table, styles: string, names: list<string>, vocabularies: list<string>, top: string, generated: list<string>]: nothing -> record {
    let index = (term-index $entries)
    mut conflicts = []
    mut proposable = []
    mut skipped = 0
    mut skipped_files = []
    for name in ($names | uniq | where {|name| $name != "Vale" }) {
        let directory = ($styles | path join $name)
        if not ($directory | path exists) { continue }
        for path in (ls $directory | where type == file and ($it.name =~ '\.ya?ml$') | sort-by name | each {|file| $file.name }) {
            if $name == "Terms" and ($path | path basename) in $generated { continue }
            let text = (open --raw $path)
            let rule = (try { $text | from yaml } catch { null })
            if ($rule | describe | str starts-with "record") == false { continue }
            let id = $"($name).($path | path parse | $in.stem)"
            let file = (relative $top $path)
            let exact = ($rule.ignorecase? != true)
            let pairs = if $rule.extends? == "substitution" and ($rule.swap? | describe | str starts-with "record") {
                $rule.swap | transpose avoid use | each {|pair| {avoid: $pair.avoid, use: ($pair.use | into string)} }
            } else if $rule.extends? == "existence" and ($rule.tokens? | describe | str starts-with "list") {
                $rule.tokens | each {|token| {avoid: ($token | into string), use: null} }
            } else {
                []
            }
            for pair in $pairs {
                let avoid = (literal $pair.avoid)
                let use = if $pair.use == null { null } else { literal $pair.use }
                if $avoid == null or ($pair.use != null and $use == null) {
                    $skipped += 1
                    if $file not-in $skipped_files { $skipped_files = ($skipped_files | append $file) }
                    continue
                }
                let line = (line-of $text $pair.avoid)
                let found = if $use == null { compare-token $index $id $file $line $avoid $exact } else { compare-pair $index $id $file $line $avoid $use $exact }
                if $found == "proposable" {
                    $proposable = ($proposable | append {file: $file, line: $line, avoid: $avoid, use: $use, exact: $exact})
                } else if $found != null {
                    $conflicts = ($conflicts | append $found)
                }
            }
        }
    }
    $conflicts = ($conflicts | append (vocabulary-conflicts $entries $styles $vocabularies $top))
    let ordered = ($conflicts | each {|conflict| {code: $conflict.code, blocks: $conflict.blocks} | merge ($conflict | reject code blocks) })
    {conflicts: $ordered, proposable: $proposable, not_compared: {rules: $skipped, files: $skipped_files}}
}

# The findings of the vocabularies `vocabularies` under the StylesPath `styles` against the term
# base's `entries`: vocab_accepts_avoided_term and vocab_casing_differs for accept.txt, and
# contradicting_rule for reject.txt, each with code, blocks, rule, file (relative to `top`),
# line, term, term_base, and message.
export def vocabulary-conflicts [entries: table, styles: string, vocabularies: list<string>, top: string]: nothing -> list<record> {
    let index = (term-index $entries)
    mut found = []
    for vocabulary in ($vocabularies | uniq) {
        let directory = ($styles | path join config vocabularies $vocabulary)
        for kind in [accept reject] {
            let path = ($directory | path join $"($kind).txt")
            if not ($path | path exists) { continue }
            let file = (relative $top $path)
            for entry in (open --raw $path | lines | enumerate) {
                let term = (literal $entry.item)
                if $term == null { continue }
                let at = $"($file):($entry.index + 1)"
                let lower = ($term | str lowercase)
                let base = {rule: (if $kind == accept { null } else { "Vale.Avoid" }), file: $file, line: ($entry.index + 1), term: $term}
                if $kind == accept {
                    let avoided = ($index | where lower == $lower and role == avoid).0?
                    if $avoided != null {
                        $found = ($found | append ($base | merge {code: vocab_accepts_avoided_term, blocks: false, term_base: (term-base $avoided.entry $avoided.term)
                            message: $"'($term)' is in ($at), so Vale never reports it as a term to avoid, though the entry ($avoided.entry.term_id) says to use '($avoided.entry.label)'. Remove that line."}))
                        continue
                    }
                    let approved = ($index | where lower == $lower and role == approved).0?
                    if $approved != null and $approved.term != $term {
                        $found = ($found | append ($base | merge {code: vocab_casing_differs, blocks: false, term_base: (term-base $approved.entry null)
                            message: $"($at) accepts '($term)', and the entry ($approved.entry.term_id) writes '($approved.term)', so Vale.Terms and Terms.Casing give different answers. Change that line to '($approved.term)', or propose the change with `promptless-terms propose`."}))
                    }
                } else {
                    let approved = (approved-matches $index $term true).0?
                    if $approved != null {
                        $found = ($found | append ($base | merge {code: contradicting_rule, blocks: true, term_base: (term-base $approved.entry null)
                            message: $"'($term)' is in ($at), so Vale.Avoid flags it, and the entry ($approved.entry.term_id) approves '($approved.term)'. ($DECIDE)"}))
                    }
                }
            }
        }
    }
    $found
}

# Older markers can verify only the whole set. Never infer ownership from a filename.
export def hashes [terms: string]: nothing -> record {
    rule-files $terms | reduce --fold {} {|file, acc|
        $acc | insert $file (open --raw ($terms | path join $file) | hash sha256)
    }
}

export def verified [terms: string, marker: any, hashes: record]: nothing -> list<string> {
    if $marker == null { return [] }
    if $marker.rule_hashes? == null {
        if (digest $terms) == $marker.rules_sha256 { return ($hashes | columns) }
        return []
    }
    $hashes | columns | where {|file| ($hashes | select $file) == ($marker.rule_hashes | select -o $file) }
}

export def entry-changes [before: table, after: table]: nothing -> record {
    let old = ($before | group-by term_id)
    let new = ($after | group-by term_id)
    {
        added: ($after | where {|entry| $entry.term_id not-in $old })
        removed: ($before | where {|entry| $entry.term_id not-in $new })
        changed: ($after | each {|entry|
            let prior = ($old | select -o $entry.term_id | values).0?.0?
            if $prior != null and $prior != $entry { {before: $prior, after: $entry} }
        })
    }
}

# The API orders deletions newest first. Require both sides of the substitution to match.
export def classify [pairs: list, deleted: list, collection: any]: nothing -> record {
    let relevant = ($deleted | where {|row|
        $collection == null or ($row.collections | is-empty) or ($row.collections | any {|name| ($name | str lowercase) == ($collection | str lowercase) })
    })
    mut new = []
    mut removed = []
    for pair in $pairs {
        let key = {|word| if $pair.exact { $word } else { $word | str lowercase } }
        let match = ($relevant | where {|row|
            (do $key $row.label) == (do $key $pair.use) and ($row.avoided_terms | any {|word| (do $key $word) == (do $key $pair.avoid) })
        }).0?
        if $match == null {
            $new = ($new | append $pair)
        } else {
            $removed = ($removed | append ($pair | merge ($match | select deleted_at actor_kind actor_id)))
        }
    }
    {proposable: {pairs: ($new | length), rules: $new}, deleted: $removed}
}
