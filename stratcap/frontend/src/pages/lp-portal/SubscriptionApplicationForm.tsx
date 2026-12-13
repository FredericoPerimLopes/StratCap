import React, { useEffect, useState } from 'react';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  FormControlLabel,
  IconButton,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material';
import { Delete as DeleteIcon, ExpandMore as ExpandMoreIcon } from '@mui/icons-material';
import { apiErrorMessage } from '../../utils/apiData';
import {
  SectionData,
  SubscriptionCatalogue,
  SubscriptionDetail,
  SubscriptionSection,
  subscriptionsApi,
} from '../../services/subscriptionsApi';
import { SECTION_LABELS, humanize, money } from '../subscriptions/subscriptionUi';

type Setter = (patch: SectionData) => void;

const errorList = (err: unknown): string[] => {
  const body = (err as { response?: { data?: { errors?: unknown } } })?.response?.data;
  return Array.isArray(body?.errors) ? body!.errors.map(String) : [apiErrorMessage(err, 'Could not save this step')];
};

const Field: React.FC<{ label: string; value: unknown; onChange: (v: string) => void; type?: string; select?: string[]; labels?: Record<string, string>; required?: boolean; helper?: string }> = ({
  label, value, onChange, type, select, labels, required, helper,
}) => (
  <TextField
    size="small"
    fullWidth
    label={label}
    type={type}
    required={required}
    helperText={helper}
    value={value ?? ''}
    select={!!select}
    onChange={(e) => onChange(e.target.value)}
    InputLabelProps={type === 'date' ? { shrink: true } : undefined}
  >
    {select?.map((o) => <MenuItem key={o} value={o}>{labels?.[o] ?? humanize(o)}</MenuItem>)}
  </TextField>
);

const Check: React.FC<{ label: string; checked: unknown; onChange: (v: boolean) => void }> = ({ label, checked, onChange }) => (
  <FormControlLabel control={<Checkbox checked={!!checked} onChange={(e) => onChange(e.target.checked)} />} label={label} />
);

const grid = { display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 1.5 } as const;

const ProfileStep: React.FC<{ d: SectionData; set: Setter; catalogue: SubscriptionCatalogue }> = ({ d, set, catalogue }) => {
  const addr = d.address || {};
  const setAddr = (k: string) => (v: string) => set({ address: { ...addr, [k]: v } });
  const types = Object.fromEntries(catalogue.investorTypes.map((t) => [t.key, t.label]));
  const entity = catalogue.investorTypes.find((t) => t.key === d.investorType)?.isEntity;
  return (
    <Box sx={grid}>
      <Field label="Investor type" required value={d.investorType} select={Object.keys(types)} labels={types} onChange={(v) => set({ investorType: v })} />
      <Field label="Legal name" required value={d.legalName} onChange={(v) => set({ legalName: v })} />
      {d.investorType === 'joint' && <Field label="Joint holder name" required value={d.jointHolderName} onChange={(v) => set({ jointHolderName: v })} />}
      <Field label="Jurisdiction (2-letter)" required value={d.jurisdiction} onChange={(v) => set({ jurisdiction: v.toUpperCase() })} />
      {entity
        ? <Field label="Formation date" type="date" value={d.formationDate} onChange={(v) => set({ formationDate: v })} />
        : <Field label="Date of birth" type="date" value={d.dateOfBirth} onChange={(v) => set({ dateOfBirth: v })} />}
      <Field label="Email" required value={d.email} onChange={(v) => set({ email: v })} />
      <Field label="Phone" value={d.phone} onChange={(v) => set({ phone: v })} />
      <Field label="Address line 1" required value={addr.line1} onChange={setAddr('line1')} />
      <Field label="Address line 2" value={addr.line2} onChange={setAddr('line2')} />
      <Field label="City" required value={addr.city} onChange={setAddr('city')} />
      <Field label="State / region" value={addr.state} onChange={setAddr('state')} />
      <Field label="Postal code" required value={addr.postalCode} onChange={setAddr('postalCode')} />
      <Field label="Country (2-letter)" required value={addr.country} onChange={(v) => setAddr('country')(v.toUpperCase())} />
      <Field label="Authorised signatory" required value={d.signatoryName} onChange={(v) => set({ signatoryName: v })} />
      <Field label="Signatory title" required={!!entity} value={d.signatoryTitle} onChange={(v) => set({ signatoryTitle: v })} />
    </Box>
  );
};

