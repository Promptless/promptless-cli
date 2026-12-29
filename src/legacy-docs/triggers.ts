#!/usr/bin/env node
import { run } from './client'

run({
  name: 'legacy-doc-triggers',
  route: 'doc-triggers',
  commands: {
    'set-status': {
      required: ['trigger_handle', 'status'],
      optional: ['resolution', 'no_reply_reason', 'outcome'],
    },
    history: { optional: ['trigger_handle'] },
    'fulfill-reply': { required: ['trigger_handle'], optional: ['fulfillment_reference', 'no_reply_reason'] },
  },
})
