// Redraws docs/status-lifecycles.md from models/lifecycles.ts: `npm run statecharts -w backend`.
import fs from 'fs';
import path from 'path';
import { LIFECYCLES } from '../models/lifecycles';
import { renderStatecharts, STATECHARTS_FILE } from '../utils/statecharts';

fs.mkdirSync(path.dirname(STATECHARTS_FILE), { recursive: true });
fs.writeFileSync(STATECHARTS_FILE, renderStatecharts(LIFECYCLES));
console.warn(`wrote ${path.relative(process.cwd(), STATECHARTS_FILE)}: ${Object.keys(LIFECYCLES).length} lifecycles`);
