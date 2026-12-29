import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import {
  SmartField,
  SmartFieldSchema,
  SmartOperator,
  SmartRule,
} from '../../types';
import { invokeRpc } from '../../bridge';
import { AquaButton, AquaSelect } from '../AquaPrimitives';
import { getDefaultValueForField, getOperatorLabel } from './smartPlaylistHelpers';

interface AutocompleteValueInputProps {
  field: SmartField;
  value: string | number;
  placeholder?: string;
  isNumber?: boolean;
  onChange: (nextVal: string) => void;
}

/**
 * Autocomplete input for Smart Playlist rule values.
 * Loads the complete A–Z genre list once for `genre` / `artist_scene_affinity` so every
 * parsed genre is browsable and filters instantaneously client-side without truncation;
 * non-genre columns use debounced server-side search bounded by SQL `LIMIT`.
 *
 * @calledBy RuleRow
 * @calls invokeRpc
 */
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
  const isFullListField = field === 'genre' || field === 'artist_scene_affinity';
  const rpcQuery = isFullListField ? '' : strVal;

  useEffect(() => {
    setOptions([]);
  }, [field]);

  useEffect(() => {
    let cancelled = false;
    const delayMs = isFullListField ? 0 : 90;
    const timer = setTimeout(async () => {
      try {
        const list = await invokeRpc<string[]>(
          'playlists:getDistinctFieldValues',
          field,
          rpcQuery
        );
        if (!cancelled && Array.isArray(list)) {
          setOptions(list);
        }
      } catch {
        // ignore autocomplete errors
      }
    }, delayMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [field, isFullListField, rpcQuery]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const trimmedLower = strVal.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      !trimmedLower
        ? options
        : options.filter((opt) => opt.toLowerCase().includes(trimmedLower)),
    [options, trimmedLower]
  );
  const visibleOptions = isFullListField ? filtered : filtered.slice(0, 120);

  return (
    <div ref={containerRef} style={{ position: 'relative', flex: 1, minWidth: 120 }}>
      <input
        type={isNumber ? 'number' : 'text'}
        className="aqua-input"
        style={{ width: '100%' }}
        value={strVal}
        placeholder={placeholder}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false);
        }}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
      />
      {open && visibleOptions.length > 0 && (
        <div
          role="listbox"
          style={{
            position: 'absolute',
            top: 'calc(100% + 2px)',
            left: 0,
            right: 0,
            maxHeight: 220,
            overflowY: 'auto',
            background: '#ffffff',
            border: '1px solid #94a3b8',
            borderRadius: 5,
            boxShadow: '0 6px 16px rgba(15, 23, 42, 0.18)',
            zIndex: 60,
          }}
        >
          {visibleOptions.map((item) => {
            const isSelected = item.toLowerCase() === trimmedLower;
            return (
              <div
                key={item}
                role="option"
                aria-selected={isSelected}
                title={item}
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
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  background: isSelected ? '#dbeafe' : 'transparent',
                }}
              >
                {item}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

function renderRuleValueControl(
  rule: SmartRule,
  spec: SmartFieldSchema,
  updateRule: (patch: Partial<SmartRule>) => void
) {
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
}

export interface RuleRowProps {
  rule: SmartRule;
  visibleFilterFields: SmartFieldSchema[];
  visibleSet: Set<string>;
  canRemove: boolean;
  getFieldSpec: (fieldName: string) => SmartFieldSchema;
  onUpdateRule: (patch: Partial<SmartRule>, effectiveOp: SmartOperator) => void;
  onRemoveRule: () => void;
}

export const RuleRow: React.FC<RuleRowProps> = ({
  rule,
  visibleFilterFields,
  visibleSet,
  canRemove,
  getFieldSpec,
  onUpdateRule,
  onRemoveRule,
}) => {
  const spec = getFieldSpec(rule.field);
  const validOperators = spec.operators.length > 0 ? spec.operators : (['is'] as SmartOperator[]);
  const currentOpValid = validOperators.includes(rule.operator);
  const effectiveOp = currentOpValid ? rule.operator : validOperators[0];

  // Include the rule's saved field even if user currently hid it in preferences
  const rowFieldOptions = visibleFilterFields.some((f) => f.name === rule.field)
    ? visibleFilterFields
    : [spec, ...visibleFilterFields];

  const updateRule = (patch: Partial<SmartRule>) => onUpdateRule(patch, effectiveOp);

  return (
    <div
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

      {canRemove && (
        <AquaButton
          size="sm"
          style={{ padding: '2px 6px' }}
          title="Remove rule"
          onClick={onRemoveRule}
        >
          <Trash2 size={12} />
        </AquaButton>
      )}
    </div>
  );
};
