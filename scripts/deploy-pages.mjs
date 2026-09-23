import { execFileSync, execSync } from 'node:child_process';

const branch = process.argv[2];

if (branch !== 'online' && branch !== 'testing') {
  throw new Error('Choose the online or testing deployment script.');
}

const currentBranch = execFileSync('git', ['branch', '--show-current'], {
  encoding: 'utf8',
}).trim();

if (currentBranch !== branch) {
  throw new Error(`Deployment requires the ${branch} branch; current branch is ${currentBranch || '(detached HEAD)'}.`);
}

execSync('pnpm run build', { stdio: 'inherit' });
execSync(`pnpm exec wrangler pages deploy dist --project-name restofus-tool --branch ${branch}`, {
  stdio: 'inherit',
});
