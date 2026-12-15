import React, { useEffect, useMemo, useState } from 'react';
import {
  Sparkles,
  X,
} from 'lucide-react';
import {
  PlaylistRow,
  RegenerateInterval,
  SmartField,
  SmartFieldSchema,
  SmartPlaylistSchemaResponse,
  SmartRuleGroup,
  SmartSortRule,
  TrackRow,
  UserSmartPlaylistFieldPrefs,
} from '../types';
import {
  getConfiguredRemoteServerUrl,
  invokeRemoteRpc,
  invokeRpc,
} from '../bridge';
import { AquaBanner, AquaButton, AquaGroupBox, AquaSelect } from './AquaPrimitives';
import { RuleGroup } from './smart-playlist/RuleGroup';
import { SortRuleBuilder } from './smart-playlist/SortRuleBuilder';
import { SortBuilderMode } from './smart-playlist/smartPlaylistHelpers';

interface SmartPlaylistModalProps {
  existing?: PlaylistRow | null;
  onClose: () => void;
  onSaved: (playlistId: number) => void;
}

const MAX_SEED_LEN_FALLBACK = 64;

/**
 * Late-2000s iTunes 9 Aqua Smart Playlist editor driven dynamically by SQLite `tracks`
 * schema introspection (`smartPlaylists:getSchema`), per-user visible field preferences,
 * chained multi-rule Sort By rules, and deterministic 64-character Seeded Random Sort.
 * @calledBy src/App.tsx
 * @calls invokeRpc, invokeRemoteRpc, AquaPrimitives
 */
