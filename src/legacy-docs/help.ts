// Keep operational guidance available before login. Only an explicit --schema
// request needs the current server's field definitions and nested JSON types.
const publication = [
  'Use --priority critical, high, medium or low for the impact on readers.',
  '--description supplies Markdown for the review body. Repeat --trigger-handles for the requests served by this change.',
  '--create-pr asks the runtime to publish. A ready review may merge immediately under the collection policy.',
  'Use --hold-auto-merge for human review or --draft to keep a new PR in draft. Use --customer-requested only for a direct customer request.',
].join('\n')

const card = 'Use --include-suggestion-card with --suggestion-id. Repeat --buttons for PUBLISH, CREATE_PR, VIEW_PR or REVIEW_IN_PROMPTLESS. PUBLISH can merge the change even with an auto-merge hold.'

const suggestions: Record<string, string> = {
  list: 'List suggestions newest first. Use --status open (default) or all. Filter with --repo OWNER/NAME.',
  get: 'Read the saved suggestion, including the branch and linked review.',
  record: 'Record an open review with --pr-url or a pushed branch with --repo and --branch. A new branch without a review needs title, description and priority. Recording makes the teammate responsible for upkeep.',
  'set-labels': 'Replace the labels of an open or closed suggestion with the complete --labels list. The labels on its pull or merge request do not change.',
  create: 'Save a suggestion on a docs branch. Use --link-pr-url for an existing review instead of --create-pr or --draft.\n' + publication,
  update: 'Revise a saved suggestion. Supplied --labels and --assignees replace their respective lists. Use --docs-pr-url instead of --create-pr to link a review. Explain --cross-link with --cross-link-reason.\n' + publication,
  close: 'Close suggestions under the authorizing trigger. Pass --suggestions as a JSON array of repository and branch objects. Use --superseded-by for the surviving branch.',
  merge: 'Merge the open review for --suggestion-id only when --trigger-handle carries a request to publish or merge.',
  'check-pr-body': 'Check the local Markdown file at --body-file-path for the suggestion’s managed screenshot URLs.',
  'threads/list': 'Read discussion messages and anchors. Use --thread-id to select a single discussion.',
  'threads/set-resolved': 'Resolve a discussion with --resolved or reopen it with --no-resolved.',
  'comments/post': 'Post a discussion message. After an uncertain result, read the thread before posting again.',
}

const citations: Record<string, string> = {
  list: 'List live citations for the branch. Use --file to select one repository-relative path.',
  add: [
    'Save one verified claim for --file, a path relative to the docs repository.',
    '--source must be the exact HTTP(S) URL checked. GitHub and GitLab file, tree and commit URLs require a full commit SHA (40 or 64 hexadecimal characters). An optional #L10 or #L10-L20 anchor selects lines.',
    '--claim states what the source establishes in one sentence of at most 20 words. Use the terms on the docs page.',
    '--lines N or A-B identifies the passage in the current docs branch. Omit it to cite the file as a whole.',
  ].join('\n'),
  withdraw: 'Withdraw the citation identified by --id. Use --reason source-changed, claim-removed or wrong-source.',
  'comments/list': 'List file-level source comments and their placement on the saved revision.',
  'comments/update': 'Revise a source comment by ID. Set its opening text with --lead or repeat --add-citations and --remove-citations with citation IDs.',
  'comments/delete': 'Delete a file-level source comment by ID. Check the result for citations moved to another comment.',
}

const triggers: Record<string, string> = {
  history: 'Read what earlier triggers for a pull or merge request decided. Pass --trigger-handle with the trigger you’re deciding, not one of its earlier_triggers. The result holds the triggers received before it for the same pull or merge request.',
  'set-status': 'Set --status processing or completed. On completion, use --resolution for the result and --no-reply-reason when no response is needed. Outcomes are suggestions_created, no_change_needed, needs_input and failed.',
  'fulfill-reply': 'Record exactly one of --fulfillment-reference from a delivered substantive reply or --no-reply-reason explaining why no reply is needed.',
}

const notifications: Record<string, string> = {
  'slack/send': 'Reply with the exact --thread-ts or use --start-new-thread for a new message. Use --suggestion-card-kind new or updated.\n' + card,
  'slack/upload': 'Upload a workspace file to an existing Slack thread using its parent --thread-ts. A file ID does not fulfill a reply obligation.',
  'teams/send': 'Send to --conversation-id. Use --root-activity-id for an existing thread.\n' + card,
  'jira/comment': 'Comment on --issue-key. Use --pr-url to link a docs review to the issue.',
  'email/send': 'Send an escalation to an allowlisted --email address. Supply the Markdown message in --body or --body-file.',
}

export function helpFor(name: string, path: string): string {
  if (name === 'legacy-doc-triggers') return triggers[path]
  if (name === 'legacy-doc-notifications') return notifications[path]
  if (name === 'legacy-doc-citations') return citations[path]
  if (path.startsWith('citations/')) return citations[path.slice('citations/'.length)]
  return suggestions[path]
}
