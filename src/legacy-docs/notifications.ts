#!/usr/bin/env node
import { run } from './client'

const card = ['suggestion_id', 'buttons', 'include_suggestion_card', 'start_new_thread']

run({
  name: 'legacy-doc-notifications',
  route: 'doc-notifications',
  commands: {
    'slack/send': {
      required: ['message', 'channel'],
      optional: [...card, 'thread_ts', 'reply_broadcast', 'suggestion_card_kind'],
    },
    'slack/upload': { required: ['file_path', 'channel', 'thread_ts'] },
    'teams/send': { required: ['message', 'conversation_id'], optional: [...card, 'root_activity_id'] },
    'jira/comment': { required: ['issue_key', 'message'], optional: ['suggestion_id', 'pr_url'] },
    'email/send': { required: ['email', 'subject', 'body'] },
  },
})
