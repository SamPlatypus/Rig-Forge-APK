/**
 * Turns a Rig Forge character into a Stage Framework `.rigforge` package (format 1.0.0).
 *
 * Answers Rig Forge has no setting for come from `profile.stage`. Any that are unset are drafted
 * from the character, so an export works without filling anything in.
 */
import { getDefaultEnvironmentForSpecies, getHabitatVisualPalette } from './environmentEngine';
import { getEffectiveSpecies } from './species';
import type {
  AvatarProfile,
  EmotionId,
  GestureId,
  PersonalityTraits,
  ReactionRule,
  StageRole,
} from './types';
import { resolveVoiceProfile, type VoiceProfile } from './voiceProfiles';

export interface StagePackage {
  formatVersion: '1.0.0';
  id: string;
  name: string;
  title: string;
  role: StageRole;
  summary: string;
  model: {
    engine: 'local-sim' | 'llama.cpp';
    modelClass: '7B-14B' | '1B-3B' | 'custom';
    modelId: string;
    endpointUrl: string;
    contextSize: number;
    temperature: number;
    maxTokens: number;
  };
  systemPrompt: string;
  constraints: string[];
  tone: {
    verbosity: 'concise' | 'balanced' | 'expansive';
    emotionalRange: string;
    responseStyle: 'analytical' | 'warm-archivist' | 'quick-improv' | 'editorial';
    speakingCadence: string;
  };
  voice: {
    engine: 'kokoro';
    kokoroEndpoint: string;
    voiceId: string;
    pitch: number;
    speed: number;
    inflection: 'neutral' | 'warm' | 'expressive' | 'measured';
  };
  appearance: {
    avatarUrl: string;
    accentTone: string;
    silhouette: 'portrait' | 'automaton' | 'scout';
    idleMood: string;
    habitat: { label: string; backgroundCss: string; accentHex: string };
    idleAnimation: 'breathing';
  };
  stateMachine: { initialState: string; states: StageState[]; transitions: StageTransition[] };
  knowledgeBase: Array<{ id: string; title: string; tags: string[]; content: string }>;
  mcpTools: string[];
  /** The whole character, for Stage Framework to draw live instead of showing the picture. */
  rigProfile?: Omit<AvatarProfile, 'stage'>;
  updatedAt: string;
}

interface StageState {
  id: string;
  label: string;
  instruction: string;
  toneBias: string;
  /** What the live character does. Without these, Stage Framework guesses it from the words above. */
  rigEmotion?: EmotionId;
  rigGesture?: GestureId;
}

interface StageTransition {
  from: string;
  to: string;
  triggerKeywords: string[];
  reason: string;
}

export interface StageIssue {
  field: string;
  message: string;
}

/** Kokoro's English voices, the engine Stage Framework speaks with. */
export const STAGE_VOICE_GROUPS = [
  {
    label: 'American, female',
    ids: ['af_heart', 'af_alloy', 'af_aoede', 'af_bella', 'af_jessica', 'af_kore', 'af_nicole', 'af_nova', 'af_river', 'af_sarah', 'af_sky'],
  },
  {
    label: 'American, male',
    ids: ['am_michael', 'am_adam', 'am_echo', 'am_eric', 'am_fenrir', 'am_liam', 'am_onyx', 'am_puck', 'am_santa'],
  },
  { label: 'British, female', ids: ['bf_emma', 'bf_alice', 'bf_isabella', 'bf_lily'] },
  { label: 'British, male', ids: ['bm_george', 'bm_daniel', 'bm_fable', 'bm_lewis'] },
];

/** The same local models Stage Framework gives its own friendbots and its own director. */
const STAGE_MODELS: Record<StageRole, StagePackage['model']> = {
  friendbot: {
    engine: 'local-sim',
    modelClass: '1B-3B',
    modelId: 'llama-3.2-3b-instruct-q4_k_m.gguf',
    endpointUrl: 'http://127.0.0.1:8084/v1/chat/completions',
    contextSize: 4096,
    temperature: 0.65,
    maxTokens: 220,
  },
  director: {
    engine: 'local-sim',
    modelClass: '7B-14B',
    modelId: 'mistral-nemo-12b-instruct-q4_k_m.gguf',
    endpointUrl: 'http://127.0.0.1:8080/v1/chat/completions',
    contextSize: 8192,
    temperature: 0.45,
    maxTokens: 280,
  },
};

