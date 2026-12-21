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
      // Most of that was the Japanese dictionary (kuromoji, ~380 MB), held
      // from the start; since 2026-12-22 it is opened in a thread only while
      // new names are read, and let go after a minute (see server/reading.js).
      // A limit below what a start takes kills every start, every 30 s (as
      // 250M did, 2026-12-05 to 12-18), and nginx answers 502.
      max_memory_restart: '900M',
      env: {
        PORT: PORT,
        NODE_ENV: 'production',
      },
    },
  ],
};
