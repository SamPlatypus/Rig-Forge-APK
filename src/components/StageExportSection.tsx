import { useEffect, useMemo, useState } from 'react';
import { Clapperboard, Download } from 'lucide-react';
import { saveFile } from '../engine/saveFile';
import {
  buildStagePackage,
  resolveStageSettings,
  STAGE_VOICE_GROUPS,
  stageFileName,
  validateStagePackage,
} from '../engine/stageExport';
import type { AvatarProfile, StageExportSettings, StageRole } from '../engine/types';
import type { VoiceProfile } from '../engine/voiceProfiles';
import { drawStagePortrait } from './stagePortrait';

interface StageExportSectionProps {
  profile: AvatarProfile;
  voiceOverride?: Partial<VoiceProfile>;
  onUpdateProfile: (next: AvatarProfile) => void;
}

const SELECT_CLASS =
  'w-full rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 py-1.5 text-xs text-[var(--text-primary)]';

/** "af_heart" becomes "Heart"; the group it is listed under covers the prefix. */
const voiceName = (id: string) => {
  const name = id.slice(id.indexOf('_') + 1);
  return name.charAt(0).toUpperCase() + name.slice(1);
};

function DraftedTextBox({
  id,
  label,
  rows,
  value,
  edited,
  onChange,
  onUseDraft,
}: {
  id: string;
  label: string;
  rows: number;
  value: string;
  edited: boolean;
  onChange: (value: string) => void;
  onUseDraft: () => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-[11px] font-medium text-[var(--text-secondary)]">
          {label}
        </label>
        {edited && (
          <button
            type="button"
            onClick={onUseDraft}
            className="px-2 py-1 rounded text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-elevated)] cursor-pointer"
          >
            Undo my changes
          </button>
        )}
      </div>
      <textarea
        id={id}
        rows={rows}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-2.5 text-xs leading-relaxed text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
      />
    </div>
  );
}

export function StageExportSection({
  profile,
  voiceOverride,
  onUpdateProfile,
}: StageExportSectionProps) {
  const [portrait, setPortrait] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const { role, systemPrompt, constraints, voiceId } = useMemo(
    () => resolveStageSettings(profile, voiceOverride),
    [profile, voiceOverride]
  );
  const { stagePackage, notes, issues } = useMemo(() => {
    const built = buildStagePackage(profile, { voiceOverride });
    return { ...built, issues: validateStagePackage(built.stagePackage) };
  }, [profile, voiceOverride]);

  // Only a change to how the character looks needs a new picture, not every edit to its text.
  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(async () => {
      const url = await drawStagePortrait(profile).catch(() => '');
      if (current) setPortrait(url);
    }, 250);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [profile.visual, profile.props, profile.personality.defaultEmotion]);

  const change = (settings: StageExportSettings) =>
    onUpdateProfile({ ...profile, stage: { ...profile.stage, ...settings } });

  const handleSave = async () => {
    setBusy(true);
    setError('');
    // A character without a picture still works on stage, so this never stops the save.
    const avatarUrl = await drawStagePortrait(profile).catch(() => '');
    if (!avatarUrl) setError('The picture could not be drawn, so the file does not have one.');
    const { stagePackage: finished } = buildStagePackage(profile, { voiceOverride, avatarUrl });
    await saveFile(
      new Blob([JSON.stringify(finished, null, 2)], { type: 'application/json' }),
      stageFileName(profile)
    );
    setBusy(false);
  };

  const isListedVoice = STAGE_VOICE_GROUPS.some((group) => group.ids.includes(voiceId));

  return (
    <section
      data-testid="stage-export"
      className="border-b border-[var(--border-subtle)] pb-5 flex flex-col gap-3"
    >
      <div>
        <div className="flex items-center gap-1.5">
          <Clapperboard className="w-3.5 h-3.5 text-[var(--accent)]" />
          <h2 className="text-xs font-semibold text-[var(--text-primary)]">
            Stage Framework Character
          </h2>
        </div>
        <p className="mt-1 text-xs text-[var(--text-secondary)] leading-relaxed">
          Saves a .rigforge.json file to import into Stage Framework. It is filled in from this
          character, and you can change anything below first.
        </p>
      </div>

      <div className="flex items-center gap-3">
        <div className="w-16 h-16 shrink-0 rounded-full overflow-hidden border border-[var(--border-strong)] bg-[var(--surface-canvas)]">
          {portrait && (
            <img src={portrait} alt={`Picture of ${stagePackage.name}`} className="w-full h-full" />
          )}
        </div>
        <div className="min-w-0">
          <div className="text-xs font-medium text-[var(--text-primary)] truncate">
            {stagePackage.name}
          </div>
          <div className="text-[11px] text-[var(--text-secondary)] truncate">
            {stagePackage.title}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
          Part on stage
          <select
            value={role}
            onChange={(e) => change({ role: e.target.value as StageRole })}
            className={SELECT_CLASS}
          >
            <option value="friendbot">Friendbot</option>
            <option value="director">Director</option>
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
          Voice
          <select
            value={voiceId}
            onChange={(e) => change({ voiceId: e.target.value })}
            className={SELECT_CLASS}
          >
            {!isListedVoice && <option value={voiceId}>{voiceId}</option>}
            {STAGE_VOICE_GROUPS.map((group) => (
              <optgroup key={group.label} label={group.label}>
                {group.ids.map((id) => (
                  <option key={id} value={id}>
                    {voiceName(id)}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
      </div>

      <DraftedTextBox
        id="stage-prompt"
        label="Who they are"
        rows={8}
        value={systemPrompt}
        edited={profile.stage?.systemPrompt !== undefined}
        onChange={(value) => change({ systemPrompt: value })}
        onUseDraft={() => change({ systemPrompt: undefined })}
      />
      <DraftedTextBox
        id="stage-rules"
        label="Rules, one per line"
        rows={5}
        value={constraints}
        edited={profile.stage?.constraints !== undefined}
        onChange={(value) => change({ constraints: value })}
        onUseDraft={() => change({ constraints: undefined })}
      />

      {notes.map((note) => (
        <p key={note} className="text-[11px] text-[var(--text-muted)] leading-relaxed">
          {note}
        </p>
      ))}
      {issues.map((issue) => (
        <p key={issue.field} className="text-[11px] text-[#ef8484]">
          {issue.message}
        </p>
      ))}
      {error && <p className="text-[11px] text-[#ef8484]">{error}</p>}

      <div>
        <button
          type="button"
          disabled={busy || issues.length > 0}
          onClick={handleSave}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-60 px-3.5 py-2 text-xs font-medium text-white transition-colors cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          {busy ? 'Saving…' : 'Save for Stage Framework'}
        </button>
      </div>
    </section>
  );
}