const PITCH_LIMITS = [0.5, 2] as const;
const SPEED_LIMITS = [0.6, 1.6] as const;

const ACCENT_HUES = { rose: 347, amber: 32, sage: 161, teal: 175, cobalt: 221 };
const ACCENT_TONES = ['slate', ...Object.keys(ACCENT_HUES)];

/** Words for a trait below 35, below 65, below 85, and above. Each one completes "You are ...". */
const TRAIT_WORDS: Record<keyof PersonalityTraits, [string, string, string, string]> = {
  warmth: ['cool and reserved', 'polite', 'friendly', 'very warm'],
  curiosity: ['hard to distract', 'open to new ideas', 'curious', 'endlessly curious'],
  composure: ['easily flustered', 'quick to show what you feel', 'steady', 'calm under pressure'],
  energy: ['quiet and slow-paced', 'relaxed', 'lively', 'full of energy'],
  empathy: ['matter-of-fact about feelings', 'considerate', 'caring', 'quick to notice how others feel'],
};

/** How each emotion reads in a sentence, and what the character looks like while waiting. */
const EMOTION_WORDS: Record<EmotionId, { feeling: string; idleMood: string }> = {
  neutral: { feeling: 'calm', idleMood: 'Calm and listening' },
  happy: { feeling: 'happy', idleMood: 'Cheerful and ready to chat' },
  sad: { feeling: 'sad', idleMood: 'Quiet and a little down' },
  angry: { feeling: 'angry', idleMood: 'Restless and fired up' },
  curious: { feeling: 'curious', idleMood: 'Curious about what comes next' },
  focused: { feeling: 'focused', idleMood: 'Focused and paying attention' },
  surprised: { feeling: 'surprised', idleMood: 'Wide-eyed and alert' },
  empathetic: { feeling: 'caring', idleMood: 'Gentle and listening closely' },
};

const emotionWords = (id: EmotionId) => EMOTION_WORDS[id] ?? EMOTION_WORDS.neutral;

const clamp = (value: number, [min, max]: readonly [number, number]) =>
  Number(Math.min(max, Math.max(min, Number.isFinite(value) ? value : 1)).toFixed(2));

const slugify = (text: string) =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** Characters from an older version or an edited backup can lack a text. */
const clean = (text: string | undefined) => (text ?? '').trim();

const withoutFullStop = (text: string | undefined) => clean(text).replace(/\.+$/, '');

export function stageFileName(profile: AvatarProfile): string {
  return `${slugify(clean(profile.name)) || 'character'}.rigforge.json`;
}

function toHex6(color: string): string | null {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(clean(color))?.[1];
  if (!hex) return null;
  return `#${hex.length === 3 ? hex.replace(/./g, '$&$&') : hex}`.toLowerCase();
}

/** Stage Framework has six accent colours. Picks the one with the nearest hue, or slate for greys. */
function nearestAccentTone(color: string): string {
  const hex = toHex6(color);
  if (!hex) return 'slate';
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const max = Math.max(r, g, b);
  const spread = max - Math.min(r, g, b);
  if (spread < 30) return 'slate';
  const sector = max === r ? (g - b) / spread : max === g ? 2 + (b - r) / spread : 4 + (r - g) / spread;
  const hue = (sector * 60 + 360) % 360;
  const distance = (other: number) => Math.min(Math.abs(hue - other), 360 - Math.abs(hue - other));
  return Object.entries(ACCENT_HUES).sort((a, b2) => distance(a[1]) - distance(b2[1]))[0][0];
}

/**
 * Rig Forge matches reactions with regular expressions, but Stage Framework only looks for plain
 * text. Returns the longest piece of plain text that one alternative of a pattern is sure to match.
 */