const InvestmentStep: React.FC<{ d: SectionData; set: Setter; app: SubscriptionDetail }> = ({ d, set, app }) => {
  const o = app.offering;
  const classes = o?.shareClasses ?? [];
  return (
    <Box>
      {o && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
          Minimum commitment {money(o.minimumCommitment, o.currency)}
          {o.hardCap ? ` · remaining capacity ${money(Number(o.hardCap) - Number(o.committed ?? 0), o.currency)}` : ''}
          {' · '}{o.investorRequirementLabel}
        </Typography>
      )}
      <Box sx={grid}>
        <Field label={`Commitment amount (${app.currency})`} required value={d.amount} onChange={(v) => set({ amount: v })} helper="Up to two decimals" />
        {classes.length > 1 && (
          <TextField size="small" select label="Share class" value={d.investorClassId ?? ''} onChange={(e) => set({ investorClassId: Number(e.target.value) })}>
            {classes.map((c) => (
              <MenuItem key={c.id} value={c.id}>{c.name}{c.minCommitment ? ` (min ${money(c.minCommitment, app.currency)})` : ''}</MenuItem>
            ))}
          </TextField>
        )}
      </Box>
    </Box>
  );
};

const EligibilityStep: React.FC<{ d: SectionData; set: Setter; catalogue: SubscriptionCatalogue; investorType?: string }> = ({ d, set, catalogue, investorType }) => {
  const toggle = (key: 'accreditedBases' | 'qualifiedPurchaserBases', code: string, on: boolean) => {
    const cur: string[] = d[key] || [];
    set({ [key]: on ? [...cur, code] : cur.filter((c) => c !== code) });
  };
  const applies = (types: string[]) => !investorType || types.includes(investorType);
  const amountField = (k: string, label: string) => <Field label={label} value={d[k]} onChange={(v) => set({ [k]: v })} />;
  return (
    <Box>
      {!investorType && <Alert severity="info" sx={{ mb: 1 }}>Choose the investor type in the profile step first.</Alert>}
      <Typography variant="subtitle2">Accredited investor basis</Typography>
      {catalogue.accreditedBases.filter((b) => applies(b.investorTypes)).map((b) => (
        <Box key={b.code}><Check label={b.label} checked={(d.accreditedBases || []).includes(b.code)} onChange={(on) => toggle('accreditedBases', b.code, on)} /></Box>
      ))}
      <Typography variant="subtitle2" sx={{ mt: 1 }}>Qualified purchaser basis (if applicable)</Typography>
      {catalogue.qualifiedPurchaserBases.filter((b) => applies(b.investorTypes)).map((b) => (
        <Box key={b.code}><Check label={b.label} checked={(d.qualifiedPurchaserBases || []).includes(b.code)} onChange={(on) => toggle('qualifiedPurchaserBases', b.code, on)} /></Box>
      ))}
      <Typography variant="subtitle2" sx={{ mt: 1, mb: 1 }}>Supporting answers</Typography>
      <Box sx={grid}>
        {amountField('netWorth', 'Net worth excl. primary residence')}
        {amountField('incomeYear1', 'Income, last year')}
        {amountField('incomeYear2', 'Income, year before')}
        {amountField('jointIncomeYear1', 'Joint income, last year')}
        {amountField('jointIncomeYear2', 'Joint income, year before')}
        {amountField('totalAssets', 'Total assets (entity)')}
        {amountField('investmentsOwned', 'Investments owned')}
      </Box>
      <Box sx={{ display: 'flex', flexWrap: 'wrap' }}>
        <Check label="Entity was formed to make this investment" checked={d.formedForPurpose} onChange={(v) => set({ formedForPurpose: v })} />
        <Check label="All equity owners are accredited" checked={d.allOwnersAccredited} onChange={(v) => set({ allOwnersAccredited: v })} />
        <Check label="All owners are qualified purchasers" checked={d.allOwnersQualifiedPurchasers} onChange={(v) => set({ allOwnersQualifiedPurchasers: v })} />
        <Check label="Trust directed by a sophisticated person" checked={d.sophisticatedTrustee} onChange={(v) => set({ sophisticatedTrustee: v })} />
        <Check label="Plan decisions made by a regulated fiduciary" checked={d.fiduciaryDirected} onChange={(v) => set({ fiduciaryDirected: v })} />
        <Check label="Regulated institution" checked={d.regulatedInstitution} onChange={(v) => set({ regulatedInstitution: v })} />
      </Box>
    </Box>
  );
};

