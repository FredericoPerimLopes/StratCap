// What can be done with a fee in its current status: post, bill in a capital call, take off the call, mark paid, reverse.
import React, { useEffect, useState } from 'react';
import { feeAPI } from '../../services/api';
import { useAppSelector } from '../../hooks/redux';

const today = () => new Date().toISOString().slice(0, 10);
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const input = 'block w-full border-gray-300 rounded-md text-sm focus:ring-indigo-500 focus:border-indigo-500';
const primary = 'px-3 py-2 text-sm font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700 disabled:opacity-50';
const secondary = 'px-3 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 disabled:opacity-50';

interface Props {
  fee: any;
  onChanged: () => void | Promise<void>;
}

const FeeBillingActions: React.FC<Props> = ({ fee, onChanged }) => {
  const readOnly = useAppSelector((state) => state.auth.user?.role) === 'viewer';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [draftCalls, setDraftCalls] = useState<any[]>([]);
  const [target, setTarget] = useState<'new' | 'existing'>('new');
  const [callId, setCallId] = useState('');
  const [eventDate, setEventDate] = useState(today());
  const [dueDate, setDueDate] = useState(inDays(14));
  const [paidDate, setPaidDate] = useState(today());
  const [reference, setReference] = useState('');
  const [reason, setReason] = useState('');

  const billable = fee.feeType === 'management' && fee.status === 'posted' && !fee.isAccrual && Number(fee.netFeeAmount) > 0;

  useEffect(() => {
    if (!billable) return;
    feeAPI.getBillable(fee.fundId)
      .then((response) => {
        const calls = response.data.data.draftCalls || [];
        setDraftCalls(calls);
        setCallId((current) => current || (calls[0] ? String(calls[0].id) : ''));
      })
      .catch(() => setDraftCalls([]));
  }, [billable, fee.fundId, fee.status]);

  // A paid or reversed fee has nothing left to do, but the result of the last action stays on screen.
  const finished = readOnly || fee.status === 'reversed' || fee.status === 'paid';
  if (finished && !done && !error) return null;

  const run = async (action: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setError('');
    setDone('');
    try {
      await action();
      setDone(message);
      await onChanged();
    } catch (e) {
      // The response interceptor puts the server's reason on error.message.
      setError((e as Error).message || 'The request was refused');
    }
    setBusy(false);
  };

  const bill = () =>
    run(
      () => feeAPI.billInCapitalCall(fee.id, target === 'existing' ? { capitalActivityId: Number(callId) } : { eventDate, dueDate }),
      target === 'existing' ? 'Fee added to the draft call' : 'Draft capital call created for the fee',
    );

  return (
    <div className="border border-gray-200 rounded-md p-4 space-y-4" data-testid="fee-actions">
      {error && <div className="bg-red-50 border border-red-200 text-red-700 px-3 py-2 rounded text-sm" role="alert">{error}</div>}
      {done && <div className="bg-green-50 border border-green-200 text-green-800 px-3 py-2 rounded text-sm">{done}</div>}

      {fee.status === 'calculated' && (
        <div className="flex items-center justify-between gap-4">
          <p className="text-sm text-gray-600">
            Post the fee to make it final.
            {fee.feeType === 'management' && !fee.isAccrual && ' A posted management fee can then be billed to investors.'}
          </p>
          <button type="button" className={primary} disabled={busy} onClick={() => run(() => feeAPI.postFeeCalculation(fee.id), 'Fee posted')}>Post fee</button>
        </div>
      )}

      {billable && (
        <div className="space-y-3">
          <h4 className="text-sm font-medium text-gray-900">Bill in a capital call</h4>
          <p className="text-sm text-gray-600">
            Each investor&apos;s share is added to its allocation on a draft capital call, apart from the investment amount.
            {fee.fund?.feesOutsideCommitment
              ? ' This fund charges fees outside commitment, so paying the fee does not use up unfunded commitment.'
              : ' The fee counts against the investor’s unfunded commitment.'}
          </p>
          <div className="flex flex-wrap gap-6 text-sm">
            <label className="flex items-center gap-2">
              <input type="radio" name="bill-target" checked={target === 'new'} onChange={() => setTarget('new')} />
              New draft call for this fee
            </label>
            <label className={`flex items-center gap-2 ${draftCalls.length === 0 ? 'text-gray-400' : ''}`}>
              <input type="radio" name="bill-target" checked={target === 'existing'} disabled={draftCalls.length === 0} onChange={() => setTarget('existing')} />
              Existing draft call{draftCalls.length === 0 ? ' (the fund has none)' : ''}
            </label>
          </div>
          {target === 'new' ? (
            <div className="grid grid-cols-2 gap-3 max-w-md">
              <label className="text-xs text-gray-600">Call date
                <input id="billEventDate" type="date" className={input} value={eventDate} onChange={(e) => setEventDate(e.target.value)} />
              </label>
              <label className="text-xs text-gray-600">Due date
                <input id="billDueDate" type="date" className={input} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
              </label>
            </div>
          ) : (
            <select id="billCallId" className={`${input} max-w-md`} value={callId} onChange={(e) => setCallId(e.target.value)}>
              {draftCalls.map((call) => (
                <option key={call.id} value={call.id}>
                  {call.eventNumber} · {String(call.eventDate).slice(0, 10)} · {call.description}
                </option>
              ))}
            </select>
          )}
          <button type="button" className={primary} disabled={busy || (target === 'existing' && !callId)} onClick={bill}>
            Bill in capital call
          </button>

          <div className="border-t border-gray-200 pt-3 space-y-2">
            <h4 className="text-sm font-medium text-gray-900">Or: paid from fund cash</h4>
            <p className="text-sm text-gray-600">Use this when the manager took the fee from cash the fund already held, so nothing is called from investors.</p>
            <div className="grid grid-cols-2 gap-3 max-w-md">
              <label className="text-xs text-gray-600">Paid on
                <input id="feePaidDate" type="date" className={input} value={paidDate} onChange={(e) => setPaidDate(e.target.value)} />
              </label>
              <label className="text-xs text-gray-600">Reference
                <input id="feePaidReference" type="text" className={input} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Wire or bank reference" />
              </label>
            </div>
            <button type="button" className={secondary} disabled={busy} onClick={() => run(() => feeAPI.markFeePaid(fee.id, { paidDate, reference: reference || undefined }), 'Fee marked paid')}>
              Mark paid
            </button>
          </div>
        </div>
      )}

      {fee.status === 'billed' && (
        <div className="flex items-center justify-between gap-4">
          <p className="text-sm text-gray-600">
            {fee.capitalCall?.status === 'draft'
              ? 'The call is still a draft, so the fee can be taken off it. It goes back to posted.'
              : 'The call has been issued. To release the fee, cancel the call (possible until money is recorded on it).'}
          </p>
          {fee.capitalCall?.status === 'draft' && (
            <button type="button" className={secondary} disabled={busy} onClick={() => run(() => feeAPI.removeFromCapitalCall(fee.id), 'Fee removed from the call')}>
              Remove from call
            </button>
          )}
        </div>
      )}

      {(fee.status === 'calculated' || fee.status === 'posted') && (
        <div className="border-t border-gray-200 pt-3 flex flex-wrap items-end gap-3">
          <label className="text-xs text-gray-600 flex-1 min-w-[16rem]">Reason for reversing (at least 10 characters)
            <input id="feeReverseReason" type="text" className={input} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <button
            type="button"
            className="px-3 py-2 text-sm font-medium text-red-700 bg-white border border-red-300 rounded-md hover:bg-red-50 disabled:opacity-50"
            disabled={busy || reason.trim().length < 10}
            onClick={() => run(() => feeAPI.reverseFeeCalculation(fee.id, { reason: reason.trim() }), 'Fee reversed')}
          >
            Reverse fee
          </button>
        </div>
      )}
    </div>
  );
};

export default FeeBillingActions;
