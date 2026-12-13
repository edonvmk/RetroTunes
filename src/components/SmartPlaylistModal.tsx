import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Dices,
  FolderPlus,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  PlaylistRow,
  RegenerateInterval,
  SmartField,
  SmartFieldSchema,
  SmartOperator,
  SmartPlaylistSchemaResponse,
  SmartRule,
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

interface SmartPlaylistModalProps {
  existing?: PlaylistRow | null;
  onClose: () => void;
  onSaved: (playlistId: number) => void;
}

type SortBuilderMode = 'rules' | 'seeded_random' | 'classic';

const OPERATOR_LABELS: Record<SmartOperator, string> = {
  contains: 'contains',
  not_contains: 'does not contain',
  is: 'is',
  is_not: 'is not',
  starts_with: 'begins with',
  ends_with: 'ends with',
  gt: 'is greater than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
  between: 'is in the range',
  in_last: 'is in the last',
  not_in_last: 'is not in the last',
  in_list: 'is one of (comma list)',
  not_in_list: 'is none of (comma list)',
  is_empty: 'is empty',
  not_empty: 'is not empty',
};

const DATE_OPERATOR_LABELS: Partial<Record<SmartOperator, string>> = {
  gt: 'is after',
  gte: 'is on or after',
  lt: 'is before',
  lte: 'is on or before',
  is_empty: 'never / empty',
  not_empty: 'is set',
};

const MAX_SEED_LEN_FALLBACK = 64;

function getOperatorLabel(op: SmartOperator, spec: SmartFieldSchema): string {
  if (spec.dataType === 'date' && DATE_OPERATOR_LABELS[op]) {
    return DATE_OPERATOR_LABELS[op]!;
  }
  return OPERATOR_LABELS[op] || op;
}

function generateRandomSeedString(length = 16): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const arr = new Uint8Array(length);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < length; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[arr[i] % alphabet.length];
  }
  return out;
}

function getDefaultValueForField(spec: SmartFieldSchema): string | number {
  if (spec.uiHint === 'rating') return 4;
  if (spec.uiHint === 'scene') return 0.55;
  if (spec.dataType === 'boolean') return 1;
  if (spec.dataType === 'date') return 30;
  if (spec.dataType === 'integer' || spec.dataType === 'real') {
    return spec.name === 'year' ? 2000 : 1;
  }
  return '';
}

interface AutocompleteValueInputProps {
  field: SmartField;
  value: string | number;
  placeholder?: string;
  isNumber?: boolean;
  onChange: (nextVal: string) => void;
}

