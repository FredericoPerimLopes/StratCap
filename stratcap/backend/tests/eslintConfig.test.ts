import fs from 'fs';
import path from 'path';

// An override replaces a rule's options, so the controllers' list of restricted syntax must repeat
// every entry of the base list for those entries to apply there too.
it('the controllers and routes override keeps every base no-restricted-syntax entry', () => {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.eslintrc.json'), 'utf8'));
  const base = config.rules['no-restricted-syntax'];
  const override = config.overrides.find((o: { files: string[] }) => o.files.includes('src/controllers/**/*.ts'));
  expect(override.rules['no-restricted-syntax'].slice(0, base.length)).toEqual(base);
});
