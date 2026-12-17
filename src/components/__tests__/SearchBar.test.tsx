/**
 * SearchBar's Map-key dot-drilldown: accepting a Map container field inserts a trailing dot, the
 * dropdown then shows a loading row while sql/keys.ts's loadColumnKeys resolves, and the fetched
 * keys land as selectable suggestions with the full "column.key" prefix on accept. Also covers the
 * error row for a failed key fetch.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { SearchBar } from '../SearchBar';
import { FieldsContext } from '../FieldsContext';
import { FieldModel } from '../../sql/fieldModel';
import { KeysResult } from '../../sql/keys';

const mapContainer: FieldModel = {
  id: 'col:LogAttributes',
  name: 'LogAttributes',
  displayName: 'LogAttributes',
  sqlExpr: 'LogAttributes',
  type: 'map',
  source: 'column',
};

function renderBar(loadMapKeys: (col: string) => Promise<KeysResult>, initial = '') {
  const onChange = jest.fn();
  render(
    <FieldsContext.Provider value={{ fields: [mapContainer], loading: false, error: null, refresh: () => {} }}>
      <SearchBar
        value={initial}
        onChange={onChange}
        onSearch={() => {}}
        loadValues={async () => []}
        loadMapKeys={loadMapKeys}
      />
    </FieldsContext.Provider>
  );
  return { onChange, input: screen.getByPlaceholderText(/filter logs with kql/i) as HTMLInputElement };
}

/** fireEvent.change alone doesn't reliably move jsdom's selectionStart to the new value's end on
 *  every version, so this sets it explicitly before firing — SearchBar reads
 *  e.target.selectionStart to know the cursor position (see computeSuggestions' callers). */
function typeAtEnd(input: HTMLInputElement, value: string) {
  fireEvent.change(input, { target: { value, selectionStart: value.length } });
}

describe('SearchBar — Map dot-drilldown', () => {
  it('accepting the Map container suggestion inserts a trailing dot and shows a loading row', async () => {
    let resolveKeys: (r: KeysResult) => void = () => {};
    const loadMapKeys = jest.fn(() => new Promise<KeysResult>((resolve) => { resolveKeys = resolve; }));
    const { input } = renderBar(loadMapKeys);

    fireEvent.focus(input);
    typeAtEnd(input, 'LogA');
    await waitFor(() => expect(screen.getByText('LogAttributes.')).toBeInTheDocument());

    fireEvent.mouseDown(screen.getByText('LogAttributes.'));

    await waitFor(() => expect(input.value).toBe('LogAttributes.'));
    await waitFor(() => expect(screen.getByText(/listing keys/i)).toBeInTheDocument());
    expect(loadMapKeys).toHaveBeenCalledWith('LogAttributes');

    // Resolve and let the follow-up state updates flush, so the test doesn't leave a dangling
    // promise whose eventual setState lands outside any act() (and outside this test's lifetime).
    await act(async () => {
      resolveKeys({ keys: [], total: 0 });
      await Promise.resolve();
    });
  });

  it('once keys resolve, they render as selectable suggestions and accepting one inserts the full prefixed name', async () => {
    const loadMapKeys = jest.fn(async (): Promise<KeysResult> => ({
      keys: [{ key: 'http.method' }, { key: 'http.status_code' }],
      total: 42,
    }));
    const { input, onChange } = renderBar(loadMapKeys, 'LogAttributes.');

    fireEvent.focus(input);
    await waitFor(() => expect(screen.getByText('LogAttributes.http.method')).toBeInTheDocument());
    expect(screen.getByText('LogAttributes.http.status_code')).toBeInTheDocument();
    expect(screen.getByText(/from 42 sampled records/i)).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByText('LogAttributes.http.method'));
    await waitFor(() => expect(input.value).toBe('LogAttributes.http.method '));

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('LogAttributes.http.method ');
  });

  it('a failed key fetch shows an error row instead of getting stuck loading', async () => {
    const loadMapKeys = jest.fn(async (): Promise<KeysResult> => {
      throw new Error('mapKeys query failed: boom');
    });
    const { input } = renderBar(loadMapKeys, 'LogAttributes.');

    fireEvent.focus(input);
    await waitFor(() => expect(screen.getByText(/mapKeys query failed: boom/i)).toBeInTheDocument());
  });

  it('typing after the dot filters the already-fetched key list without a second fetch', async () => {
    const loadMapKeys = jest.fn(async (): Promise<KeysResult> => ({
      keys: [{ key: 'http.method' }, { key: 'http.status_code' }],
      total: 10,
    }));
    const { input } = renderBar(loadMapKeys, 'LogAttributes.');

    fireEvent.focus(input);
    await waitFor(() => expect(screen.getByText('LogAttributes.http.method')).toBeInTheDocument());
    expect(loadMapKeys).toHaveBeenCalledTimes(1);

    typeAtEnd(input, 'LogAttributes.stat');
    await waitFor(() => expect(screen.getByText('LogAttributes.http.status_code')).toBeInTheDocument());
    expect(screen.queryByText('LogAttributes.http.method')).not.toBeInTheDocument();
    expect(loadMapKeys).toHaveBeenCalledTimes(1); // still just the one fetch
  });
});

