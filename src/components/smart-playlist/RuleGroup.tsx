import React from 'react';
import { FolderPlus, Plus } from 'lucide-react';
import {
  SmartFieldSchema,
  SmartOperator,
  SmartRule,
  SmartRuleGroup,
} from '../../types';
import { AquaButton, AquaSelect } from '../AquaPrimitives';
import { RuleRow } from './RuleRow';
import { getDefaultValueForField } from './smartPlaylistHelpers';

export interface RuleGroupProps {
  group: SmartRuleGroup;
  pathIndices?: number[];
  visibleFilterFields: SmartFieldSchema[];
  visibleSet: Set<string>;
  getFieldSpec: (fieldName: string) => SmartFieldSchema;
  updateGroupNode: (
    root: SmartRuleGroup,
    pathIndices: number[],
    updater: (group: SmartRuleGroup) => SmartRuleGroup
  ) => SmartRuleGroup;
  setRulesGroup: React.Dispatch<React.SetStateAction<SmartRuleGroup>>;
}

export const RuleGroup: React.FC<RuleGroupProps> = ({
  group,
  pathIndices = [],
  visibleFilterFields,
  visibleSet,
  getFieldSpec,
  updateGroupNode,
  setRulesGroup,
}) => {
  const defaultAddField =
    visibleFilterFields.find((f) => f.name === 'genre') || visibleFilterFields[0];

  return (
    <div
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
                <RuleGroup
                  group={cond}
                  pathIndices={[...pathIndices, idx]}
                  visibleFilterFields={visibleFilterFields}
                  visibleSet={visibleSet}
                  getFieldSpec={getFieldSpec}
                  updateGroupNode={updateGroupNode}
                  setRulesGroup={setRulesGroup}
                />
              </div>
            );
          }

          const rule = cond as SmartRule;
          return (
            <RuleRow
              key={rule.id || idx}
              rule={rule}
              visibleFilterFields={visibleFilterFields}
              visibleSet={visibleSet}
              canRemove={group.conditions.length > 1}
              getFieldSpec={getFieldSpec}
              onUpdateRule={(patch: Partial<SmartRule>, effectiveOp: SmartOperator) => {
                setRulesGroup((prev) =>
                  updateGroupNode(prev, pathIndices, (g) => {
                    const copy = [...g.conditions];
                    copy[idx] = { ...rule, operator: effectiveOp, ...patch };
                    return { ...g, conditions: copy };
                  })
                );
              }}
              onRemoveRule={() => {
                setRulesGroup((prev) =>
                  updateGroupNode(prev, pathIndices, (g) => ({
                    ...g,
                    conditions: g.conditions.filter((_, i) => i !== idx),
                  }))
                );
              }}
            />
          );
        })}
      </div>
    </div>
  );
};
