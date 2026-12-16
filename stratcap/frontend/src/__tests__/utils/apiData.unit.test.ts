import { apiErrorDetails, apiErrorMessage, blobErrorMessage, dataOf, rowsOf } from '../../utils/apiData';

describe('dataOf', () => {
  it('returns the data of a successful answer', () => {
    expect(dataOf({ success: true, data: { id: 1 } })).toEqual({ id: 1 });
    expect(dataOf({ success: true, data: null })).toBeNull();
  });

  it('refuses anything that is not a successful answer', () => {
    expect(() => dataOf({ id: 1 })).toThrow('Expected { success: true, data } from the server, got an object with id');
    expect(() => dataOf({ success: false, error: 'No' })).toThrow('Expected { success: true, data }');
    expect(() => dataOf(undefined)).toThrow('got undefined');
  });
});

describe('rowsOf', () => {
  it('returns the rows of a list answer', () => {
    expect(rowsOf({ success: true, data: [{ id: 1 }], pagination: { page: 1, limit: 20, total: 1, totalPages: 1 } })).toEqual([{ id: 1 }]);
  });

  it('says what it got when the rows sit under a named key', () => {
    expect(() => rowsOf({ success: true, data: { funds: [], pagination: {} } })).toThrow(
      'Expected a list in data, got an object with funds, pagination. Read the field you need with dataOf.'
    );
  });
});

describe('apiErrorMessage', () => {
  const failed = (data: unknown) => ({ message: 'Request failed with status code 400', response: { data } });

  it("shows the server's error", () => {
    expect(apiErrorMessage(failed({ success: false, error: 'Fund code already exists' }))).toBe('Fund code already exists');
  });

  it('adds details that are text or a list of field messages', () => {
    expect(apiErrorMessage(failed({ success: false, error: 'Failed to save', details: 'disk full' }))).toBe('Failed to save: disk full');
    expect(apiErrorMessage(failed({ success: false, error: 'Validation failed', details: [{ msg: 'name is required' }, { msg: 'code is required' }] }))).toBe(
      'Validation failed: name is required, code is required'
    );
  });

  it('leaves structured details to the page that knows them', () => {
    const refusal = failed({ success: false, error: 'Unmapped accounts', details: { unmappedAccounts: [1] } });
    expect(apiErrorMessage(refusal)).toBe('Unmapped accounts');
    expect(apiErrorDetails<{ unmappedAccounts: number[] }>(refusal)?.unmappedAccounts).toEqual([1]);
    expect(apiErrorDetails(new Error('Network Error'))).toBeUndefined();
  });

  it('falls back to the request error, then to the given text', () => {
    expect(apiErrorMessage(new Error('Network Error'))).toBe('Network Error');
    expect(apiErrorMessage({}, 'Could not load funds')).toBe('Could not load funds');
  });
});

describe('blobErrorMessage', () => {
  // The test browser's Blob cannot be read as text, so the body gets the method a real one has.
  const failedDownload = (text: string) => ({ response: { data: Object.assign(new Blob([text]), { text: async () => text }) } });

  it("shows the server's error from a download that was refused", async () => {
    expect(await blobErrorMessage(failedDownload('{"success":false,"error":"Document not found"}'), 'Download failed')).toBe('Document not found');
  });

  it('falls back when the body is not an answer from the server', async () => {
    expect(await blobErrorMessage(failedDownload('<html>Bad gateway</html>'), 'Download failed')).toBe('Download failed');
    expect(await blobErrorMessage(new Error('Network Error'), 'Download failed')).toBe('Network Error');
  });
});
