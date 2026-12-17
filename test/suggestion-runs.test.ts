import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRegistry, ModelRuntime } from '@earendil-works/pi-coding-agent';
import { Children } from '../src/agents.ts';
import { Memory } from '../src/memory.ts';
import { RunHistory, isSuggestionRun, isSuggestionWindow, type RunInfo } from '../src/runs.ts';
import { removeDir } from './support.ts';

const SUGGESTION_TASK = "Predict the human user's next message in their own words, under 20 words. Never mimic automatic notifications. If there's no clear follow-up, reply with nothing. Output only the message. Do not use tools.";
const SNAPSHOT = '/var/folders/x/T/t3-pi-suggestion-AbCd12/2026-12-17T09-09-02-331Z_01a28343.jsonl';
const run = (over: Partial<RunInfo> = {}): RunInfo => ({ id: 'sugg0001', task: SUGGESTION_TASK, cwd: '/p', model: 'm', thinking: 'off',
  parentSession: 'main', started: 1, depth: 1, state: 'interrupted', guidance: [], connected: true,
  window: { pid: process.pid, session: SNAPSHOT }, ...over });

test('T3 next-message suggestion windows are recognised by their snapshot session or prompt', () => {
  assert.equal(isSuggestionRun(run()), true);
  assert.equal(isSuggestionRun(run({ task: 'Predict the next message the user will send in this conversation. Reply with only that message, written as the user would type it, in under 20 words. Do not use tools. If there is no clear next step, reply with nothing.' })), true);
  assert.equal(isSuggestionRun(run({ task: 'Fix the failing test.', window: { pid: 1, session: '/tmp/session.jsonl' } })), false);
  assert.equal(isSuggestionRun({ ...run(), connected: false, window: undefined }), false, 'a plain subagent is not a suggestion window');
  assert.equal(isSuggestionRun({ ...run(), machine: 'vps' }), false, 'a machine projection belongs to its worker');
  assert.equal(isSuggestionWindow({ task: "Predict the human user's next message in their own words." }), true);
  assert.equal(isSuggestionWindow({ task: 'Look at this.', session: '/var/folders/x/T/t3-pi-suggestion-KjZT72/snapshot.jsonl' }), true);
});

test('loading a profile removes ended T3 suggestion runs and their copied transcripts, keeping live windows and real runs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'optchat-suggestion-'));
  try {
    const runsDir = join(dir, 'runs');
    mkdirSync(runsDir, { recursive: true });
    const transcript = (parent?: string) => [
      JSON.stringify({ type: 'session', version: 3, id: 'x', timestamp: '2026-12-17T09:31:17.371Z', cwd: dir, ...(parent ? { parentSession: parent } : {}) }),
      JSON.stringify({ type: 'message', id: 'm1', parentId: null, timestamp: '2026-12-17T09:31:18.000Z', message: { role: 'user', content: 'hello', timestamp: 1 } }),
    ].join('\n') + '\n';
    const save = (info: RunInfo, body?: string) => {
      if (body !== undefined) writeFileSync(join(runsDir, `${info.id}.jsonl`), body);
      writeFileSync(join(runsDir, `${info.id}.optchat.json`), JSON.stringify(info));
    };
    save(run({ id: 'sugg0001', sessionFile: join(runsDir, 'sugg0001.jsonl') }), transcript('/var/folders/x/T/t3-pi-suggestion-AbCd12/snapshot.jsonl'));
    save(run({ id: 'sugg0002', state: 'running', sessionFile: join(runsDir, 'sugg0002.jsonl') }), transcript('/var/folders/x/T/t3-pi-suggestion-AbCd12/snapshot.jsonl'));
    save(run({ id: 'real0001', task: 'Keep this work.', state: 'completed', connected: false, window: undefined, sessionFile: join(runsDir, 'real0001.jsonl') }), transcript());
    writeFileSync(join(runsDir, 'orphan01.jsonl'), transcript('/var/folders/x/T/t3-pi-suggestion-QwErTy/snapshot.jsonl'));

    const history = new RunHistory(dir);
    assert.equal(history.records.has('sugg0001'), false);
    assert.equal(existsSync(join(runsDir, 'sugg0001.jsonl')), false);
    assert.equal(existsSync(join(runsDir, 'sugg0001.optchat.json')), false);
    assert.equal(history.records.has('sugg0002'), true, 'a live suggestion window is kept until it ends');
    assert.equal(existsSync(join(runsDir, 'sugg0002.jsonl')), true);
    assert.equal(history.records.get('real0001')?.task, 'Keep this work.');
    assert.equal(existsSync(join(runsDir, 'real0001.jsonl')), true);
    assert.equal(history.records.has('x'), false, 'an orphan suggestion transcript is not imported as a historical child');
    assert.equal(existsSync(join(runsDir, 'orphan01.jsonl')), false);
  } finally { removeDir(dir); }
});

test('a T3 suggestion window that ends leaves no record, report or copied transcript', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'optchat-suggestion-end-'));
  const memory = new Memory(dir, async input => input.source.slice(0, 100), () => {});
  const runtime = await ModelRuntime.create({ authPath: join(dir, 'auth.json'), modelsPath: null, modelsStorePath: join(dir, 'models-cache.json'), refreshOnCreate: false });
  const reports: string[] = [], warnings: string[] = [];
  const runsDir = join(dir, 'runs'), snapshots = join(dir, 't3-pi-suggestion-AbCd12');
  mkdirSync(runsDir, { recursive: true }); mkdirSync(snapshots, { recursive: true });
  const snapshot = join(snapshots, 'snapshot.jsonl');
  writeFileSync(snapshot, JSON.stringify({ type: 'session', version: 3, id: 'snap', timestamp: '2026-12-17T09:00:00.000Z', cwd: dir }) + '\n'
    + JSON.stringify({ type: 'message', id: 'm1', parentId: null, timestamp: '2026-12-17T09:00:01.000Z', message: { role: 'user', content: 'the whole conversation before', timestamp: 1 } }) + '\n');
  writeFileSync(join(runsDir, 'sugg0003.optchat.json'), JSON.stringify(run({ id: 'sugg0003', state: 'running', window: { pid: process.pid, session: snapshot } })));
  const children = new Children(memory, new ModelRegistry(runtime), () => ({ provider: 'test', model: 'test', thinking: 'high' }), () => '',
    async text => { reports.push(text); }, text => warnings.push(text), dir);
  try {
    await children.endRemote('sugg0003', 'disconnected');
    assert.equal(children.history.records.has('sugg0003'), false);
    assert.equal(existsSync(join(runsDir, 'sugg0003.optchat.json')), false);
    assert.equal(existsSync(join(runsDir, 'sugg0003.jsonl')), false, 'the inherited conversation is not copied into runs/');
    assert.deepEqual(reports, [], 'no handoff report for a suggestion window');
    assert.deepEqual(warnings, []);
  } finally { await children.close(); await memory.close(); removeDir(dir); }
});