export const SmartPlaylistModal: React.FC<SmartPlaylistModalProps> = ({
  existing,
  onClose,
  onSaved,
}) => {
  const parsedExistingRules = useMemo<SmartRuleGroup | null>(() => {
    if (!existing?.smart_rules_json) return null;
    try {
      return JSON.parse(existing.smart_rules_json) as SmartRuleGroup;
    } catch {
      return null;
    }
  }, [existing?.smart_rules_json]);

  const [name, setName] = useState(existing?.name || 'Smart Playlist');
  const [schemaFields, setSchemaFields] = useState<SmartFieldSchema[]>([]);
  const [visibleFieldNames, setVisibleFieldNames] = useState<string[]>([]);
  const [maxSeedLength, setMaxSeedLength] = useState<number>(MAX_SEED_LEN_FALLBACK);
  const [schemaLoading, setSchemaLoading] = useState<boolean>(true);
  const [schemaError, setSchemaError] = useState<string | null>(null);

  const [rulesGroup, setRulesGroup] = useState<SmartRuleGroup>(() => {
    if (parsedExistingRules) return parsedExistingRules;
    return {
      match: 'ALL',
      conditions: [
        {
          id: 'rule-1',
          type: 'rule',
          field: 'artist_relative_popularity_score',
          operator: 'gte',
          value: 65,
        },
      ],
      sortRules: [{ field: 'date_added', direction: 'desc' }],
      useSeededRandom: false,
      randomSeed: '',
    };
  });

  const [sortMode, setSortMode] = useState<SortBuilderMode>(() => {
    if (parsedExistingRules?.useSeededRandom || existing?.selection_method === 'seeded_random') {
      return 'seeded_random';
    }
    if (Array.isArray(parsedExistingRules?.sortRules) && parsedExistingRules!.sortRules.length > 0) {
      return 'rules';
    }
    if (existing) {
      return 'classic';
    }
    return 'rules';
  });

  const [limitEnabled, setLimitEnabled] = useState<boolean>(
    Boolean(existing?.limit_value || existing?.track_limit)
  );
  const [limitValue, setLimitValue] = useState<number>(
    existing?.limit_value || existing?.track_limit || 50
  );
  const [limitType, setLimitType] = useState<string>(existing?.limit_type || 'tracks');
  const [selectionMethod, setSelectionMethod] = useState<string>(
    existing?.selection_method || 'popularity_desc'
  );
  const [keepCached, setKeepCached] = useState<boolean>(Boolean(existing?.keep_cached));
  const [previewTracks, setPreviewTracks] = useState<TrackRow[]>([]);

  useEffect(() => {
    let cancelled = false;
    const loadSchemaAndPrefs = async () => {
      setSchemaLoading(true);
      setSchemaError(null);
      try {
        const schema = await invokeRpc<SmartPlaylistSchemaResponse>('smartPlaylists:getSchema');
        const hasRemote = Boolean(getConfiguredRemoteServerUrl() && window.rtunesElectron?.invoke);
        let prefs: UserSmartPlaylistFieldPrefs | null = null;
        if (hasRemote) {
          try {
            prefs = await invokeRemoteRpc<UserSmartPlaylistFieldPrefs>(
              'smartPlaylists:getUserFieldPrefs'
            );
          } catch {
            prefs = null;
          }
        }
        if (!prefs) {
          try {
            prefs = await invokeRpc<UserSmartPlaylistFieldPrefs>('smartPlaylists:getUserFieldPrefs');
          } catch {
            prefs = null;
          }
        }

        if (cancelled) return;
        const fields = Array.isArray(schema?.fields) ? schema.fields : [];
        const visible =
          Array.isArray(prefs?.visibleFields) && prefs!.visibleFields.length > 0
            ? prefs!.visibleFields
            : Array.isArray(schema?.defaultVisibleFields) && schema.defaultVisibleFields.length > 0
            ? schema.defaultVisibleFields
            : fields.map((f) => f.name);

        setSchemaFields(fields);
        setVisibleFieldNames(visible);
        if (schema?.maxRandomSeedLength && schema.maxRandomSeedLength > 0) {
          setMaxSeedLength(schema.maxRandomSeedLength);
        }
      } catch (err) {
        if (!cancelled) {
          setSchemaError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) setSchemaLoading(false);
      }
    };
    void loadSchemaAndPrefs();
    return () => {
      cancelled = true;
    };
  }, []);

  const schemaMap = useMemo(
    () => new Map(schemaFields.map((f) => [f.name, f])),
    [schemaFields]
  );

  const visibleSet = useMemo(() => new Set(visibleFieldNames), [visibleFieldNames]);

  const visibleFilterFields = useMemo(() => {
    const filtered = schemaFields.filter((f) => f.filterable && visibleSet.has(f.name));
    return filtered.length > 0 ? filtered : schemaFields.filter((f) => f.filterable);
  }, [schemaFields, visibleSet]);

  const visibleSortFields = useMemo(() => {
    const filtered = schemaFields.filter((f) => f.sortable && visibleSet.has(f.name));
    return filtered.length > 0 ? filtered : schemaFields.filter((f) => f.sortable);
  }, [schemaFields, visibleSet]);

  const getFieldSpec = (field: SmartField): SmartFieldSchema => {
    const found = schemaMap.get(field);
    if (found) return found;
    if (visibleFilterFields[0]) return visibleFilterFields[0];
    return {
      name: field || 'title',
      label: field || 'Name',
      sqliteType: 'TEXT',
      dataType: 'text',
      operators: ['contains', 'is', 'is_not'],
      filterable: true,
      sortable: true,
      defaultVisible: true,
    };
  };

  const buildEffectiveRulesGroup = (): SmartRuleGroup => {
    const base: SmartRuleGroup = { ...rulesGroup };
    if (sortMode === 'seeded_random') {
      base.useSeededRandom = true;
      base.randomSeed = (rulesGroup.randomSeed || '').slice(0, maxSeedLength);
      base.sortRules = [];
    } else if (sortMode === 'rules') {
      base.useSeededRandom = false;
      const validSort = Array.isArray(rulesGroup.sortRules) ? rulesGroup.sortRules : [];
      base.sortRules = validSort;
    } else {
      base.useSeededRandom = false;
      base.sortRules = [];
    }
    return base;
  };

  const effectiveSelectionMethod =
    sortMode === 'seeded_random' ? 'seeded_random' : selectionMethod;

  useEffect(() => {
    if (schemaLoading) return;
    const timer = setTimeout(async () => {
      try {
        const effectiveRules = buildEffectiveRulesGroup();
        const res = await invokeRpc<{ tracks: TrackRow[]; compiledSql: string }>(
          'playlists:previewSmart',
          effectiveRules,
          limitType,
          limitEnabled ? limitValue : null,
          effectiveSelectionMethod
        );
        setPreviewTracks(Array.isArray(res?.tracks) ? res.tracks : []);
      } catch {
        // ignore transient preview errors
      }
    }, 140);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rulesGroup, sortMode, limitEnabled, limitValue, limitType, selectionMethod, schemaLoading]);

  const updateGroupNode = (
    root: SmartRuleGroup,
    pathIndices: number[],
    updater: (group: SmartRuleGroup) => SmartRuleGroup
  ): SmartRuleGroup => {
    if (pathIndices.length === 0) {
      return updater(root);
    }
    const [head, ...rest] = pathIndices;
    const nextConditions = [...root.conditions];
    const target = nextConditions[head];
    if (target && 'conditions' in target) {
      nextConditions[head] = updateGroupNode(target, rest, updater);
    }
    return { ...root, conditions: nextConditions };
  };

  const sortRulesList: SmartSortRule[] = Array.isArray(rulesGroup.sortRules)
    ? rulesGroup.sortRules
    : [];

  const setSortRulesList = (nextRules: SmartSortRule[]) => {
    setRulesGroup((prev) => ({
      ...prev,
      sortRules: nextRules,
      useSeededRandom: false,
    }));
  };

  const handleAddSortRule = () => {
    const used = new Set(sortRulesList.map((r) => r.field));
    const nextCandidate =
      visibleSortFields.find((f) => !used.has(f.name)) || visibleSortFields[0];
    const fieldName = nextCandidate?.name || 'date_added';
    const defaultDir: 'asc' | 'desc' =
      nextCandidate?.dataType === 'date' ||
      nextCandidate?.dataType === 'integer' ||
      nextCandidate?.dataType === 'real'
        ? 'desc'
        : 'asc';
    setSortRulesList([...sortRulesList, { field: fieldName, direction: defaultDir }]);
  };

  const handleMoveSortRule = (index: number, delta: -1 | 1) => {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= sortRulesList.length) return;
    const copy = [...sortRulesList];
    const [item] = copy.splice(index, 1);
    copy.splice(targetIdx, 0, item);
    setSortRulesList(copy);
  };

  const handleSave = async () => {
    if (!name.trim()) return;
    const effectiveRules = buildEffectiveRulesGroup();
    const savedId = await invokeRpc<number>('playlists:save', {
      id: existing?.id,
      name: name.trim(),
      isSmart: true,
      smartRules: effectiveRules,
      limitType,
      limitValue: limitEnabled ? limitValue : null,
      selectionMethod: effectiveSelectionMethod,
      keepCached,
    });
    onSaved(savedId);
  };

  const seedStr = (rulesGroup.randomSeed || '').slice(0, maxSeedLength);

  return (
    <div className="aqua-modal-backdrop" onClick={onClose}>
      <div
        className="aqua-window"
        style={{ width: 820, maxWidth: '95vw' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="aqua-window-titlebar">
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Sparkles size={14} color="#3b6ea5" /> Smart Playlist
          </span>
          <AquaButton size="sm" onClick={onClose} style={{ padding: '1px 6px' }} aria-label="Close">
            <X size={13} />
          </AquaButton>
        </div>

        <div className="aqua-window-body" style={{ maxHeight: '76vh', overflowY: 'auto' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
            <label style={{ fontWeight: 700, width: 112, fontSize: 12 }}>Playlist Name:</label>
            <input
              className="aqua-input"
              style={{ flex: 1 }}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          {schemaError && (
            <AquaBanner tone="warn" style={{ marginBottom: 10 }}>
              Could not load dynamic track schema ({schemaError}). Showing fallback options.
            </AquaBanner>
          )}

          <RuleGroup
            group={rulesGroup}
            visibleFilterFields={visibleFilterFields}
            visibleSet={visibleSet}
            getFieldSpec={getFieldSpec}
            updateGroupNode={updateGroupNode}
            setRulesGroup={setRulesGroup}
          />

          {/* Multi-Rule Sort By & Deterministic Seeded Random Sort */}
          <SortRuleBuilder
            sortMode={sortMode}
            setSortMode={setSortMode}
            sortRulesList={sortRulesList}
            setSortRulesList={setSortRulesList}
            visibleSortFields={visibleSortFields}
            visibleSet={visibleSet}
            getFieldSpec={getFieldSpec}
            handleMoveSortRule={handleMoveSortRule}
            handleAddSortRule={handleAddSortRule}
            maxSeedLength={maxSeedLength}
            seedStr={seedStr}
            selectionMethod={selectionMethod}
            setSelectionMethod={setSelectionMethod}
            setRulesGroup={setRulesGroup}
          />

          {/* Limits, Diversity & Offline Caching */}
          <AquaGroupBox>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
                marginBottom: 10,
              }}
            >
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={limitEnabled}
                  onChange={(e) => setLimitEnabled(e.target.checked)}
                />
                Limit to
              </label>
              <input
                type="number"
                className="aqua-input"
                style={{ width: 75 }}
                disabled={!limitEnabled}
                value={limitValue}
                onChange={(e) => setLimitValue(Number(e.target.value))}
              />
              <AquaSelect
                compact
                disabled={!limitEnabled}
                value={limitType}
                onChange={(e) => setLimitType(e.target.value)}
              >
                <option value="tracks">items</option>
                <option value="size_mb">MB</option>
                <option value="size_gb">GB</option>
                <option value="duration_mins">minutes</option>
                <option value="duration_hours">hours</option>
              </AquaSelect>
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                flexWrap: 'wrap',
                paddingTop: 8,
                paddingBottom: 8,
                borderTop: '1px solid #cbd5e1',
                borderBottom: '1px solid #cbd5e1',
                marginBottom: 8,
                fontSize: 12,
              }}
            >
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600 }}>
                Max per Artist:
                <input
                  type="number"
                  min={0}
                  placeholder="Any"
                  className="aqua-input"
                  style={{ width: 60 }}
                  value={rulesGroup.maxPerArtist ?? ''}
                  onChange={(e) => {
                    const v = e.target.value === '' ? null : Math.max(0, Number(e.target.value));
                    setRulesGroup((prev) => ({ ...prev, maxPerArtist: v || null }));
                  }}
                />
              </label>

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600 }}>
                Max per Album:
                <input
                  type="number"
                  min={0}
                  placeholder="Any"
                  className="aqua-input"
                  style={{ width: 60 }}
                  value={rulesGroup.maxPerAlbum ?? ''}
                  onChange={(e) => {
                    const v = e.target.value === '' ? null : Math.max(0, Number(e.target.value));
                    setRulesGroup((prev) => ({ ...prev, maxPerAlbum: v || null }));
                  }}
                />
              </label>

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={Boolean(rulesGroup.avoidBackToBackArtist)}
                  onChange={(e) =>
                    setRulesGroup((prev) => ({ ...prev, avoidBackToBackArtist: e.target.checked }))
                  }
                />
                No back-to-back artist
              </label>

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600 }}>
                Refresh:
                <AquaSelect
                  compact
                  value={rulesGroup.regenerateInterval || 'live'}
                  onChange={(e) =>
                    setRulesGroup((prev) => ({
                      ...prev,
                      regenerateInterval: e.target.value as RegenerateInterval,
                    }))
                  }
                >
                  <option value="live">Live (Every Open)</option>
                  <option value="minutely">Every Minute</option>
                  <option value="hourly">Hourly</option>
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                  <option value="yearly">Yearly</option>
                  <option value="manual">Manual Only</option>
                </AquaSelect>
              </label>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 600, fontSize: 12, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={keepCached}
                onChange={(e) => setKeepCached(e.target.checked)}
              />
              Keep downloaded for offline playback
            </label>
          </AquaGroupBox>

          <div
            style={{
              marginTop: 8,
              fontSize: 11.5,
              color: '#475569',
              fontWeight: 600,
              textAlign: 'right',
            }}
          >
            {schemaLoading ? 'Loading schema...' : `${previewTracks.length.toLocaleString()} matching songs`}
          </div>
        </div>

        <div className="aqua-window-footer" style={{ justifyContent: 'flex-end' }}>
          <AquaButton onClick={onClose}>Cancel</AquaButton>
          <AquaButton variant="primary" onClick={handleSave}>
            OK
          </AquaButton>
        </div>
      </div>
    </div>
  );
};
