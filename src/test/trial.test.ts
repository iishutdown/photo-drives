// The trial must notice the normal app, because both use the same library.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { isRunning, refuseIfOtherRuns } from '../main/trial';

test('a running program is found by its file name, and stops the trial', async () => {
  const me = path.basename(process.execPath);
  assert.equal(await isRunning(me), true);
  assert.equal(await isRunning('no-such-photo-app.exe'), false);
  const home = process.env.PHOTO_DRIVES_HOME;
  delete process.env.PHOTO_DRIVES_HOME;
  try {
    await assert.rejects(refuseIfOtherRuns(me), /close it first/);
    await refuseIfOtherRuns('no-such-photo-app.exe');
  } finally { if (home) process.env.PHOTO_DRIVES_HOME = home; }
});
