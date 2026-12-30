#!/usr/bin/env node
import { basename } from 'node:path'
import { citations } from './citation-commands'
import { run } from './client'

const branch = ['repo', 'branch']
const target = [...branch, 'suggestion_id']
const discussion = [...target, 'thread_id']
const details = ['title', 'description', 'priority']
const publication = ['base_branch', 'labels', 'assignees', 'create_pr', 'customer_requested',
  'hold_auto_merge', 'draft', 'trigger_handles']

// Both npm bin names point to this executable. Preserve the invoked alias in diagnostics.
run({
  name: basename(process.argv[1]) === 'doc-suggestions' ? 'doc-suggestions' : 'legacy-doc-suggestions',
  route: 'doc-suggestions',
  commands: {
    list: { optional: ['repo', 'status'] },
    get: { optional: target, suggestionTarget: true },
    record: { optional: [...branch, ...details, 'assignees', 'pr_url', 'trigger'] },
    'set-labels': { required: ['labels'], optional: target, suggestionTarget: true },
    create: { required: [...branch, ...details], optional: [...publication, 'link_pr_url'] },
    update: { required: branch, optional: [...details, ...publication, 'docs_pr_url', 'cross_link', 'cross_link_reason'] },
    close: { required: ['trigger_handle', 'reason', 'suggestions'], optional: ['superseded_by'] },
    merge: { required: ['trigger_handle', 'suggestion_id'] },
    'check-pr-body': { required: ['suggestion_id', 'body_file_path'] },
    'threads/list': { optional: discussion, suggestionTarget: true },
    'threads/set-resolved': { required: ['thread_id', 'resolved'], optional: target, suggestionTarget: true },
    'comments/post': {
      required: ['body'],
      optional: [...discussion, 'new_thread_anchor', 'fulfill_trigger_handles', 'mention_user_ids'],
      suggestionTarget: true,
    },
    ...Object.fromEntries(Object.entries(citations).map(([path, command]) => ['citations/' + path, command])),
  },
})
