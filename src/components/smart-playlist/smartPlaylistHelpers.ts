import { SmartFieldSchema, SmartOperator } from '../../types';

export type SortBuilderMode = 'rules' | 'seeded_random' | 'classic';

export const OPERATOR_LABELS: Record<SmartOperator, string> = {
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

export const DATE_OPERATOR_LABELS: Partial<Record<SmartOperator, string>> = {
  gt: 'is after',
  gte: 'is on or after',
  lt: 'is before',
  lte: 'is on or before',
  is_empty: 'never / empty',
  not_empty: 'is set',
};

export function getOperatorLabel(op: SmartOperator, spec: SmartFieldSchema): string {
  if (spec.dataType === 'date' && DATE_OPERATOR_LABELS[op]) {
    return DATE_OPERATOR_LABELS[op]!;
  }
  return OPERATOR_LABELS[op] || op;
}

export function generateRandomSeedString(length = 16): string {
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

export function getDefaultValueForField(spec: SmartFieldSchema): string | number {
  if (spec.uiHint === 'rating') return 4;
  if (spec.uiHint === 'scene') return 0.55;
  if (spec.dataType === 'boolean') return 1;
  if (spec.dataType === 'date') return 30;
  if (spec.dataType === 'integer' || spec.dataType === 'real') {
    return spec.name === 'year' ? 2000 : 1;
  }
  return '';
}