function longestPlainText(regex: string): string {
  const runs = [''];
  const breakRun = () => runs.push('');
  for (let i = 0; i < regex.length; i += 1) {
    const ch = regex[i];
    const last = runs.length - 1;
    if (ch === '\\') {
      i += 1;
      const escaped = regex[i] ?? '';
      if (!/[a-z0-9]/i.test(escaped)) runs[last] += escaped;
      else if (escaped !== 'b') breakRun(); // \b is a word edge; \d, \w and \s stand for unknown text
    } else if (ch === '?' || ch === '*' || ch === '{') {
      runs[last] = runs[last].slice(0, -1); // the character before it may be missing
      breakRun();
      if (ch === '{') i = Math.max(i, regex.indexOf('}', i));
    } else if (ch === '[') {
      breakRun();
      i = Math.max(i, regex.indexOf(']', i));
    } else if ('.+()'.includes(ch)) {
      breakRun();
    } else if (ch !== '^' && ch !== '$') {
      runs[last] += ch;
    }
  }
  return runs.map((run) => run.trim()).sort((a, b) => b.length - a.length)[0];
}

/** Rig Forge looks for a trigger that is not a valid pattern, such as ":)", as plain text. */
function isPlainText(trigger: string): boolean {
  try {
    new RegExp(trigger);
    return false;
  } catch {
    return true;
  }
}

