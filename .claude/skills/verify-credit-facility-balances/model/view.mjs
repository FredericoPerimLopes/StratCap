// Plain-English chart of CreditFacilityBalances.tla for /statechart.
const rows = (record) => Object.values(record ?? {});

// creditAccrual.computePosition outstandingOn(day), from the model's rows.
const drawnOn = (v, day) =>
  rows(v.draws).filter((d) => d.status === 'funded' && d.date <= day).reduce((s, d) => s + d.amount, 0) -
  rows(v.pays).filter((p) => p.status === 'completed' && p.date <= day).reduce((s, p) => s + p.principal, 0);

const commitmentOn = (v, day) => {
  const terms = rows(v.terms);
  return (terms.filter((t) => t.date <= day).pop() ?? terms[0]).commitment;
};

const overdrawnInHistory = (v) => {
  for (let day = 0; day <= v.today; day++) if (drawnOn(v, day) > commitmentOn(v, day)) return true;
  return false;
};

export const title = 'A credit facility\'s balances';

export const state = (v) => {
  if (v.status === 'terminated') return 'Terminated';
  const where = v.status === 'active' ? 'open' : 'suspended';
  const parts = [v.everTerminated ? `Reopened after termination (${where})` : where === 'open' ? 'Open' : 'Suspended'];
  parts.push(v.outstanding > 0 ? 'money drawn' : 'nothing drawn');
  if (overdrawnInHistory(v)) parts.push('drawn above the commitment of its funding day');
  return parts.join(', ');
};

export const group = (v) => (v.status === 'terminated' || v.everTerminated ? 'Ended' : v.outstanding > 0 ? 'Drawn' : 'Undrawn');
export const colors = { Undrawn: 'blue', Drawn: 'teal', Ended: 'tan' };

export const step = (action, from, to) => {
  switch (action) {
    case 'RequestDrawdown': return 'the fund asks to draw';
    case 'ApproveDrawdown': return 'a manager approves the drawdown';
    case 'RejectDrawdown': return 'a manager rejects the drawdown';
    case 'CancelDrawdown': return 'the drawdown is cancelled';
    case 'FundDrawdown': return 'the drawdown is funded';
    case 'InitiatePaydown': return 'the fund schedules a payment';
    case 'ProcessPaydown': return 'the payment is processed';
    case 'CancelPaydown': return 'the payment is cancelled';
    case 'ChangeCommitment': return to.commitment > from.commitment ? 'the commitment is raised' : 'the commitment is cut';
    case 'Suspend': return 'a manager suspends the facility';
    case 'Reactivate': return 'a manager sets the facility to active';
    case 'Terminate': return 'the facility is terminated';
    case 'NextDay': return 'a day passes';
    default: return action;
  }
};
