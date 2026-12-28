import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { WHO_IS_WHO_HELP, WHO_IS_WHO_SUBCOMMANDS, failure, parseAnswer, parseArgs, shape } from './cli'

const CITED = ['--evidence-url', 'https://acme.test/proof', '--reason', 'Same email in both profiles.']
const cited = { evidence_url: 'https://acme.test/proof', reason: 'Same email in both profiles.' }

function request(argv: string[]): unknown {
  const parsed = parseArgs(argv)
  assert.equal(parsed.kind, 'request', JSON.stringify(parsed))
  return parsed.kind === 'request' ? parsed.request : null
}

describe('parseArgs', () => {
  it('asks the API for each lookup', () => {
    assert.deepEqual(request(['find', '--system', 'github', '--id=@trivera']), {
      method: 'GET',
      path: '/people/find?system=github&id=%40trivera',
    })
    assert.deepEqual(request(['get', '--person', 'person-a-b-c-d-e-f']), { method: 'GET', path: '/people/person-a-b-c-d-e-f' })
    assert.deepEqual(request(['duplicates']), { method: 'GET', path: '/people-duplicates' })
    assert.deepEqual(request(['duplicates', '--person', 'person-a-b-c-d-e-f']), {
      method: 'GET',
      path: '/people-duplicates?person=person-a-b-c-d-e-f',
    })
    assert.deepEqual(request(['log']), { method: 'GET', path: '/people-changes' })
    assert.deepEqual(request(['log', '--this-session', '--limit', '5']), {
      method: 'GET',
      path: '/people-changes?own=true&limit=5',
    })
  })

  it('sends each change with its evidence and reason', () => {
    assert.deepEqual(request(['link', '--person', 'person-tom', '--system', 'jira', '--id', '557058:tom', ...CITED]), {
      method: 'POST',
      path: '/people-changes/link',
      body: { person: 'person-tom', system: 'jira', id: '557058:tom', ...cited },
    })
    assert.deepEqual(request(['unlink', '--person', 'person-tom', '--system', 'jira', '--id', '557058:tom', ...CITED]), {
      method: 'POST',
      path: '/people-changes/unlink',
      body: { person: 'person-tom', system: 'jira', id: '557058:tom', ...cited },
    })
    assert.deepEqual(request(['merge', '--person', 'person-ann', '--into', 'person-tom', ...CITED]), {
      method: 'POST',
      path: '/people-changes/merge',
      body: { person: 'person-ann', into: 'person-tom', ...cited },
    })
    assert.deepEqual(request(['split', '--record', 'person-ann', ...CITED]), {
      method: 'POST',
      path: '/people-changes/split',
      body: { record: 'person-ann', ...cited },
    })
    assert.deepEqual(request(['not-same', '--person', 'person-tom', '--other', 'person-bob', ...CITED]), {
      method: 'POST',
      path: '/people-changes/not-same',
      body: { person: 'person-tom', other: 'person-bob', ...cited },
    })
    assert.deepEqual(request(['undo', '--change', 'change-a-b-c-d-e-f']), {
      method: 'POST',
      path: '/people-changes/change-a-b-c-d-e-f/undo',
    })
    assert.deepEqual(request(['redo', '--change=change-a-b-c-d-e-f']), {
      method: 'POST',
      path: '/people-changes/change-a-b-c-d-e-f/redo',
    })
  })

  it('refuses a change without evidence, an unknown option, and a bad limit', () => {
    for (const argv of [
      [],
      ['promote'],
      ['merge', '--person', 'person-ann', '--into', 'person-tom', '--reason', 'Names match.'],
      ['find', '--system', 'slack'],
      ['find', '--system', 'slack', '--id', ' '],
      ['get', '--person', 'person-tom', '--json'],
      ['log', '--limit', 'many'],
      ['log', '--this-session=yes'],
      ['undo', 'change-a-b-c-d-e-f'],
    ]) {
      assert.equal(parseArgs(argv).kind, 'usage_error', argv.join(' '))
    }
  })

  it('answers --help for the program and for each subcommand', () => {
    assert.deepEqual(parseArgs(['--help']), { kind: 'help', text: WHO_IS_WHO_HELP })
    for (const subcommand of WHO_IS_WHO_SUBCOMMANDS) {
      assert.deepEqual(parseArgs([subcommand.name, '-h']), { kind: 'help', text: subcommand.help })
      assert.ok(WHO_IS_WHO_HELP.includes(subcommand.summary))
    }
  })
})

describe('shape', () => {
  it('names people by handle in find and prints every other answer as it came', () => {
    const account = { system: 'slack', id: 'U0TOM00001', shown_as: 'Tom', link_status: 'verified', active: true }
    const person = { person: 'person-tom', display_name: 'Tom', dashboard_role: 'admin', merged_records: [] }
    const match = { person_id: 'uuid', ...person, accounts: [{ ...account, confirmed: true }] }
    assert.deepEqual(shape('find', { matches: [match], hint: 'x' }), {
      matches: [{ ...person, accounts: [account] }],
      hint: 'x',
    })
    assert.deepEqual(shape('get', match), match)
  })
})

describe('failure', () => {
  it('reads the code and message of each error body the API answers with', () => {
    assert.deepEqual(failure(409, { error: 'conflict', message: 'Those are already one person.' }), {
      code: 'conflict',
      message: 'Those are already one person.',
    })
    assert.equal(failure(401, { error: 'authentication_failed', message: 'x' }).code, 'auth_failed')
    assert.deepEqual(failure(422, { detail: [{ loc: ['query', 'id'], msg: 'Not a Jira account id.' }] }), {
      code: 'invalid',
      message: 'Not a Jira account id.',
    })
    assert.deepEqual(failure(502, null), { code: 'api_error', message: 'Promptless answered 502.' })
  })
})

describe('parseAnswer', () => {
  it('gives the body of a JSON answer and the error of a refusal', () => {
    assert.deepEqual(parseAnswer(200, '{"outcome":"merged"}'), { body: { outcome: 'merged' } })
    assert.deepEqual(parseAnswer(409, '{"error":"conflict","message":"Those are already one person."}'), {
      code: 'conflict',
      message: 'Those are already one person.',
    })
  })

  it('reports a 2xx answer that is not JSON as an error, never as a change that was made', () => {
    const answer = parseAnswer(200, '<html>Sign in</html>')
    assert.ok('code' in answer && answer.code === 'api_error' && answer.message.includes('not JSON'))
  })
})