function triggerWords(pattern: string): string[] {
  const asWritten = isPlainText(pattern);
  const alternatives = clean(pattern)
    .replace(/\(\?(?:[:=!]|<[=!])/g, '(')
    .match(/(?:\\.|[^|])+/g); // not split at an escaped "\|"
  const words = (alternatives ?? []).map((part) =>
    (asWritten ? part.trim() : longestPlainText(part)).toLowerCase()
  );
  // One letter, or one sign such as ":", is in almost any message; a "?", "!", "…" or emoji is fine.
  return [...new Set(words)].filter(
    (word) => word.length > 1 || /[?!…]|\p{Extended_Pictographic}/u.test(word)
  );
}

const isShortWord = (word: string) => /^\p{L}{2}$/u.test(word);

/**
 * Stage Framework looks for a keyword anywhere in a message, so "hi" would also fire on "this". It
 * always puts a space before the message, so a leading space makes a word match only where a word
 * starts. Two-letter words start too many others ("his", "you"), so they also need an ending.
 */
function toKeywords(word: string): string[] {
  if (isShortWord(word)) return [' ', ',', '.', '!', '?'].map((ending) => ` ${word}${ending}`);
  return [/^[\p{L}\p{N}]/u.test(word) ? ` ${word}` : word];
}

const BACK_TO_IDLE = 'Nothing to react to';

function buildStateMachine(reactions: ReactionRule[]) {
  const states: StageState[] = [
    {
      id: 'idle',
      label: 'Idle',
      instruction: 'Answer in your own words and your usual mood.',
      toneBias: 'natural',
    },
  ];
  const transitions: StageTransition[] = [];
  const lastResorts: StageTransition[] = [];
  let questionMark: StageTransition | undefined;

  reactions.forEach((rule, index) => {
    const label = clean(rule.label) || `Reaction ${index + 1}`;
    const words = triggerWords(rule.pattern);
    const isQuestion = rule.triggerType === 'question';

    const base = slugify(label) || `reaction-${index + 1}`;
    let id = base;
    for (let n = 2; states.some((state) => state.id === id); n += 1) id = `${base}-${n}`;

    const { feeling } = emotionWords(rule.emotion);
    const line = clean(rule.responseLine);
    states.push({
      id,
      label,
      instruction: `Reply in a ${feeling} way.${line ? ` For example: "${line}"` : ''}`,
      toneBias: withoutFullStop(rule.toneNote) || feeling,
      rigEmotion: rule.emotion,
      rigGesture: rule.gesture,
    });

    const goHere = (triggerKeywords: string[]) => ({ from: '*', to: id, triggerKeywords, reason: label });
    // Without keywords the state is still used: Stage Framework reads triggers from `rigProfile` first.
    if (words.length > 0) transitions.push(goHere(words.flatMap(toKeywords)));
    // Rig Forge sends any other message with a question mark to the first question reaction.
    if (isQuestion) questionMark ??= goHere(['?']);

    // Catches a message that is just "hi", once longer words such as "his" are ruled out.
    for (const word of words.filter(isShortWord)) {
      const longerWords = [...'abcdefghijklmnopqrstuvwxyz']
        .filter((letter) => letter !== word[1]) // "hiii" still counts as "hi"
        .map((letter) => ` ${word}${letter}`);
      lastResorts.push(
        { from: '*', to: 'idle', triggerKeywords: longerWords, reason: BACK_TO_IDLE },
        goHere([` ${word}`])
      );
    }
  });

  if (questionMark && !transitions.some((t) => t.triggerKeywords.includes('?'))) {
    transitions.push(questionMark);
  }
  transitions.push(...lastResorts);
  // Stage Framework keeps a character in its last state. The space matches every message, so a
  // reaction ends as soon as a message does not call for one, as it does in Rig Forge.
  if (reactions.length > 0) {
    transitions.push({ from: '*', to: 'idle', triggerKeywords: [' '], reason: BACK_TO_IDLE });
  }
  return { initialState: 'idle', states, transitions };
}

function buildTone(profile: AvatarProfile, voice: VoiceProfile): StagePackage['tone'] {
  const { traits, defaultEmotion, reactions } = profile.personality;
  const usual = emotionWords(defaultEmotion).feeling;
  const others = [...new Set(reactions.map((rule) => emotionWords(rule.emotion).feeling))].filter(
    (feeling) => feeling !== usual
  );
  return {
    verbosity: traits.energy >= 80 ? 'concise' : traits.energy < 50 ? 'expansive' : 'balanced',
    emotionalRange: `Mostly ${usual}${others.length > 0 ? `, sometimes ${others.join(' or ')}` : ''}`,
    responseStyle:
      traits.energy >= 75
        ? 'quick-improv'
        : traits.warmth >= 80
          ? 'warm-archivist'
          : traits.composure >= 85
            ? 'analytical'
            : 'editorial',
    speakingCadence: withoutFullStop(voice.description),
  };
}

function describe(profile: AvatarProfile) {
  const species = getEffectiveSpecies(profile);
  const title = clean(profile.role);
  return {
    species,
    name: clean(profile.name) || species.name,
    title: title.length >= 2 ? title : `${species.name} character`,
    look: clean(profile.visual.description) || species.tagline,
  };
}

/** The settings an export uses: what the user typed, or a draft where they typed nothing. */
export function resolveStageSettings(profile: AvatarProfile, voiceOverride?: Partial<VoiceProfile>) {
  const settings = profile.stage ?? {};
  const { species, name, title, look } = describe(profile);
  const voice = resolveVoiceProfile(species.id, profile.id, voiceOverride);
  const role: StageRole = settings.role === 'director' ? 'director' : 'friendbot';
  const { traits, reactions } = profile.personality;
  const manner = (Object.keys(TRAIT_WORDS) as Array<keyof PersonalityTraits>).map((trait) => {
    const level = [35, 65, 85].filter((limit) => traits[trait] >= limit).length;
    return TRAIT_WORDS[trait][level];
  });
  const sampleLine = clean(reactions.find((rule) => clean(rule.responseLine))?.responseLine);

  const draftPrompt = [
    role === 'director'
      ? `You are ${name} (${title}), the director of a shared stage. Keep the other characters on the user's goal, hand out clear next steps, and let them do most of the talking. Always speak as ${name}, in the first person.`
      : `You are ${name} (${title}), one of the characters on a shared stage. Always speak as ${name}, in the first person.`,
    `How you look: ${look}`,
    `How you are: ${manner.join(', ')}.`,
    `How you sound: ${voice.description}`,
    sampleLine ? `Something you might say: "${sampleLine}"` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const draftRules = [
    `Stay in character as ${name}.`,
    'Keep each reply short enough to say out loud.',
    'Say so when you do not know something instead of guessing.',
    role === 'director'
      ? 'Give one clear cue at a time.'
      : 'Leave room for the other characters to answer.',
  ].join('\n');

  return {
    role,
    systemPrompt: settings.systemPrompt ?? draftPrompt,
    constraints: settings.constraints ?? draftRules,
    voiceId: settings.voiceId || (voice.pitch < 0.95 ? 'am_michael' : 'af_heart'),
    voice,
  };
}

export function buildStagePackage(
  profile: AvatarProfile,
  options: { voiceOverride?: Partial<VoiceProfile>; avatarUrl?: string } = {}
): { stagePackage: StagePackage; notes: string[] } {
  const { species, name, title, look } = describe(profile);
  const { role, systemPrompt, constraints, voiceId, voice } = resolveStageSettings(
    profile,
    options.voiceOverride
  );
  const { traits, defaultEmotion, reactions } = profile.personality;
  const environment = profile.environment ?? getDefaultEnvironmentForSpecies(species.id, profile.id);
  const palette = getHabitatVisualPalette(environment);
  const biome = clean(environment.habitat.type).replace(/_/g, ' ') || 'home';
  const pitch = clamp(voice.pitch, PITCH_LIMITS);
  const speed = clamp(voice.speed, SPEED_LIMITS);
  const id = clean(profile.id).length >= 2 ? clean(profile.id) : `character-${slugify(name)}`;

  const notes = [
    ...(speed !== clamp(voice.speed, [0, 9])
      ? [`Voice speed changed from ${voice.speed} to ${speed}, the closest Stage Framework accepts.`]
      : []),
    ...(pitch !== clamp(voice.pitch, [0, 9])
      ? [`Voice pitch changed from ${voice.pitch} to ${pitch}, the closest Stage Framework accepts.`]
      : []),
  ];

  // The Stage answers already fill the fields below, so the character goes without them.
  const { stage: _stage, ...cleanProfile } = profile;
  const rigProfile: Omit<AvatarProfile, 'stage'> = {
    ...cleanProfile,
    environment: cleanProfile.environment ?? environment,
  };

  const stagePackage: StagePackage = {
    formatVersion: '1.0.0',
    id,
    name,
    title,
    role,
    summary: look,
    model: { ...STAGE_MODELS[role] },
    systemPrompt: systemPrompt.trim(),
    constraints: constraints
      .split('\n')
      .map((rule) => rule.replace(/^\s*[-*•]\s+/, '').trim())
      .filter(Boolean),
    tone: buildTone(profile, voice),
    voice: {
      engine: 'kokoro',
      kokoroEndpoint: 'http://127.0.0.1:8880/v1/audio/speech',
      voiceId,
      pitch,
      speed,
      inflection:
        traits.energy >= 80
          ? 'expressive'
          : traits.composure >= 85
            ? 'measured'
            : traits.warmth >= 80
              ? 'warm'
              : 'neutral',
    },
    appearance: {
      avatarUrl: options.avatarUrl ?? '',
      accentTone: nearestAccentTone(profile.visual.palette.accent),
      silhouette:
        species.bodyPlan === 'humanoid'
          ? 'portrait'
          : species.bodyPlan === 'geometric'
            ? 'automaton'
            : 'scout',
      idleMood: emotionWords(defaultEmotion).idleMood,
      habitat: {
        label: biome.charAt(0).toUpperCase() + biome.slice(1),
        backgroundCss: `linear-gradient(165deg, ${palette.bgTop} 0%, ${palette.bgMid} 55%, ${palette.bgBottom} 100%)`,
        accentHex: toHex6(palette.accentColor) ?? '#5fa8ff',
      },
      idleAnimation: 'breathing',
    },
    stateMachine: buildStateMachine(reactions),
    knowledgeBase: [
      {
        id: `${id}-about`,
        title: `About ${name}`,
        tags: ['character', 'yourself', 'look', 'looks', species.name.toLowerCase()],
        content: `${look} ${species.tagline}`.trim(),
      },
      {
        id: `${id}-home`,
        title: `Where ${name} lives`,
        tags: ['home', 'habitat', 'live', 'lives', 'place', biome],
        content: clean(environment.habitat.description) || `${name} lives in a ${biome}.`,
      },
    ],
    mcpTools: ['stage.read_context', 'rag.search_local'],
    rigProfile,
    updatedAt: new Date().toISOString(),
  };
  return { stagePackage, notes };
}

/**
 * Stage Framework's own import rules. Its rule for `rigProfile` is left out, because every Rig Forge
 * character has the parts it asks for.
 */
export function validateStagePackage(pkg: StagePackage): StageIssue[] {
  const issues: StageIssue[] = [];
  const check = (ok: boolean, field: string, message: string) => {
    if (!ok) issues.push({ field, message });
  };
  const text = (value: unknown, min = 1) => typeof value === 'string' && value.trim().length >= min;
  const within = (value: number, [min, max]: readonly [number, number]) => value >= min && value <= max;
  const allText = (list: unknown) => Array.isArray(list) && list.every((item) => typeof item === 'string');

  check(pkg.formatVersion === '1.0.0', 'formatVersion', 'The format version must be 1.0.0.');
  check(text(pkg.id, 2), 'id', 'The character ID needs at least 2 characters.');
  check(text(pkg.name), 'name', 'The character needs a name.');
  check(text(pkg.title, 2), 'title', 'The role text needs at least 2 characters.');
  check(text(pkg.systemPrompt, 12), 'systemPrompt', '"Who they are" needs at least 12 characters.');
  check(['director', 'friendbot'].includes(pkg.role), 'role', 'Choose a part on stage.');

  const { model, tone, voice, appearance, stateMachine } = pkg;
  check(['local-sim', 'llama.cpp'].includes(model.engine), 'model.engine', 'The model engine is not one Stage Framework has.');
  check(text(model.modelId), 'model.modelId', 'The model needs a name.');
  check(/^https?:\/\//.test(model.endpointUrl), 'model.endpointUrl', 'The model address must start with http:// or https://.');
  check(within(model.temperature, [0, 2]), 'model.temperature', 'The model temperature must be from 0 to 2.');
  check(model.contextSize >= 512, 'model.contextSize', 'The model context must be at least 512.');
  check(['concise', 'balanced', 'expansive'].includes(tone.verbosity), 'tone.verbosity', 'The reply length is not one Stage Framework has.');
  check(text(voice.voiceId), 'voice.voiceId', 'Choose a voice.');
  check(within(voice.pitch, PITCH_LIMITS), 'voice.pitch', 'The voice pitch must be from 0.5 to 2.');
  check(within(voice.speed, SPEED_LIMITS), 'voice.speed', 'The voice speed must be from 0.6 to 1.6.');
  check(ACCENT_TONES.includes(appearance.accentTone), 'appearance.accentTone', 'The accent colour is not one Stage Framework has.');

  const stateIds = stateMachine.states.map((state) => state.id);
  check(stateIds.includes(stateMachine.initialState), 'stateMachine.initialState', 'The starting state is missing.');
  check(new Set(stateIds).size === stateIds.length, 'stateMachine.states', 'Two reactions share the same ID.');
  stateMachine.transitions.forEach((transition, index) => {
    const field = `stateMachine.transitions[${index}]`;
    check(stateIds.includes(transition.to), `${field}.to`, `The reaction "${transition.to}" is missing.`);
    check(allText(transition.triggerKeywords), `${field}.triggerKeywords`, 'A reaction has no trigger words.');
  });
  pkg.knowledgeBase.forEach((entry, index) => {
    check(allText(entry.tags), `knowledgeBase[${index}].tags`, `The note "${entry.title}" has no tags.`);
  });
  check(allText(pkg.constraints), 'constraints', 'The rules must be a list of text.');
  check(allText(pkg.mcpTools), 'mcpTools', 'The tools must be a list of names.');
  return issues;
}
