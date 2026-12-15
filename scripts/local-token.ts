import { roleSchema } from '@docintel/contracts';
import { loadConfig, signLocalAccessToken } from '@docintel/business';

const config = loadConfig();
const role = roleSchema.parse(process.argv[2] ?? 'reviewer');
console.log((await signLocalAccessToken(config, role)).accessToken);
