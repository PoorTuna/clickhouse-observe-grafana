/** Horizontal / Vertical layout switch (Kibana's Presentation > layout). */
import React from 'react';
import { RadioButtonGroup } from '@grafana/ui';
import { MapDirection } from '../model';

export const LAYOUT_VERTICAL = 'vertical';
const OPTIONS = [
  { label: 'Horizontal', value: 'LR' as MapDirection },
  { label: 'Vertical', value: 'TB' as MapDirection },
];

export function LayoutToggle({ value, onChange }: { value: MapDirection; onChange: (v: MapDirection) => void }) {
  return <RadioButtonGroup aria-label="Map layout" options={OPTIONS} value={value} onChange={onChange} />;
}

/** Direction of the layout URL value: absent = horizontal. */
export function directionOf(param: string | undefined | null): MapDirection {
  return param === LAYOUT_VERTICAL ? 'TB' : 'LR';
}
