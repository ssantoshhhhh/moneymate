/**
 * Real-credential smoke test for the Meta Cloud API. Sends ONE message to a
 * number you control, using the same provider code the app uses.
 *
 * A number that has not messaged your business in the last 24h can only
 * receive a template - use Meta's pre-approved sample:
 *   npm run whatsapp:send-test -- --to 919876543210 --template hello_world --lang en_US
 * Inside the 24h window a plain text works:
 *   npm run whatsapp:send-test -- --to 919876543210 --text "MoneyMate test"
 */
import 'dotenv/config';
import { parseArgs } from 'node:util';
import { getEnvironment } from '../src/config/environment.js';
import { getWhatsAppConfig } from '../src/config/whatsapp.js';
import { MetaCloudWhatsAppProvider } from '../src/modules/whatsapp/meta-cloud.provider.js';
import { WhatsAppApiError } from '../src/modules/whatsapp/whatsapp.provider.js';
import { createLogger } from '../src/shared/utils/logger.js';

const { values } = parseArgs({
  options: {
    to: { type: 'string' },
    text: { type: 'string' },
    template: { type: 'string' },
    lang: { type: 'string', default: 'en_US' },
  },
});
if (!values.to || !/^[1-9][0-9]{6,14}$/.test(values.to) || (!values.text && !values.template)) {
  process.stderr.write(
    'Usage: --to <digits, e.g. 919876543210> (--text "..." | --template <name> [--lang en_US])\n',
  );
  process.exit(1);
}

const env = getEnvironment();
const provider = new MetaCloudWhatsAppProvider(getWhatsAppConfig(env), createLogger({ level: 'warn' }));
try {
  const res = await provider.send(
    values.to,
    values.template
      ? { kind: 'template', name: values.template, languageCode: values.lang!, bodyParameters: [] }
      : { kind: 'text', body: values.text! },
  );
  process.stdout.write(`Accepted by Meta: ${res.waMessageId}\n`);
} catch (err) {
  if (err instanceof WhatsAppApiError) {
    process.stderr.write(
      `Meta rejected the request: HTTP ${err.httpStatus ?? '-'} code ${err.code ?? '-'}: ${err.message}\n`,
    );
    process.exit(2);
  }
  throw err;
}
