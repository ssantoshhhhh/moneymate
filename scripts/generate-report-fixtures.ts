/** Regenerates the Node->Python contract fixtures: npm run fixtures:reports */
import { writeFileSync } from 'node:fs';
import { samplePayload } from '../tests/fixtures/report-fixture.js';

const dir = 'reporting-service/tests/fixtures';
writeFileSync(`${dir}/sample_payload.json`, `${JSON.stringify(samplePayload(), null, 2)}\n`);
writeFileSync(`${dir}/empty_payload.json`, `${JSON.stringify(samplePayload({ empty: true }), null, 2)}\n`);
process.stdout.write('fixtures written\n');
