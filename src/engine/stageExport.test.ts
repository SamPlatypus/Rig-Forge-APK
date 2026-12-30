import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeCreatureDna, encodeCreatureDna } from './creatureDna';
import { getDefaultEnvironmentForSpecies } from './environmentEngine';
import { buildStandaloneHtmlBundle } from './exporter';
import { BUILTIN_PROFILES, cloneProfile } from './presets';
import { createProfileFromSpecies, getEffectiveSpecies, randomizeSpecies } from './species';
import { buildStagePackage, stageFileName, validateStagePackage, type StagePackage } from './stageExport';
import type { AvatarProfile, ReactionRule } from './types';

const getProfile = (id: string) => cloneProfile(BUILTIN_PROFILES.find((p) => p.id === id)!);
const convert = (profile: AvatarProfile) => buildStagePackage(profile).stagePackage;

/** The same first-match, plain-text lookup Stage Framework does. Without a match it stays put. */
function hear(pkg: StagePackage, message: string, current = 'idle'): string {
  const text = ` ${message}`.toLowerCase();
  const match = pkg.stateMachine.transitions.find((t) =>
    t.triggerKeywords.some((keyword) => text.includes(keyword))
  );
  return pkg.stateMachine.states.find((s) => s.id === (match?.to ?? current))!.label;
}

function withReactions(rules: Array<Partial<ReactionRule>>): AvatarProfile {
  const profile = getProfile('pip-frog');
  const base = { ...profile.personality.reactions[0], triggerType: 'keyword' as const };
  profile.personality.reactions = rules.map((rule, i) => ({ ...base, id: `r${i}`, ...rule }));
  return profile;
}

test('every built-in and generated character makes a file Stage Framework accepts', () => {
  const generated = [1, 2, 3, 4, 5].map((seed) =>
    createProfileFromSpecies(BUILTIN_PROFILES[seed], randomizeSpecies(seed))
  );
  for (const profile of [...BUILTIN_PROFILES, ...generated]) {
    for (const role of ['friendbot', 'director'] as const) {
      const pkg = convert({ ...cloneProfile(profile), stage: { role } });
      assert.deepEqual(validateStagePackage(pkg), [], `${profile.id} as ${role}`);
      assert.equal(pkg.role, role);
      assert.equal(pkg.id, profile.id);
    }
  }
});

test('a character with blank or missing texts still makes a valid file', () => {
  const profile = getProfile('sora-anime');
  profile.id = '';
  profile.name = ' ';
  profile.role = '';
  profile.visual.palette.accent = 'tomato';
  const loose = profile as { visual: { description?: string }; personality: { reactions: unknown[] } };
  delete loose.visual.description;
  loose.personality.reactions = [{ emotion: 'happy' }];
  assert.deepEqual(validateStagePackage(convert(profile)), []);
  assert.equal(stageFileName(profile), 'character.rigforge.json');
});

test('a voice outside the limits is moved to the nearest one and the user is told', () => {
  const { stagePackage, notes } = buildStagePackage(getProfile('pip-frog'));
  assert.equal(stagePackage.voice.speed, 1.6);
  assert.match(notes.join(), /speed changed from 1\.62 to 1\.6/);
  assert.deepEqual(buildStagePackage(getProfile('sora-anime')).notes, []);
});

test('messages set off the right reaction, and only whole words count', () => {
  const sora = convert(getProfile('sora-anime'));
  const expected: Record<string, string> = {
    hi: 'Greeting received',
    'Hi, how are you?': 'Greeting received',
    'oh hiii': 'Greeting received',
    'What is his name?': 'Open question asked',
    'Tell him a story': 'Idle',
    'I think they know this thing': 'Idle',
    'Thanks for that': 'Positive feedback',
    'I am so tired': 'Stress or fatigue cue',
  };
  for (const [message, label] of Object.entries(expected)) {
    assert.equal(hear(sora, message), label, message);
  }
});

test('any other question mark goes to the first question reaction, as in Rig Forge', () => {
  const pkg = convert(
    withReactions([
      { label: 'Hello', pattern: 'hello' },
      { label: 'Asked', triggerType: 'question', pattern: 'explain' },
    ])
  );
  assert.equal(hear(pkg, 'Is it raining?'), 'Asked');
  assert.equal(hear(pkg, 'Hello, is it raining?'), 'Hello');
});

test('regular expressions become plain words, and ones without any still get their own state', () => {
  const profile = withReactions([
    { label: 'Colour', pattern: 'colou?r' },
    { label: 'Praise', pattern: '^(good|great) job$' },
    { label: 'Edge', pattern: '\\bfrog\\b' },
    { label: 'Digits', pattern: '\\d+|[abc]' },
    { label: 'Broken', pattern: '[' },
  ]);
  const { stagePackage, notes } = buildStagePackage(profile);
  assert.equal(hear(stagePackage, 'what a color'), 'Colour');
  assert.equal(hear(stagePackage, 'a great job'), 'Praise');
  assert.equal(hear(stagePackage, 'the frog.'), 'Edge');
  assert.deepEqual(
    stagePackage.stateMachine.states.map((state) => state.label),
    ['Idle', 'Colour', 'Praise', 'Edge', 'Digits', 'Broken']
  );
  assert.deepEqual(validateStagePackage(stagePackage), []);
  assert.deepEqual(notes, buildStagePackage(getProfile('pip-frog')).notes);
});

