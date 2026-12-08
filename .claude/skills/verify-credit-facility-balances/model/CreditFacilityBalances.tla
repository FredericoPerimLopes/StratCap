------------------------- MODULE CreditFacilityBalances -------------------------
(***************************************************************************)
(* One credit facility, as the StratCap backend changes its balances.      *)
(*                                                                         *)
(* Each action below is one HTTP request. The controller runs it in one    *)
(* database transaction that first takes the facility row lock            *)
(* (creditLedger.lockFacility, SELECT ... FOR UPDATE), so two requests on  *)
(* one facility never interleave inside a step: TLC's one-action-per-step  *)
(* is exactly what the lock gives.                                         *)
(*                                                                         *)
(* Paths are under stratcap/backend/src/.                                  *)
(*                                                                         *)
(* Abstractions, each a superset of what the code can do:                  *)
(*   - Interest and fees due on a day are any amount in 0..MaxCharge,      *)
(*     chosen afresh each time the code works them out (computePosition). *)
(*     A payment goes to them first, the rest to principal                 *)
(*     (creditAccrual.allocatePayment).                                    *)
(*   - Days are integers. The facility takes effect on day 0, which never  *)
(*     moves (updateFacility refuses to move it once money has moved).     *)
(*   - Every date a request carries is any day in 0..MaxDay.               *)
(* Left out: the borrowing base (borrowingBaseRequired is false), rates,   *)
(* upfront fees, and the termination date's effect on fees.                *)
(***************************************************************************)
EXTENDS Integers, Sequences, FiniteSets, TLC

CONSTANTS
  DrawIds,            \* drawdown rows
  PayIds,             \* paydown rows
  Amounts,            \* amounts a drawdown or payment may ask for
  Commitments,        \* commitments updateFacility may set
  InitialCommitment,  \* totalCommitment at creation
  MaxDay,             \* last day the server clock reaches
  MaturityDay,        \* facility.maturityDate
  MaxCharge           \* most interest plus fees that can be due

VARIABLES
  today,          \* the server's clock: toDay(new Date())
  status,         \* facility.facilityStatus
  commitment,     \* facility.totalCommitment
  outstanding,    \* facility.outstandingBalance, the stored running balance
  available,      \* facility.availableAmount, the stored headroom
  terms,          \* facility.termsHistory: <<[date, commitment]>>, oldest first
  draws,          \* CreditDrawdown rows
  pays,           \* CreditPaydown rows
  everTerminated  \* history: terminateFacility has succeeded at some point

vars == <<today, status, commitment, outstanding, available, terms, draws, pays, everTerminated>>

Min(a, b) == IF a < b THEN a ELSE b
Max(S) == CHOOSE x \in S : \A y \in S : x >= y
Days == 0..MaxDay

FundedDraws == {i \in DrawIds : draws[i].status = "funded"}
CompletedPays == {j \in PayIds : pays[j].status = "completed"}

RECURSIVE SumDrawn(_, _)
SumDrawn(S, d) ==
  IF S = {} THEN 0
  ELSE LET i == CHOOSE x \in S : TRUE
       IN (IF draws[i].date <= d THEN draws[i].amount ELSE 0) + SumDrawn(S \ {i}, d)

RECURSIVE SumRepaid(_, _)
SumRepaid(S, d) ==
  IF S = {} THEN 0
  ELSE LET j == CHOOSE x \in S : TRUE
       IN (IF pays[j].date <= d THEN pays[j].principal ELSE 0) + SumRepaid(S \ {j}, d)

\* creditAccrual.computePosition outstandingOn(day): funded draws dated up to the
\* day, minus principal repaid by completed paydowns dated up to the day.
LedgerOutstandingOn(d) == SumDrawn(FundedDraws, d) - SumRepaid(CompletedPays, d)
LedgerOutstanding == LedgerOutstandingOn(MaxDay)

\* computePosition termsOn(day): the last terms entry dated on or before the day.
CommitmentOn(d) ==
  LET dated == {k \in 1..Len(terms) : terms[k].date <= d}
  IN IF dated = {} THEN terms[1].commitment ELSE terms[Max(dated)].commitment

ActivityDays == {draws[i].date : i \in FundedDraws} \cup {pays[j].date : j \in CompletedPays}

\* creditLedger.assertActivityDay: not before the effective date (day 0) and not
\* before the latest funded draw or completed payment.
OnOrAfterLastActivity(d) == d >= 0 /\ \A x \in ActivityDays : d >= x

\* creditAccrual.allocatePayment: refuses more than is owed, then fees and
\* interest come first.
Principal(a, charge) == a - Min(a, charge)
Payable(a, charge, d) == a <= charge + LedgerOutstandingOn(d)

\* DrawdownService.assertCanDraw (borrowing base off).
CanDraw(a) == status = "active" /\ today <= MaturityDay /\ a <= available

\* creditAccrual.amendTerms: an unchanged commitment keeps the history; a change
\* applies from its day, replacing entries dated on or after it.
AmendTerms(history, day, k) ==
  LET from == IF day < history[1].date THEN history[1].date ELSE day
      kept == SelectSeq(history, LAMBDA t : t.date < from)
  IN IF history[Len(history)].commitment = k THEN history
     ELSE Append(kept, [date |-> from, commitment |-> k])

NoDraw == [status |-> "none", amount |-> 0, date |-> 0]
NoPay == [status |-> "none", amount |-> 0, date |-> 0, principal |-> 0]

Init ==
  /\ today = 0
  /\ status = "active"
  /\ commitment = InitialCommitment
  /\ outstanding = 0
  /\ available = InitialCommitment
  /\ terms = <<[date |-> 0, commitment |-> InitialCommitment]>>
  /\ draws = [i \in DrawIds |-> NoDraw]
  /\ pays = [j \in PayIds |-> NoPay]
  /\ everTerminated = FALSE

OnlyDrawChanges == UNCHANGED <<today, status, commitment, outstanding, available, terms, pays, everTerminated>>

\* DrawdownService.requestDrawdown
RequestDrawdown(i, a) ==
  /\ draws[i].status = "none"
  /\ CanDraw(a)
  /\ draws' = [draws EXCEPT ![i] = [status |-> "pending", amount |-> a, date |-> 0]]
  /\ OnlyDrawChanges

\* DrawdownService.approveDrawdown / rejectDrawdown / cancelDrawdown. lock() reads the
\* drawdown's status again after taking the facility lock.
ApproveDrawdown(i) ==
  /\ draws[i].status = "pending"
  /\ draws' = [draws EXCEPT ![i].status = "approved"]
  /\ OnlyDrawChanges
RejectDrawdown(i) ==
  /\ draws[i].status = "pending"
  /\ draws' = [draws EXCEPT ![i].status = "rejected"]
  /\ OnlyDrawChanges
CancelDrawdown(i) ==
  /\ draws[i].status \in {"pending", "approved"}
  /\ draws' = [draws EXCEPT ![i].status = "cancelled"]
  /\ OnlyDrawChanges

\* DrawdownService.fundDrawdown, with the funding date the request carries
FundDrawdown(i, d) ==
  /\ draws[i].status = "approved"
  /\ CanDraw(draws[i].amount)
  /\ d <= today                       \* assertNotFuture
  /\ OnOrAfterLastActivity(d)         \* assertActivityDay
  /\ \A x \in d..today : outstanding + draws[i].amount <= CommitmentOn(x)   \* lowestCommitmentFrom
  /\ outstanding' = outstanding + draws[i].amount
  /\ available' = commitment - (outstanding + draws[i].amount)
  /\ draws' = [draws EXCEPT ![i].status = "funded", ![i].date = d]
  /\ UNCHANGED <<today, status, commitment, terms, pays, everTerminated>>

\* PaydownService.initiatePaydown: no status check, and the date may be ahead.
\* The split it stores is worked out again before anything reads it
\* (processPaydown), so the model does not keep it.
InitiatePaydown(j, a, d) ==
  /\ pays[j].status = "none"
  /\ OnOrAfterLastActivity(d)
  /\ \E charge \in 0..MaxCharge : Payable(a, charge, d)
  /\ pays' = [pays EXCEPT ![j] = [status |-> "pending", amount |-> a, date |-> d, principal |-> 0]]
  /\ UNCHANGED <<today, status, commitment, outstanding, available, terms, draws, everTerminated>>

\* PaydownService.processPaydown: the split is worked out again on the payment day.
ProcessPaydown(j, charge) ==
  LET d == pays[j].date
      p == Principal(pays[j].amount, charge)
  IN /\ pays[j].status = "pending"
     /\ d <= today                    \* assertNotFuture
     /\ OnOrAfterLastActivity(d)      \* assertActivityDay
     /\ Payable(pays[j].amount, charge, d)
     /\ outstanding' = outstanding - p
     /\ available' = commitment - (outstanding - p)
     /\ pays' = [pays EXCEPT ![j].status = "completed", ![j].principal = p]
     /\ UNCHANGED <<today, status, commitment, terms, draws, everTerminated>>

\* PaydownService.cancelPaydown
CancelPaydown(j) ==
  /\ pays[j].status = "pending"
  /\ pays' = [pays EXCEPT ![j].status = "cancelled"]
  /\ UNCHANGED <<today, status, commitment, outstanding, available, terms, draws, everTerminated>>

\* CreditFacilityService.updateFacility with totalCommitment. It refuses a
\* terminated facility.
ChangeCommitment(k) ==
  /\ status # "terminated"
  /\ k # commitment
  /\ k >= outstanding
  /\ commitment' = k
  /\ available' = k - outstanding
  /\ terms' = AmendTerms(terms, today, k)
  /\ UNCHANGED <<today, status, outstanding, draws, pays, everTerminated>>

\* CreditFacilityService.updateFacility with facilityStatus. The route accepts
\* active or suspended; the service refuses a terminated facility.
OnlyStatusChanges == UNCHANGED <<today, commitment, outstanding, available, terms, draws, pays, everTerminated>>
Suspend ==
  /\ status = "active"
  /\ status' = "suspended"
  /\ OnlyStatusChanges
Reactivate ==
  /\ status = "suspended"
  /\ status' = "active"
  /\ OnlyStatusChanges

\* CreditFacilityService.terminateFacility
Terminate ==
  /\ status # "terminated"
  /\ outstanding <= 0
  /\ status' = "terminated"
  /\ everTerminated' = TRUE
  /\ UNCHANGED <<today, commitment, outstanding, available, terms, draws, pays>>

\* The server's clock moves to the next day.
NextDay ==
  /\ today < MaxDay
  /\ today' = today + 1
  /\ UNCHANGED <<status, commitment, outstanding, available, terms, draws, pays, everTerminated>>

Next ==
  \/ \E i \in DrawIds, a \in Amounts : RequestDrawdown(i, a)
  \/ \E i \in DrawIds : ApproveDrawdown(i)
  \/ \E i \in DrawIds : RejectDrawdown(i)
  \/ \E i \in DrawIds : CancelDrawdown(i)
  \/ \E i \in DrawIds, d \in Days : FundDrawdown(i, d)
  \/ \E j \in PayIds, a \in Amounts, d \in Days : InitiatePaydown(j, a, d)
  \/ \E j \in PayIds, c \in 0..MaxCharge : ProcessPaydown(j, c)
  \/ \E j \in PayIds : CancelPaydown(j)
  \/ \E k \in Commitments : ChangeCommitment(k)
  \/ Suspend
  \/ Reactivate
  \/ Terminate
  \/ NextDay

Spec == Init /\ [][Next]_vars

\* Drawdown rows are interchangeable, and so are paydown rows. Invariants only.
Symmetry == Permutations(DrawIds) \cup Permutations(PayIds)

-----------------------------------------------------------------------------
(* The rules. Each names what a user would see go wrong if it broke.       *)

TypeOK ==
  /\ today \in Days
  /\ status \in {"active", "suspended", "terminated"}
  /\ outstanding \in Int /\ available \in Int
  /\ \A i \in DrawIds : draws[i].status \in {"none", "pending", "approved", "funded", "rejected", "cancelled"}
  /\ \A j \in PayIds : pays[j].status \in {"none", "pending", "completed", "cancelled"}

\* The balance on the facility page (stored) is the balance its history adds up to.
StoredBalanceMatchesHistory == outstanding = LedgerOutstanding

\* Available is always the commitment less what is drawn.
AvailableIsHeadroom == available = commitment - outstanding

\* The fund never owes more than its commitment, and never less than nothing.
NeverOverdrawn == 0 <= outstanding /\ outstanding <= commitment

\* The commitment the ledger accrues fees on today is the facility's commitment.
TermsMatchCommitment == terms[Len(terms)].commitment = commitment

\* On every past day, what was drawn that day fits inside the commitment then in force.
HistoryWithinCommitment ==
  \A d \in 0..today : 0 <= LedgerOutstandingOn(d) /\ LedgerOutstandingOn(d) <= CommitmentOn(d)

\* A terminated facility stays terminated: it can never lend again.
TerminationIsFinal == everTerminated => status = "terminated"
=============================================================================
