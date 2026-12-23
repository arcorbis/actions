'use strict';

const needs = JSON.parse(process.env.NEEDS);
const required = (process.env.REQUIRED || '').split('\n').map((line) => line.trim()).filter(Boolean);
const problems = [];

for (const job of required) {
  if (!needs[job]) problems.push(`${job}: not in needs`);
}
for (const [job, { result }] of Object.entries(needs)) {
  console.log(`${job}: ${result}`);
  if (required.includes(job) ? result !== 'success' : result !== 'success' && result !== 'skipped') problems.push(`${job}: ${result}`);
}
for (const problem of problems) console.log(`::error::${problem}`);
process.exitCode = problems.length > 0 ? 1 : 0;