const TaxStep: React.FC<{ d: SectionData; set: Setter; catalogue: SubscriptionCatalogue }> = ({ d, set, catalogue }) => (
  <Box>
    <Box sx={grid}>
      <Field label="US person for tax purposes?" required value={d.usPerson === undefined ? '' : d.usPerson ? 'yes' : 'no'} select={['yes', 'no']} labels={{ yes: 'Yes (Form W-9)', no: 'No (Form W-8BEN)' }} onChange={(v) => set({ usPerson: v === 'yes' })} />
      <Field label="Tax classification" required={d.usPerson === true} value={d.taxClassification} select={catalogue.taxClassifications} onChange={(v) => set({ taxClassification: v })} />
      <Field
        label={d.usPerson === false ? 'Foreign TIN' : 'SSN / EIN'}
        value={d.taxId}
        onChange={(v) => set({ taxId: v })}
        helper={d.taxIdProvided ? `On file: ${d.taxIdMasked}. Leave blank to keep it.` : 'Stored encrypted; only the last 4 digits are ever shown.'}
      />
      {d.usPerson === false && (
        <>
          <Field label="Country of tax residence (2-letter)" required value={d.countryOfTaxResidence} onChange={(v) => set({ countryOfTaxResidence: v.toUpperCase() })} />
          <Field label="Treaty country" value={d.treatyCountry} onChange={(v) => set({ treatyCountry: v.toUpperCase() })} />
          <Field label="Treaty article" value={d.treatyArticle} onChange={(v) => set({ treatyArticle: v })} />
          <Field label="Treaty withholding rate" value={d.treatyRate} onChange={(v) => set({ treatyRate: v })} />
        </>
      )}
    </Box>
    {d.usPerson === false && <Check label="My jurisdiction does not issue a TIN" checked={d.foreignTinNotIssued} onChange={(v) => set({ foreignTinNotIssued: v })} />}
    {d.usPerson === true && <Check label="I am subject to backup withholding" checked={d.backupWithholding} onChange={(v) => set({ backupWithholding: v })} />}
    <Box><Check label="Under penalties of perjury, I certify that the tax information above is correct." checked={d.certified} onChange={(v) => set({ certified: v })} /></Box>
  </Box>
);

const OwnersStep: React.FC<{ d: SectionData; set: Setter }> = ({ d, set }) => {
  const owners: SectionData[] = d.owners || [];
  const update = (i: number, patch: SectionData) => set({ owners: owners.map((o, j) => (j === i ? { ...o, ...patch } : o)) });
  return (
    <Box>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>List every person owning 25% or more and at least one control person.</Typography>
      {owners.map((o, i) => (
        <Box key={i} sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '2fr 1fr 1fr 1fr auto auto' }, gap: 1, mb: 1, alignItems: 'center' }}>
          <Field label="Name" value={o.name} onChange={(v) => update(i, { name: v })} />
          <Field label="Ownership %" value={o.ownershipPercent} onChange={(v) => update(i, { ownershipPercent: v })} />
          <Field label="Country" value={o.country} onChange={(v) => update(i, { country: v.toUpperCase() })} />
          <Field label="Date of birth" type="date" value={o.dateOfBirth} onChange={(v) => update(i, { dateOfBirth: v })} />
          <Check label="Control" checked={o.controlPerson} onChange={(v) => update(i, { controlPerson: v })} />
          <IconButton aria-label={`Remove owner ${i + 1}`} onClick={() => set({ owners: owners.filter((_, j) => j !== i) })}><DeleteIcon /></IconButton>
        </Box>
      ))}
      <Button size="small" onClick={() => set({ owners: [...owners, { name: '', ownershipPercent: '', country: '', controlPerson: false }] })}>Add owner</Button>
    </Box>
  );
};

const FundsStep: React.FC<{ d: SectionData; set: Setter; catalogue: SubscriptionCatalogue }> = ({ d, set, catalogue }) => (
  <Box sx={grid}>
    <Field label="Source" required value={d.source} select={catalogue.sourcesOfFunds} onChange={(v) => set({ source: v })} />
    <Field label="Origin country (2-letter)" required value={d.originCountry} onChange={(v) => set({ originCountry: v.toUpperCase() })} />
    <Box sx={{ gridColumn: '1 / -1' }}>
      <TextField size="small" fullWidth multiline minRows={2} label="Description" required value={d.description ?? ''} onChange={(e) => set({ description: e.target.value })} />
    </Box>
  </Box>
);

const RepresentationsStep: React.FC<{ d: SectionData; set: Setter; catalogue: SubscriptionCatalogue }> = ({ d, set, catalogue }) => (
  <Box>
    {catalogue.representations.map((r) => (
      <Box key={r.key}><Check label={r.label} checked={d[r.key]} onChange={(v) => set({ [r.key]: v })} /></Box>
    ))}
  </Box>
);

