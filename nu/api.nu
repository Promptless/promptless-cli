# How promptless-terms reaches the Promptless API: the credential `promptless auth token` prints,
# and one call with it. promptless-terms.nu and check.nu use them; they are not part of the
# module's interface. A failure is an error whose message starts with its code, such as
# `auth_failed: ...`.

# The credential `promptless auth token` prints: token, api_base_url, org_id, expires_at.
export def credential []: nothing -> record {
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
export def call [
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
export def query [params: record]: nothing -> string {
    let kept = ($params | transpose key value | where {|param| $param.value != null and $param.value != false })
    if ($kept | is-empty) { return "" }
    $"?($kept | transpose --header-row --as-record | url build-query)"
}
