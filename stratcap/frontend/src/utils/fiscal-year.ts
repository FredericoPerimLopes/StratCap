// The API stores a fiscal year end as MM-DD. A date input holds YYYY-MM-DD.

export const fiscalYearEndFromDateInput = (date: string): string => date.slice(5);

export const fiscalYearEndToDateInput = (monthDay: string, year = new Date().getFullYear()): string =>
  /^\d{2}-\d{2}$/.test(monthDay) ? `${year}-${monthDay}` : '';