interface FormProps {
  app: SubscriptionDetail;
  catalogue: SubscriptionCatalogue;
  editable: boolean;
  onSaved: (app: SubscriptionDetail) => void;
}

/** One collapsible panel per step; each step validates and saves on its own. */
const SubscriptionApplicationForm: React.FC<FormProps> = ({ app, catalogue, editable, onSaved }) => {
  const [drafts, setDrafts] = useState<Partial<Record<SubscriptionSection, SectionData>>>({});
  const [errors, setErrors] = useState<Partial<Record<SubscriptionSection, string[]>>>({});
  const [saving, setSaving] = useState<SubscriptionSection | null>(null);
  const [expanded, setExpanded] = useState<SubscriptionSection | false>('profile');

  useEffect(() => {
    setDrafts(JSON.parse(JSON.stringify(app.data || {})));
  }, [app.id, app.dataHash]); // eslint-disable-line react-hooks/exhaustive-deps

  const setter = (section: SubscriptionSection): Setter => (patch) =>
    setDrafts((cur) => ({ ...cur, [section]: { ...(cur[section] || {}), ...patch } }));

  const save = async (section: SubscriptionSection) => {
    setSaving(section);
    setErrors((e) => ({ ...e, [section]: undefined }));
    try {
      const body = { ...(drafts[section] || {}) };
      if (section === 'tax') {
        delete body.taxIdMasked;
        delete body.taxIdProvided;
        delete body.form;
        if (!body.taxId) delete body.taxId;
      }
      onSaved(await subscriptionsApi.saveSection(app.id, section, body));
    } catch (err) {
      setErrors((e) => ({ ...e, [section]: errorList(err) }));
    } finally {
      setSaving(null);
    }
  };

  const investorType = drafts.profile?.investorType as string | undefined;
  const sections = catalogue.sections.filter((s) => s !== 'beneficial_owners' || catalogue.investorTypes.find((t) => t.key === investorType)?.isEntity !== false);
  const comments = app.sectionComments.filter((c) => !c.resolved);

  const body = (s: SubscriptionSection) => {
    const d = drafts[s] || {};
    const set = setter(s);
    switch (s) {
      case 'profile': return <ProfileStep d={d} set={set} catalogue={catalogue} />;
      case 'investment': return <InvestmentStep d={d} set={set} app={app} />;
      case 'eligibility': return <EligibilityStep d={d} set={set} catalogue={catalogue} investorType={investorType} />;
      case 'tax': return <TaxStep d={d} set={set} catalogue={catalogue} />;
      case 'beneficial_owners': return <OwnersStep d={d} set={set} />;
      case 'source_of_funds': return <FundsStep d={d} set={set} catalogue={catalogue} />;
      default: return <RepresentationsStep d={d} set={set} catalogue={catalogue} />;
    }
  };

  return (
    <Box>
      {sections.map((s) => {
        const missing = app.missing?.[s] ?? [];
        const sectionComments = comments.filter((c) => c.section === s);
        return (
          <Accordion key={s} expanded={expanded === s} onChange={(_, open) => setExpanded(open ? s : false)} disableGutters>
            <AccordionSummary expandIcon={<ExpandMoreIcon />}>
              <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                <Typography fontWeight={600}>{SECTION_LABELS[s]}</Typography>
                {missing.length ? <Chip size="small" color="warning" label="incomplete" variant="outlined" /> : <Chip size="small" color="success" label="complete" variant="outlined" />}
                {sectionComments.length > 0 && <Chip size="small" color="error" label={`${sectionComments.length} comment${sectionComments.length > 1 ? 's' : ''}`} />}
              </Box>
            </AccordionSummary>
            <AccordionDetails>
              {sectionComments.map((c) => <Alert key={c.id} severity="warning" sx={{ mb: 1 }}>Reviewer: {c.comment}</Alert>)}
              {missing.length > 0 && <Alert severity="info" sx={{ mb: 1 }}>{missing.join(' · ')}</Alert>}
              <fieldset disabled={!editable} style={{ border: 0, padding: 0, margin: 0 }}>{body(s)}</fieldset>
              {errors[s] && <Alert severity="error" sx={{ mt: 1 }}>{errors[s]!.map((e) => <div key={e}>{e}</div>)}</Alert>}
              {editable && (
                <Box sx={{ mt: 1.5, textAlign: 'right' }}>
                  <Button variant="contained" size="small" onClick={() => save(s)} disabled={saving !== null}>
                    {saving === s ? 'Saving…' : 'Save step'}
                  </Button>
                </Box>
              )}
            </AccordionDetails>
          </Accordion>
        );
      })}
    </Box>
  );
};

export default SubscriptionApplicationForm;