test('a smiley is not set off by the punctuation in an ordinary message', () => {
  const mark = (pattern: string) => convert(withReactions([{ label: 'Mark', pattern }]));
  const smileys = [':)', ':(', ';)', '=)', '(:', '8-)', '^_^', '>.<', '@.@', '\\o/', ':\\|', ':-?\\)'];
  for (const smiley of smileys) {
    for (const message of ['Note: one; two = 3', 'From 8-9 pm', 'my_file -> me@home', 'and/or']) {
      assert.equal(hear(mark(smiley), message), 'Idle', `${smiley} in "${message}"`);
    }
  }
  assert.equal(hear(mark(':)'), 'Thanks :)'), 'Mark');
  assert.equal(hear(mark(':\\|'), 'Hm :|'), 'Mark');
  for (const message of ['Yay!', 'Thanks :)']) assert.equal(hear(mark('yay|:)'), message), 'Mark');
  for (const message of ['Ready?', 'Love ❤']) assert.equal(hear(mark('(\\?|❤)'), message), 'Mark');
});

test('a reaction without keywords also ends when a message does not call for it', () => {
  const pkg = convert(withReactions([{ label: 'Dots', pattern: '...' }]));
  assert.equal(hear(pkg, 'tell me about ponds', 'dots'), 'Idle');
});

test('reactions with the same or an empty label get their own IDs', () => {
  const pkg = convert(
    withReactions([
      { label: 'Idle', pattern: 'one' },
      { label: 'Custom trigger', pattern: 'two' },
      { label: 'Custom trigger', pattern: 'three' },
      { label: '', pattern: 'four' },
    ])
  );
  assert.deepEqual(
    pkg.stateMachine.states.map((s) => s.id),
    ['idle', 'idle-2', 'custom-trigger', 'custom-trigger-2', 'reaction-4']
  );
});

test("the user's own answers are used, and a prompt that is too short is reported", () => {
  const profile = getProfile('pip-frog');
  profile.stage = {
    systemPrompt: 'You are Pip and you only talk about ponds.',
    constraints: '- No swearing\n\n• Stay near water',
    voiceId: 'bm_george',
  };
  const pkg = convert(profile);
  assert.equal(pkg.systemPrompt, 'You are Pip and you only talk about ponds.');
  assert.deepEqual(pkg.constraints, ['No swearing', 'Stay near water']);
  assert.equal(pkg.voice.voiceId, 'bm_george');

  profile.stage.systemPrompt = 'Be Pip.';
  assert.deepEqual(validateStagePackage(convert(profile)).map((issue) => issue.field), ['systemPrompt']);
});

test('each reaction keeps its own mood and gesture, and idle stays in the usual mood', () => {
  for (const profile of BUILTIN_PROFILES) {
    const [idle, ...reactions] = convert(profile).stateMachine.states;
    assert.deepEqual(
      reactions.map((state) => [state.label, state.rigEmotion, state.rigGesture]),
      profile.personality.reactions.map((rule) => [rule.label, rule.emotion, rule.gesture])
    );
    assert.ok(!('rigEmotion' in idle) && !('rigGesture' in idle));
  }
});

test('the whole character goes along to be drawn live, without its Stage answers', () => {
  const moved = getProfile('pip-frog');
  moved.environment = getDefaultEnvironmentForSpecies('dragon', 'ember-dragon');
  const creature = createProfileFromSpecies(BUILTIN_PROFILES[1], randomizeSpecies(3));
  for (const profile of [...BUILTIN_PROFILES, moved, creature]) {
    const { stage: _stage, ...character } = profile;
    const pkg = convert({ ...character, stage: { systemPrompt: 'A private note about ponds.' } });
    const environment =
      profile.environment ??
      getDefaultEnvironmentForSpecies(getEffectiveSpecies(profile).id, profile.id);
    assert.deepEqual(JSON.parse(JSON.stringify(pkg)).rigProfile, { ...character, environment });
  }
});

test('the answers travel with a DNA token but stay out of the shareable HTML', () => {
  const profile = getProfile('pip-frog');
  profile.stage = { role: 'director', systemPrompt: 'A private note about ponds.' };
  const restored = decodeCreatureDna(encodeCreatureDna(profile).token);
  assert.ok(restored.ok);
  assert.deepEqual(restored.profile.stage, profile.stage);
  assert.ok(!buildStandaloneHtmlBundle(profile).includes('A private note about ponds.'));
});

test('a creature made from another character does not inherit its answers', () => {
  const profile = getProfile('pip-frog');
  profile.stage = { systemPrompt: 'You are Pip and you only talk about ponds.' };
  const pkg = convert(createProfileFromSpecies(profile, randomizeSpecies(7)));
  assert.match(pkg.systemPrompt, new RegExp(`^You are ${pkg.name} `));
});
