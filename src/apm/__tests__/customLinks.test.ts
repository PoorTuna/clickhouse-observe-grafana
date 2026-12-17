import { customLinkError, customLinksFor, CustomLink, linkApplies, previewContext, resolveTemplate, unknownVariables } from '../customLinks';

const link = (url: string, filters: CustomLink['filters'] = []): CustomLink => ({ id: 'l', label: 'L', url, filters });

describe('resolveTemplate', () => {
  it('encodes each value and tolerates spaces in the braces', () => {
    expect(resolveTemplate('https://x/t?txn={{ transaction.name }}&s={{service.name}}', { 'transaction.name': 'GET /a b', 'service.name': 'c&d' })).toBe(
      'https://x/t?txn=GET%20%2Fa%20b&s=c%26d'
    );
  });

  it('turns unknown or unset placeholders into empty strings', () => {
    expect(resolveTemplate('https://x/?a={{nope.field}}&b={{span.id}}', {})).toBe('https://x/?a=&b=');
  });
});

describe('link filters', () => {
  it('shows an unfiltered link everywhere and a filtered one only on a match', () => {
    expect(linkApplies(link('https://x'), { 'service.name': 'a' })).toBe(true);
    const f = link('https://x', [{ key: 'service.name', value: 'checkout' }]);
    expect(linkApplies(f, { 'service.name': 'checkout' })).toBe(true);
    expect(linkApplies(f, { 'service.name': 'payment' })).toBe(false);
    expect(linkApplies(f, {})).toBe(false);
  });

  it('requires every filter (AND)', () => {
    const f = link('https://x', [
      { key: 'service.name', value: 'a' },
      { key: 'transaction.type', value: 'request' },
    ]);
    expect(linkApplies(f, { 'service.name': 'a', 'transaction.type': 'request' })).toBe(true);
    expect(linkApplies(f, { 'service.name': 'a', 'transaction.type': 'job' })).toBe(false);
  });

  it('resolves only the applying links and drops non-http targets', () => {
    const links = [link('https://x/{{trace.id}}'), link('javascript:alert({{trace.id}})'), link('https://y', [{ key: 'service.name', value: 'z' }])];
    expect(customLinksFor(links, { 'trace.id': 't1', 'service.name': 'a' })).toEqual([{ id: 'l', label: 'L', href: 'https://x/t1' }]);
    expect(customLinksFor(undefined, {})).toEqual([]);
  });
});

describe('validation and preview', () => {
  it('needs a label and an http(s) URL', () => {
    expect(customLinkError({ label: '', url: 'https://x' })).toMatch(/label/);
    expect(customLinkError({ label: 'a', url: '' })).toMatch(/URL/);
    expect(customLinkError({ label: 'a', url: 'ftp://x' })).toMatch(/http/);
    expect(customLinkError({ label: 'a', url: 'https://x' })).toBeNull();
  });

  it('lists unknown placeholders', () => {
    expect(unknownVariables('https://x/{{trace.id}}/{{host.name}}')).toEqual(['host.name']);
  });

  it('lets filters override the sample values', () => {
    expect(previewContext([{ key: 'service.name', value: 'payment' }])['service.name']).toBe('payment');
    expect(previewContext([])['service.name']).toBe('checkout');
  });
});
