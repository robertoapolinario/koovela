import { describe, expect, it } from 'vitest';
import { checkRunnerPolicy } from '../src/runner-policy.ts';

const job = (runsOn: string) => `jobs:\n  deploy:\n    runs-on: ${runsOn}\n    steps:\n      - run: true\n`;

describe('runner self-hosted só em push na main ou workflow_dispatch (REQ-FND-096)', () => {
  it('push na main e workflow_dispatch passam', () => {
    expect(checkRunnerPolicy('w', `on:\n  push:\n    branches: [main]\n  workflow_dispatch:\n${job('[self-hosted, dev-hml-01]')}`)).toEqual([]);
    expect(checkRunnerPolicy('w', `on:\n  push:\n    branches:\n      - main\n${job('[self-hosted, dev-hml-01]')}`)).toEqual([]);
    expect(checkRunnerPolicy('w', `on: workflow_dispatch\n${job('self-hosted')}`)).toEqual([]);
  });
  it('pull_request, pull_request_target e schedule com o runner falham', () => {
    expect(checkRunnerPolicy('w', `on:\n  pull_request:\n${job('[self-hosted, dev-hml-01]')}`)).toHaveLength(1);
    expect(checkRunnerPolicy('w', `on: [push, pull_request]\n${job('self-hosted')}`)).toHaveLength(2);
    expect(checkRunnerPolicy('w', `on:\n  pull_request_target:\n    types: [opened]\n${job('dev-hml-01')}`)).toHaveLength(1);
    expect(checkRunnerPolicy('w', `on:\n  schedule:\n    - cron: '0 0 * * *'\n${job('[self-hosted]')}`)).toHaveLength(1);
  });
  it('push em outra branch, em tag ou sem filtro falha', () => {
    expect(checkRunnerPolicy('w', `on:\n  push:\n    branches: [main, dev]\n${job('self-hosted')}`)).toHaveLength(1);
    expect(checkRunnerPolicy('w', `on:\n  push:\n    tags: ['v*']\n${job('self-hosted')}`)).toHaveLength(1);
    expect(checkRunnerPolicy('w', `on:\n  push:\n${job('self-hosted')}`)).toHaveLength(1);
  });
  it('workflow sem runner self-hosted não é afetado', () => {
    expect(checkRunnerPolicy('w', `on:\n  pull_request:\n${job('ubuntu-24.04-arm')}`)).toEqual([]);
  });
});