const AutocompleteValueInput: React.FC<AutocompleteValueInputProps> = ({
  field,
  value,
  placeholder,
  isNumber,
  onChange,
}) => {
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<string[]>([]);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const strVal = String(value ?? '');

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const list = await invokeRpc<string[]>('playlists:getDistinctFieldValues', field, strVal);
        if (!cancelled && Array.isArray(list)) {
          setOptions(list);
        }
      } catch {
        // ignore autocomplete errors
      }
    }, 90);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [field, strVal]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const filtered = options.filter((opt) =>
    !strVal.trim() ? true : opt.toLowerCase().includes(strVal.trim().toLowerCase())
  );

  return (
    <div ref={containerRef} style={{ position: 'relative', flex: 1, minWidth: 120 }}>
      <input
        type={isNumber ? 'number' : 'text'}
        className="aqua-input"
        style={{ width: '100%' }}
        value={strVal}
        placeholder={placeholder}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
      />
      {open && filtered.length > 0 && (
        <div
          style={{
            position: 'absolute',
            top: 'calc(100% + 2px)',
            left: 0,
            right: 0,
            maxHeight: 190,
            overflowY: 'auto',
            background: '#ffffff',
            border: '1px solid #94a3b8',
            borderRadius: 5,
            boxShadow: '0 6px 16px rgba(15, 23, 42, 0.18)',
            zIndex: 60,
          }}
        >
          {filtered.slice(0, 80).map((item) => (
            <div
              key={item}
              onMouseDown={(e) => {
                e.preventDefault();
                onChange(item);
                setOpen(false);
              }}
              style={{
                padding: '4px 9px',
                fontSize: 11.5,
                cursor: 'pointer',
                color: '#1e293b',
                borderBottom: '1px solid #f1f5f9',
                background:
                  item.toLowerCase() === strVal.trim().toLowerCase() ? '#dbeafe' : 'transparent',
              }}
            >
              {item}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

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

  const renderRuleValueControl = (
    rule: SmartRule,
    spec: SmartFieldSchema,
    updateRule: (patch: Partial<SmartRule>) => void
  ) => {
    if (rule.operator === 'is_empty' || rule.operator === 'not_empty') {
      return <span style={{ flex: 1, fontSize: 11.5, color: '#64748b' }}>(no value needed)</span>;
    }

    if (spec.dataType === 'boolean') {
      return (
        <AquaSelect
          style={{ flex: 1, minWidth: 110 }}
          value={String(Number(rule.value ?? 1))}
          onChange={(e) => updateRule({ value: Number(e.target.value) })}
        >
          {spec.name === 'is_loved' ? (
            <>
              <option value="1">Loved</option>
              <option value="0">Neutral / Not Loved</option>
              <option value="-1">Disliked</option>
            </>
          ) : (
            <>
              <option value="1">Yes</option>
              <option value="0">No</option>
            </>
          )}
        </AquaSelect>
      );
    }

    if (spec.uiHint === 'rating') {
      const renderRatingSelect = (val: string | number, onChangeVal: (n: number) => void) => (
        <AquaSelect
          style={{ width: 135 }}
          value={String(Number(val ?? 4))}
          onChange={(e) => onChangeVal(Number(e.target.value))}
        >
          <option value="5">★★★★★</option>
          <option value="4">★★★★</option>
          <option value="3">★★★</option>
          <option value="2">★★</option>
          <option value="1">★</option>
          <option value="0">Unrated</option>
        </AquaSelect>
      );

      if (rule.operator === 'in_list' || rule.operator === 'not_in_list') {
        return (
          <input
            type="text"
            className="aqua-input"
            style={{ flex: 1, minWidth: 100 }}
            placeholder="e.g. 4, 5"
            value={String(rule.value ?? '')}
            onChange={(e) => updateRule({ value: e.target.value })}
          />
        );
      }

      return (
        <>
          {renderRatingSelect(rule.value, (n) => updateRule({ value: n }))}
          {rule.operator === 'between' && (
            <>
              <span>to</span>
              {renderRatingSelect(rule.valueTo ?? 5, (n) => updateRule({ valueTo: n }))}
            </>
          )}
        </>
      );
    }

    if (spec.uiHint === 'scene') {
      return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1 }}>
          <div style={{ flex: 1, minWidth: 110 }}>
            <AutocompleteValueInput
              field="artist_scene_affinity"
              value={rule.sceneGenre ?? 'emo'}
              placeholder="Subgenre (e.g. emo)"
              onChange={(val) => updateRule({ sceneGenre: val })}
            />
          </div>
          <input
            type="number"
            min={0}
            max={1}
            step={0.005}
            className="aqua-input"
            style={{ width: 78 }}
            value={rule.value}
            onChange={(e) => updateRule({ value: e.target.value })}
          />
          {rule.operator === 'between' && (
            <>
              <span>to</span>
              <input
                type="number"
                min={0}
                max={1}
                step={0.005}
                className="aqua-input"
                style={{ width: 78 }}
                value={rule.valueTo ?? 1}
                onChange={(e) => updateRule({ valueTo: e.target.value })}
              />
            </>
          )}
        </div>
      );
    }

    if (spec.dataType === 'date') {
      const isRelativeDays = rule.operator === 'in_last' || rule.operator === 'not_in_last';
      if (isRelativeDays) {
        return (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1 }}>
            <input
              type="number"
              min={1}
              className="aqua-input"
              style={{ width: 85 }}
              value={rule.value || 30}
              onChange={(e) => updateRule({ value: Number(e.target.value) })}
            />
            <span style={{ fontSize: 11.5, color: '#475569' }}>days</span>
          </div>
        );
      }
      return (
        <>
          <input
            type="date"
            className="aqua-input"
            style={{ flex: 1, minWidth: 125 }}
            value={String(rule.value || '2025-01-01')}
            onChange={(e) => updateRule({ value: e.target.value })}
          />
          {rule.operator === 'between' && (
            <>
              <span>to</span>
              <input
                type="date"
                className="aqua-input"
                style={{ width: 130 }}
                value={String(rule.valueTo || '2026-12-31')}
                onChange={(e) => updateRule({ valueTo: e.target.value })}
              />
            </>
          )}
        </>
      );
    }

    const isNumeric = spec.dataType === 'integer' || spec.dataType === 'real';
    const isListOp = rule.operator === 'in_list' || rule.operator === 'not_in_list';

    if (isListOp) {
      return (
        <input
          type="text"
          className="aqua-input"
          style={{ flex: 1, minWidth: 120 }}
          placeholder={`Comma-separated ${spec.label.toLowerCase()} values...`}
          value={String(rule.value ?? '')}
          onChange={(e) => updateRule({ value: e.target.value })}
        />
      );
    }

    return (
      <>
        {spec.hasSuggestions ? (
          <AutocompleteValueInput
            field={rule.field}
            value={rule.value}
            isNumber={isNumeric}
            placeholder={
              spec.dataType === 'text' ? `Type or choose ${spec.label.toLowerCase()}...` : undefined
            }
            onChange={(val) => updateRule({ value: val })}
          />
        ) : (
          <input
            type={isNumeric ? 'number' : 'text'}
            step={spec.dataType === 'real' ? 'any' : '1'}
            className="aqua-input"
            style={{ flex: 1, minWidth: 80 }}
            value={rule.value}
            onChange={(e) => updateRule({ value: e.target.value })}
          />
        )}

        {rule.operator === 'between' && (
          <>
            <span>to</span>
            <input
              type={isNumeric ? 'number' : 'text'}
              step={spec.dataType === 'real' ? 'any' : '1'}
              className="aqua-input"
              style={{ width: 85 }}
              value={rule.valueTo ?? ''}
              onChange={(e) => updateRule({ valueTo: e.target.value })}
            />
          </>
        )}

        {spec.unit && <span style={{ fontSize: 11, color: '#64748b' }}>{spec.unit}</span>}
      </>
    );
  };

  const renderGroup = (group: SmartRuleGroup, pathIndices: number[] = []) => {
    const defaultAddField =
      visibleFilterFields.find((f) => f.name === 'genre') || visibleFilterFields[0];

    return (
      <div
        key={pathIndices.join('-') || 'root'}
        className={pathIndices.length === 0 ? 'aqua-group-box' : undefined}
        style={
          pathIndices.length === 0
            ? { marginBottom: 10 }
            : {
                background: '#edf2f8',
                border: '1px solid #9aa7b8',
                borderRadius: 6,
                padding: 10,
                marginBottom: 8,
              }
        }
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 8,
            flexWrap: 'wrap',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontWeight: 700, fontSize: 12 }}>Match</span>
            <AquaSelect
              compact
              value={group.match}
              onChange={(e) => {
                const matchVal = e.target.value as 'ALL' | 'ANY';
                setRulesGroup((prev) =>
                  updateGroupNode(prev, pathIndices, (g) => ({ ...g, match: matchVal }))
                );
              }}
            >
              <option value="ALL">all</option>
              <option value="ANY">any</option>
            </AquaSelect>
            <span style={{ fontWeight: 700, fontSize: 12 }}>of the following rules:</span>
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <AquaButton
              size="sm"
              onClick={() => {
                const fSpec = defaultAddField;
                setRulesGroup((prev) =>
                  updateGroupNode(prev, pathIndices, (g) => ({
                    ...g,
                    conditions: [
                      ...g.conditions,
                      {
                        id: `r-${Date.now()}-${Math.random()}`,
                        type: 'rule',
                        field: fSpec?.name || 'genre',
                        operator: fSpec?.operators?.[0] || 'contains',
                        value: fSpec ? getDefaultValueForField(fSpec) : '',
                      },
                    ],
                  }))
                );
              }}
            >
              <Plus size={12} /> Add Rule
            </AquaButton>
            <AquaButton
              size="sm"
              onClick={() => {
                const ratingSpec =
                  visibleFilterFields.find((f) => f.name === 'local_star_rating') ||
                  visibleFilterFields[0];
                setRulesGroup((prev) =>
                  updateGroupNode(prev, pathIndices, (g) => ({
                    ...g,
                    conditions: [
                      ...g.conditions,
                      {
                        id: `g-${Date.now()}-${Math.random()}`,
                        type: 'group',
                        match: 'ANY',
                        conditions: [
                          {
                            id: `r-${Date.now()}`,
                            type: 'rule',
                            field: ratingSpec?.name || 'local_star_rating',
                            operator: ratingSpec?.operators?.includes('gte')
                              ? 'gte'
                              : ratingSpec?.operators?.[0] || 'gte',
                            value: ratingSpec ? getDefaultValueForField(ratingSpec) : 4,
                          },
                        ],
                      },
                    ],
                  }))
                );
              }}
            >
              <FolderPlus size={12} /> Add Group
            </AquaButton>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {group.conditions.map((cond, idx) => {
            if ('conditions' in cond) {
              return (
                <div key={cond.id || idx} style={{ paddingLeft: 14 }}>
                  {renderGroup(cond, [...pathIndices, idx])}
                </div>
              );
            }

            const rule = cond as SmartRule;
            const spec = getFieldSpec(rule.field);
            const validOperators = spec.operators.length > 0 ? spec.operators : (['is'] as SmartOperator[]);
            const currentOpValid = validOperators.includes(rule.operator);
            const effectiveOp = currentOpValid ? rule.operator : validOperators[0];

            // Include the rule's saved field even if user currently hid it in preferences
            const rowFieldOptions = visibleFilterFields.some((f) => f.name === rule.field)
              ? visibleFilterFields
              : [spec, ...visibleFilterFields];

            const updateRule = (patch: Partial<SmartRule>) => {
              setRulesGroup((prev) =>
                updateGroupNode(prev, pathIndices, (g) => {
                  const copy = [...g.conditions];
                  copy[idx] = { ...rule, operator: effectiveOp, ...patch };
                  return { ...g, conditions: copy };
                })
              );
            };

            return (
              <div
                key={rule.id || idx}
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
                <AquaSelect
                  compact
                  style={{ width: 185 }}
                  value={rule.field}
                  onChange={(e) => {
                    const nextField = e.target.value;
                    const nextSpec = getFieldSpec(nextField);
                    const nextOps = nextSpec.operators;
                    const keepOp = nextOps.includes(rule.operator);
                    const defaultOp = keepOp ? rule.operator : nextOps[0] || 'is';
                    const typeChanged =
                      nextSpec.dataType !== spec.dataType || nextSpec.uiHint !== spec.uiHint;
                    updateRule({
                      field: nextField,
                      operator: defaultOp,
                      value: typeChanged ? getDefaultValueForField(nextSpec) : rule.value,
                      sceneGenre:
                        nextSpec.uiHint === 'scene'
                          ? rule.sceneGenre || 'emo'
                          : rule.sceneGenre,
                    });
                  }}
                >
                  {rowFieldOptions.map((f) => (
                    <option key={f.name} value={f.name}>
                      {f.label}
                      {!visibleSet.has(f.name) ? ' (Hidden)' : ''}
                    </option>
                  ))}
                </AquaSelect>

                <AquaSelect
                  compact
                  style={{ width: 165 }}
                  value={effectiveOp}
                  onChange={(e) => {
                    const nextOp = e.target.value as SmartOperator;
                    const patch: Partial<SmartRule> = { operator: nextOp };
                    if (
                      spec.dataType === 'date' &&
                      (nextOp === 'in_last' || nextOp === 'not_in_last') &&
                      !Number.isFinite(Number(rule.value))
                    ) {
                      patch.value = 30;
                    } else if (
                      spec.dataType === 'date' &&
                      nextOp !== 'in_last' &&
                      nextOp !== 'not_in_last' &&
                      /^\d+$/.test(String(rule.value || ''))
                    ) {
                      patch.value = new Date().toISOString().slice(0, 10);
                    }
                    updateRule(patch);
                  }}
                >
                  {validOperators.map((op) => (
                    <option key={op} value={op}>
                      {getOperatorLabel(op, spec)}
                    </option>
                  ))}
                </AquaSelect>

                {renderRuleValueControl({ ...rule, operator: effectiveOp }, spec, updateRule)}

                {group.conditions.length > 1 && (
                  <AquaButton
                    size="sm"
                    style={{ padding: '2px 6px' }}
                    title="Remove rule"
                    onClick={() => {
                      setRulesGroup((prev) =>
                        updateGroupNode(prev, pathIndices, (g) => ({
                          ...g,
                          conditions: g.conditions.filter((_, i) => i !== idx),
                        }))
                      );
                    }}
                  >
                    <Trash2 size={12} />
                  </AquaButton>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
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

          {renderGroup(rulesGroup)}

          {/* Multi-Rule Sort By & Deterministic Seeded Random Sort */}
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
