#!/usr/bin/env node
import { citations } from './citation-commands'
import { run } from './client'

run({ name: 'legacy-doc-citations', route: 'doc-suggestions/citations', commands: citations })
