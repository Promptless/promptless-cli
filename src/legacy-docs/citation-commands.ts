import type { Commands } from './client'

const branch = ['repo', 'branch']

export const citations: Commands = {
  list: { required: branch, optional: ['file'] },
  add: { required: [...branch, 'file', 'source', 'claim'], optional: ['lines'] },
  withdraw: { required: ['id', 'reason'] },
  'comments/list': { required: branch },
  'comments/update': { required: ['id'], optional: ['add_citations', 'remove_citations', 'lead'] },
  'comments/delete': { required: ['id'] },
}
