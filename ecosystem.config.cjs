const fs = require('fs');
const path = require('path');

function readEnv() {
  try {
    return fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
  } catch {
    return '';
  }
}

function getEnvVar(key, defaultValue) {
  const match = readEnv().match(new RegExp(`^${key}=(.*)$`, 'm'));
  return match ? match[1].trim() : defaultValue;
}

const PORT = getEnvVar('PORT', '3016');
const PM2_NAME = getEnvVar('PM2_NAME', 'rab');

module.exports = {
  apps: [
    {
      name: PM2_NAME,
      script: 'server/index.js',
      cwd: __dirname,
      time: true,
      // A stopgap while its memory is watched: it reached 480 MB (RAM and
      // swap) within 16 hours on a 2 GB machine. PM2 restarts it past this.
      // Holding the public items' index alone (~92k items) takes 400–520 MB
      // right after a start: a limit below that kills every start, every 30 s
      // (as 250M did, 2026-12-05 to 12-18), and nginx answers 502.
      max_memory_restart: '900M',
      env: {
        PORT: PORT,
        NODE_ENV: 'production',
      },
    },
  ],
};
