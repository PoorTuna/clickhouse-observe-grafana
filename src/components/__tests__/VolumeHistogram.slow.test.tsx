import React from 'react';
import { render, screen } from '@testing-library/react';
import { dateTime } from '@grafana/data';
import { isRangeChange, VolumeHistogram } from '../VolumeHistogram';
import { VolumeDataPoint } from '../../types';

// R12-HIST: a slow refetch for a new range shows the new axis with no stale bars.

const T0 = Date.UTC(2026, 0, 5);
const H = 3_600_000;
const data: VolumeDataPoint[] = [
  { time: T0, levels: { info: 10 } },
  { time: T0 + H, levels: { info: 20 } },
];
const range = (from: number, to: number) => ({ from: dateTime(from), to: dateTime(to), raw: { from: '', to: '' } });

const chart = (timeRange: ReturnType<typeof range>, loading: boolean) => (
  <VolumeHistogram data={data} timeRange={timeRange} colorMode="single" bucketMs={H} loading={loading} />
);

describe('isRangeChange', () => {
  it('ignores a sliding relative range, detects a brush', () => {
    expect(isRangeChange(range(T0, T0 + 24 * H), range(T0 + 1000, T0 + 24 * H + 1000))).toBe(false);
    expect(isRangeChange(range(T0, T0 + 24 * H), range(T0 + 5 * H, T0 + 14 * H))).toBe(true);
  });
});

describe('VolumeHistogram while refetching a new range', () => {
  it('keeps bars on a same-span refresh', () => {
    const { rerender } = render(chart(range(T0, T0 + 2 * H), false));
    expect(screen.getAllByTestId('histogram-bar').length).toBe(2);
    rerender(chart(range(T0 + 1000, T0 + 2 * H + 1000), true));
    expect(screen.getAllByTestId('histogram-bar').length).toBe(2);
  });

  it('shows the new range axis and no old bars until new data arrives', () => {
    const { rerender } = render(chart(range(T0, T0 + 24 * H), false));
    expect(screen.getAllByTestId('histogram-bar').length).toBe(2);
    rerender(chart(range(T0 + 4 * H, T0 + 10 * H), true));
    expect(screen.queryAllByTestId('histogram-bar').length).toBe(0);
    expect(screen.getByTestId('histogram-x-axis')).toHaveAttribute('data-domain-from', String(T0 + 4 * H));
    expect(screen.getByTestId('histogram-x-axis')).toHaveAttribute('data-domain-to', String(T0 + 10 * H));
    expect(screen.getByTestId('histogram-refreshing')).toBeInTheDocument();
  });
});
