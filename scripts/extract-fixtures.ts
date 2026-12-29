import { runFixtures } from './fixture-run';

const {azurlane,azurpromilia,rocom,cv} = await runFixtures();
const samples = { 'azurlane:18756':azurlane, 'azurpromilia:920725774150012928':azurpromilia, 'rocom:cv54413874（独立专栏）':cv };
for (const [id,record] of Object.entries(samples)) {
  const { review,validation,extracted } = record;
  console.log(JSON.stringify({id,review,validation,maintenance:extracted?.maintenance,
    events:extracted?.events,unknowns:extracted?.unknowns}));
  if (review !== 'ok' || !validation.ok) process.exitCode = 1;
}
console.log(JSON.stringify({id:'rocom:'+rocom.raw.externalId,status:rocom.body.status}));
if (rocom.body.status !== 'pending') process.exitCode = 1;
