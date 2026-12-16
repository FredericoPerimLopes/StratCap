import type { Response } from 'express';
import { pageInfo, sendError, sendOk } from '../src/utils/respond';

const fakeRes = () => {
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  return res as unknown as Response & { status: jest.Mock; json: jest.Mock };
};

describe('sendOk', () => {
  it('answers 200 with the data in the envelope', () => {
    const res = fakeRes();
    sendOk(res, { id: 1 });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { id: 1 } });
  });

  it('puts rows in data and the page info beside them', () => {
    const res = fakeRes();
    sendOk(res, [{ id: 1 }, { id: 2 }], { pagination: pageInfo(2, 2, 5) });
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: [{ id: 1 }, { id: 2 }],
      pagination: { page: 2, limit: 2, total: 5, totalPages: 3 },
    });
  });

  it('takes a status and a message', () => {
    const res = fakeRes();
    sendOk(res, null, { status: 201, message: 'Created' });
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: null, message: 'Created' });
  });

  it('does not compile when the page info is inside the data', () => {
    const res = fakeRes();
    // @ts-expect-error rows go in data and pagination beside it
    sendOk(res, { funds: [], pagination: pageInfo(1, 20, 0) });
    // @ts-expect-error a page info has page, limit, total and totalPages
    sendOk(res, [], { pagination: { page: 1, limit: 20, total: 0, pages: 0 } });
  });
});

describe('sendError', () => {
  it('answers with the status and the error text', () => {
    const res = fakeRes();
    sendError(res, 404, 'Fund not found');
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Fund not found' });
  });

  it('carries details when there are any', () => {
    const res = fakeRes();
    sendError(res, 400, 'Validation failed', [{ msg: 'name is required' }]);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Validation failed', details: [{ msg: 'name is required' }] });
  });
});