describe('SearchBar — closing on submit (round 3 #20)', () => {
  const level: FieldModel = {
    id: 'col:SeverityText',
    name: 'SeverityText',
    displayName: 'SeverityText',
    sqlExpr: 'SeverityText',
    type: 'string',
    source: 'column',
  };

  it('Enter closes the suggestions and a value fetch still in flight does not reopen them', async () => {
    jest.useFakeTimers();
    try {
      const onSearch = jest.fn();
      const loadValues = jest.fn(async () => [{ value: 'error', count: 23 }]);
      render(
        <FieldsContext.Provider value={{ fields: [level], loading: false, error: null, refresh: () => {} }}>
          <SearchBar
            value=""
            onChange={() => {}}
            onSearch={onSearch}
            loadValues={loadValues as never}
            loadMapKeys={async () => ({ keys: [], total: 0 })}
          />
        </FieldsContext.Provider>
      );
      const input = screen.getByPlaceholderText(/filter logs with kql/i) as HTMLInputElement;
      fireEvent.focus(input);
      typeAtEnd(input, 'SeverityText:error');
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(onSearch).toHaveBeenCalled();
      // The debounced value fetch would have fired 250 ms after the last keystroke.
      await act(async () => {
        jest.advanceTimersByTime(500);
        await Promise.resolve();
      });
      expect(loadValues).not.toHaveBeenCalled();
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('SearchBar — bracket and quote pairing (round 12 #1)', () => {
  /** Places the caret (or a selection), then presses `key` the way a user would. */
  function press(input: HTMLInputElement, key: string, start: number, end = start) {
    input.focus();
    input.setSelectionRange(start, end);
    fireEvent.keyDown(input, { key });
  }

  it.each([
    ['(', '()'],
    ['[', '[]'],
    ['{', '{}'],
    ['"', '""'],
  ])('typing %s inserts the pair', async (key, expected) => {
    const { input } = renderBar(async () => ({ keys: [], total: 0 }));
    press(input, key, 0);
    await waitFor(() => expect(input.value).toBe(expected));
  });

  it('wraps a selection', async () => {
    const { input } = renderBar(async () => ({ keys: [], total: 0 }), 'a or b');
    press(input, '(', 0, 6);
    await waitFor(() => expect(input.value).toBe('(a or b)'));
  });

  it('typing the closer before an identical closer steps over it', async () => {
    const { input } = renderBar(async () => ({ keys: [], total: 0 }), 'x:(a)');
    press(input, ')', 4);
    await waitFor(() => expect(input.selectionStart).toBe(5));
    expect(input.value).toBe('x:(a)');
  });

  it('a closing quote steps over the auto-paired one', async () => {
    const { input } = renderBar(async () => ({ keys: [], total: 0 }), 'x:"ab"');
    press(input, '"', 5);
    await waitFor(() => expect(input.selectionStart).toBe(6));
    expect(input.value).toBe('x:"ab"');
  });

  it('Backspace inside an empty pair removes both', async () => {
    const { input } = renderBar(async () => ({ keys: [], total: 0 }), 'x:()');
    press(input, 'Backspace', 3);
    await waitFor(() => expect(input.value).toBe('x:'));
  });

  it('a bracket pairs before a word (Kibana), a quote does not pair before a word or inside one', async () => {
    const { input } = renderBar(async () => ({ keys: [], total: 0 }), 'abc');
    press(input, '"', 0);
    press(input, '"', 2);
    expect(input.value).toBe('abc');
    press(input, '(', 0);
    await waitFor(() => expect(input.value).toBe('()abc'));
  });
});

describe('SearchBar — keyboard and history (Kibana 9.5.6 parity)', () => {
  const a: FieldModel = { id: 'col:Alpha', name: 'Alpha', displayName: 'Alpha', sqlExpr: 'Alpha', type: 'string', source: 'column' };
  const b: FieldModel = { id: 'col:Beta', name: 'Beta', displayName: 'Beta', sqlExpr: 'Beta', type: 'string', source: 'column' };
  function mount(initial = '') {
    const onSearch = jest.fn();
    render(
      <FieldsContext.Provider value={{ fields: [a, b], loading: false, error: null, refresh: () => {} }}>
        <SearchBar value={initial} onChange={() => {}} onSearch={onSearch} loadValues={async () => []} loadMapKeys={async () => ({ keys: [], total: 0 })} />
      </FieldsContext.Provider>
    );
    const input = screen.getByPlaceholderText(/filter logs with kql/i) as HTMLInputElement;
    fireEvent.focus(input);
    return { input, onSearch };
  }
  const selected = () => screen.getAllByRole('option').findIndex((o) => o.getAttribute('aria-selected') === 'true');

  beforeEach(() => window.localStorage.clear());

  it('ArrowDown wraps from the last row to the first, ArrowUp from the first to the last', async () => {
    const { input } = mount();
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(selected()).toBe(1);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(selected()).toBe(0);
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(selected()).toBe(1);
  });

  it('ArrowUp with nothing highlighted is left to the input (caret move)', async () => {
    const { input } = mount();
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
    expect(fireEvent.keyDown(input, { key: 'ArrowUp' })).toBe(true);
    expect(selected()).toBe(-1);
  });

  it('ArrowDown on a closed list does not reopen it', async () => {
    const { input } = mount();
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('Tab does not accept the highlighted row: it closes the list and keeps the text', async () => {
    const { input } = mount();
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(fireEvent.keyDown(input, { key: 'Tab' })).toBe(true);
    expect(input.value).toBe('');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('submitted queries come back as recent searches after the suggestions; accepting one fills the bar without running it', async () => {
    const first = mount();
    typeAtEnd(first.input, 'Alpha:x');
    fireEvent.keyDown(first.input, { key: 'Enter' });
    expect(first.onSearch).toHaveBeenCalledTimes(1);

    typeAtEnd(first.input, 'Alph');
    await waitFor(() => expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('Alpha:x')])
    ));
    const opts = screen.getAllByRole('option');
    expect(opts[opts.length - 1].textContent).toContain('Alpha:x');
    fireEvent.mouseDown(opts[opts.length - 1]);
    await waitFor(() => expect(first.input.value).toBe('Alpha:x'));
    expect(first.onSearch).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });
});
