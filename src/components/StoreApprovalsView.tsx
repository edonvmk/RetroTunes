import React from 'react';
import { ApprovalsQueue } from './uac/ApprovalsQueue';

interface StoreApprovalsViewProps {
  onCountChanged?: (count: number) => void;
}

export const StoreApprovalsView: React.FC<StoreApprovalsViewProps> = ({ onCountChanged }) => (
  <ApprovalsQueue variant="standalone" onCountChanged={onCountChanged} />
);
