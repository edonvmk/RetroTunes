import React from 'react';
import { ArrowDown, ArrowUp, Dices, Plus, Trash2 } from 'lucide-react';
import { SmartFieldSchema, SmartRuleGroup, SmartSortRule } from '../../types';
import { AquaButton, AquaGroupBox, AquaSelect } from '../AquaPrimitives';
import { generateRandomSeedString, SortBuilderMode } from './smartPlaylistHelpers';

export interface SortRuleBuilderProps {
  sortMode: SortBuilderMode;
  setSortMode: React.Dispatch<React.SetStateAction<SortBuilderMode>>;
  sortRulesList: SmartSortRule[];
  setSortRulesList: (nextRules: SmartSortRule[]) => void;
  visibleSortFields: SmartFieldSchema[];
  visibleSet: Set<string>;
  getFieldSpec: (fieldName: string) => SmartFieldSchema;
  handleMoveSortRule: (idx: number, delta: -1 | 1) => void;
  handleAddSortRule: () => void;
  maxSeedLength: number;
  seedStr: string;
  selectionMethod: string;
  setSelectionMethod: React.Dispatch<React.SetStateAction<string>>;
  setRulesGroup: React.Dispatch<React.SetStateAction<SmartRuleGroup>>;
}

export const SortRuleBuilder: React.FC<SortRuleBuilderProps> = ({
  sortMode,
  setSortMode,
  sortRulesList,
  setSortRulesList,
  visibleSortFields,
  visibleSet,
  getFieldSpec,
  handleMoveSortRule,
  handleAddSortRule,
  maxSeedLength,
  seedStr,
  selectionMethod,
  setSelectionMethod,
  setRulesGroup,
}) => {
  return (
    <AquaGroupBox style={{ marginBottom: 10 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
          marginBottom: 8,
        }}
      >
        <strong style={{ fontSize: 12 }}>Sort Order</strong>
        <div className="segmented-group">
          <button
            type="button"
            className={`segmented-btn ${sortMode === 'rules' ? 'active' : ''}`}
            onClick={() => {
              setSortMode('rules');
              if (sortRulesList.length === 0) {
                const defField =
                  visibleSortFields.find((f) => f.name === 'date_added')?.name ||
                  visibleSortFields[0]?.name ||
                  'date_added';
                setSortRulesList([{ field: defField, direction: 'desc' }]);
              } else {
                setRulesGroup((prev) => ({ ...prev, useSeededRandom: false }));
              }
            }}
          >
            Sort By Rules
          </button>
          <button
            type="button"
            className={`segmented-btn ${sortMode === 'seeded_random' ? 'active' : ''}`}
            onClick={() => {
              setSortMode('seeded_random');
              setRulesGroup((prev) => ({
                ...prev,
                useSeededRandom: true,
                randomSeed: prev.randomSeed || generateRandomSeedString(12),
              }));
            }}
          >
            Seeded Random
          </button>
          <button
            type="button"
            className={`segmented-btn ${sortMode === 'classic' ? 'active' : ''}`}
            onClick={() => {
              setSortMode('classic');
              setRulesGroup((prev) => ({ ...prev, useSeededRandom: false }));
            }}
          >
            Classic Presets
          </button>
        </div>
      </div>

      {sortMode === 'rules' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {sortRulesList.map((sr, idx) => {
            const spec = getFieldSpec(sr.field);
            const rowSortOptions = visibleSortFields.some((f) => f.name === sr.field)
              ? visibleSortFields
              : [spec, ...visibleSortFields];
            return (
              <div
                key={`${sr.field}-${idx}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  background: '#ffffff',
                  padding: '5px 8px',
                  borderRadius: 4,
                  border: '1px solid #cbd5e1',
                }}
              >
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: '#475569',
                    width: 62,
                  }}
                >
                  {idx === 0 ? 'Sort by:' : 'Then by:'}
                </span>

                <AquaSelect
                  compact
                  style={{ flex: 1, minWidth: 160 }}
                  value={sr.field}
                  onChange={(e) => {
                    const next = sortRulesList.map((item, i) =>
                      i === idx ? { ...item, field: e.target.value } : item
                    );
                    setSortRulesList(next);
                  }}
                >
                  {rowSortOptions.map((f) => (
                    <option key={f.name} value={f.name}>
                      {f.label} ({f.dataType})
                      {!visibleSet.has(f.name) ? ' — Hidden' : ''}
                    </option>
                  ))}
                </AquaSelect>

                <AquaSelect
                  compact
                  style={{ width: 140 }}
                  value={sr.direction}
                  onChange={(e) => {
                    const dir: 'asc' | 'desc' = e.target.value === 'desc' ? 'desc' : 'asc';
                    const next: SmartSortRule[] = sortRulesList.map((item, i) =>
                      i === idx ? { ...item, direction: dir } : item
                    );
                    setSortRulesList(next);
                  }}
                >
                  <option value="asc">Ascending (A–Z / 0–9)</option>
                  <option value="desc">Descending (Z–A / 9–0)</option>
                </AquaSelect>

                <AquaButton
                  size="sm"
                  style={{ padding: '2px 5px' }}
                  disabled={idx === 0}
                  title="Move sort rule up"
                  onClick={() => handleMoveSortRule(idx, -1)}
                >
                  <ArrowUp size={12} />
                </AquaButton>
                <AquaButton
                  size="sm"
                  style={{ padding: '2px 5px' }}
                  disabled={idx === sortRulesList.length - 1}
                  title="Move sort rule down"
                  onClick={() => handleMoveSortRule(idx, 1)}
                >
                  <ArrowDown size={12} />
                </AquaButton>
                <AquaButton
                  size="sm"
                  style={{ padding: '2px 5px' }}
                  disabled={sortRulesList.length <= 1}
                  title="Remove sort rule"
                  onClick={() =>
                    setSortRulesList(sortRulesList.filter((_, i) => i !== idx))
                  }
                >
                  <Trash2 size={12} />
                </AquaButton>
              </div>
            );
          })}

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginTop: 2,
            }}
          >
            <AquaButton size="sm" onClick={handleAddSortRule}>
              <Plus size={12} /> Add Sort Rule
            </AquaButton>
            <span style={{ fontSize: 10.5, color: '#64748b' }}>
              Typed &amp; natural sorting across any visible database field (configure fields in Preferences → General).
            </span>
          </div>
        </div>
      )}

      {sortMode === 'seeded_random' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <label style={{ fontSize: 11.5, fontWeight: 700, whiteSpace: 'nowrap' }}>
              Random Seed:
            </label>
            <input
              type="text"
              maxLength={maxSeedLength}
              className="aqua-input"
              style={{ flex: 1, fontFamily: 'var(--font-mono)' }}
              placeholder="Enter up to 64 characters (e.g. roadtrip-2026)..."
              value={seedStr}
              onChange={(e) =>
                setRulesGroup((prev) => ({
                  ...prev,
                  useSeededRandom: true,
                  randomSeed: e.target.value.slice(0, maxSeedLength),
                }))
              }
            />
            <span
              style={{
                fontSize: 10.5,
                color: '#64748b',
                fontFamily: 'var(--font-mono)',
                minWidth: 44,
                textAlign: 'right',
              }}
            >
              {seedStr.length}/{maxSeedLength}
            </span>
            <AquaButton
              size="sm"
              onClick={() =>
                setRulesGroup((prev) => ({
                  ...prev,
                  useSeededRandom: true,
                  randomSeed: generateRandomSeedString(16),
                }))
              }
            >
              <Dices size={12} /> New Seed
            </AquaButton>
          </div>
          <div style={{ fontSize: 11, color: '#475569' }}>
            Deterministic shuffle: identical seeds always reproduce the exact same track order across sessions and devices.
          </div>
        </div>
      )}

      {sortMode === 'classic' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 11.5, fontWeight: 600 }}>Classic Selection Order:</span>
          <AquaSelect
            compact
            style={{ flex: 1 }}
            value={selectionMethod === 'seeded_random' ? 'popularity_desc' : selectionMethod}
            onChange={(e) => setSelectionMethod(e.target.value)}
          >
            <option value="popularity_desc">most popular by artist (Rel. Score)</option>
            <option value="discovery_desc">highest Final Score (Discovery)</option>
            <option value="random">random (unseeded)</option>
            <option value="random_weighted">weighted random (prefer higher rated)</option>
            <option value="rating_desc">highest rating</option>
            <option value="most_played">most often played</option>
            <option value="least_played">least often played</option>
            <option value="least_recently_played">least recently played</option>
            <option value="most_recently_played">most recently played</option>
            <option value="deep_cuts">deep cuts</option>
            <option value="recently_added">most recently added</option>
            <option value="oldest_added">oldest added</option>
            <option value="year_desc">newest year</option>
            <option value="year_asc">oldest year</option>
            <option value="artist_asc">album / artist</option>
          </AquaSelect>
        </div>
      )}
    </AquaGroupBox>
  );
};
